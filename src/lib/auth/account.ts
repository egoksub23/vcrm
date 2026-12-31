// ============================================================
// Server-side account context — for API routes and server
// components. Reads the caller's profile + account in one round
// trip and verifies role on demand.
//
// IMPORTANT: this module is server-only. It reads `next/headers`
// cookies via Auth.js. Importing it from a client component will
// fail at build time.
//
// Calling convention
// ------------------
// API routes don't need to redo auth.getUser() — they
// receive a fully-loaded context from `requireRole`:
//
//   try {
//     const ctx = await requireRole("admin");
//     // ctx.supabase — user-scoped PgDb (RLS via SET LOCAL)
//     // ctx.userId  — auth.uid()
//     // ctx.accountId / ctx.role / ctx.account
//   } catch (err) {
//     return errorResponse(err); // see toErrorResponse() below
//   }
//
// Prefer `requireCapability("tags.manage")` over `requireRole` for
// anything an Owner/Admin can edit per role (see ./capabilities.ts).
// `requireRole` stays for owner-only actions.
// ============================================================

import { NextResponse } from "next/server";

import { auth } from "@/auth";
import { createAdminPgDb, createPgDb, type PgDb } from "@/lib/postgres/db";
import { hasMinRole, isAccountRole, type AccountRole } from "./roles";
import {
  getCapability,
  overridesFromRows,
  resolveCapabilities,
  withAddonCapabilities,
} from "./capabilities";
import {
  ACCOUNT_SUSPENDED_MESSAGE,
  DEFAULT_PLATFORM,
  applyFeatureFlags,
  parsePlatformRow,
  type AccountPlatform,
} from "@/lib/platform/features";

// ------------------------------------------------------------
// Errors
//
// Custom classes so API routes can map a single `catch` to the
// right HTTP status without sprinkling 401/403 strings everywhere.
// ------------------------------------------------------------

export class UnauthorizedError extends Error {
  readonly status = 401 as const;
  constructor(message = "Unauthorized") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

export class ForbiddenError extends Error {
  readonly status = 403 as const;
  constructor(message = "Forbidden") {
    super(message);
    this.name = "ForbiddenError";
  }
}

/**
 * Convert one of the typed errors above (or anything else) into a
 * `NextResponse`. Routes can do:
 *
 *   } catch (err) {
 *     return toErrorResponse(err);
 *   }
 *
 * Unknown errors collapse to 500 with the generic message — we
 * never leak `err.message` for non-classified errors to keep
 * server internals out of the wire.
 */
export function toErrorResponse(err: unknown): NextResponse {
  if (err instanceof UnauthorizedError || err instanceof ForbiddenError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  console.error("[toErrorResponse] uncategorized error:", err);
  return NextResponse.json({ error: "Internal server error" }, { status: 500 });
}

// ------------------------------------------------------------
// Account context
// ------------------------------------------------------------

export interface AccountContext {
  /** Supabase SSR client, RLS scoped to the calling user. */
  supabase: PgDb
  /** `auth.uid()` for the caller. Always defined when this resolves. */
  userId: string;
  /** Caller's account_id from their profile row. */
  accountId: string;
  /** Caller's role within their account. */
  role: AccountRole;
  /** The custom role assigned to the caller, if any (migration 112).
   *  `role` above always stays the custom role's own base tier — a
   *  custom-role caller is never distinguishable from a plain member
   *  of that base tier for rank/hierarchy purposes, only for which
   *  capabilities they resolve to (see `loadCapabilities`). */
  customRoleId: string | null;
  /** Lightweight account meta — id + name. */
  account: { id: string; name: string };
  /** Operator-set status / plan / limits / feature flags (migration 132).
   *  Always present from `getCurrentAccount`; optional so hand-built
   *  contexts in tests and scripts need not supply it (read as default). */
  platform?: AccountPlatform;
}

/** Postgres / PostgREST codes for "that table does not exist (yet)". */
const MISSING_TABLE_CODES = new Set(["42P01", "PGRST205"]);

/**
 * Resolve the caller's user + account + role in one round trip.
 *
 * Throws `UnauthorizedError` if there's no Supabase session.
 * Throws `ForbiddenError` if the profile is missing account
 * fields (shouldn't happen post-017 migration; defensive guard
 * against profile rows that pre-date the backfill or were
 * inserted by hand).
 *
 * Use `requireRole(min)` instead when the route also needs a
 * minimum-role check — it's a thin wrapper over this.
 */
export async function getCurrentAccount(): Promise<AccountContext> {
  // Phase 1: read session from Auth.js instead of Supabase GoTrue.
  const session = await auth();
  if (!session?.user?.id) throw new UnauthorizedError();
  // The proxy already stops these; paths it skips (….png) must not get past here.
  if (session.user.mfaPending) throw new UnauthorizedError("Two-step verification required");
  const userId = session.user.id;

  // active_account_id is set by the account-picker when a user belongs to
  // more than one workspace (migration 240). For single-workspace users it
  // equals their profile's account_id.
  const activeAccountId = (session.user as { active_account_id?: string | null })
    .active_account_id ?? null;

  // A multi-account user who hasn't picked a workspace yet cannot proceed.
  const hasMultipleAccounts = !!(session.user as { accounts?: unknown[] }).accounts?.length;
  if (hasMultipleAccounts && !activeAccountId) {
    throw new UnauthorizedError("Select a workspace to continue");
  }

  const adminDb = createAdminPgDb();

  const { data, error } = await adminDb
    .from("profiles")
    .select("account_id, account_role, custom_role_id")
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    console.error("[getCurrentAccount] profile fetch error:", error);
    throw new ForbiddenError("Could not load account context");
  }
  if (!data || !data.account_id || !data.account_role) {
    // Pre-migration profile, or a manual insert that skipped the
    // signup trigger. The user is authenticated but the app has
    // no way to scope their queries — treat as forbidden.
    throw new ForbiddenError("Profile is not linked to an account");
  }

  // Determine the effective account: the one the user switched to (via the
  // account-picker), or their home workspace from the profile.
  const isCrossAccount = activeAccountId && activeAccountId !== data.account_id;

  let accountId = data.account_id;
  let role = data.account_role as string;
  let customRoleId = (data as { custom_role_id?: string | null }).custom_role_id ?? null;

  if (isCrossAccount) {
    // Verify the user is a member of the requested workspace.
    const { data: mem, error: memErr } = await adminDb
      .from("user_account_memberships")
      .select("role")
      .eq("user_id", userId)
      .eq("account_id", activeAccountId)
      .maybeSingle();

    if (memErr && !(memErr.code && MISSING_TABLE_CODES.has(memErr.code))) {
      console.error("[getCurrentAccount] membership fetch error:", memErr);
      throw new ForbiddenError("Could not verify workspace membership");
    }
    if (!mem) throw new ForbiddenError("Not a member of that workspace");

    accountId = activeAccountId;
    role = mem.role as string;
    customRoleId = null; // cross-workspace memberships use their explicit role only
  }

  if (!isAccountRole(role)) {
    throw new ForbiddenError(`Unknown account role: ${role}`);
  }

  // Load the account with a plain point lookup by id rather than an
  // embedded FK join (`account:accounts!inner(...)`). The embed forces
  // PostgREST to resolve the profiles.account_id → accounts.id
  // relationship from its schema cache; when that cache is stale — a
  // common Supabase state right after a migration adds the FK, or when
  // migrations are applied out of band — the embed fails hard with
  // PGRST200 ("could not find a relationship … in the schema cache")
  // and takes down the entire account context (issue #294). A lookup by
  // id needs no relationship inference and is gated by the same accounts
  // RLS, so it stays robust against cache staleness and older schemas.
  // The platform row is a second point lookup by account id, issued in
  // parallel; no embed, for the same schema-cache reason as above.
  const [
    { data: account, error: accountErr },
    { data: platformRow, error: platformErr },
  ] = await Promise.all([
    adminDb.from("accounts").select("id, name").eq("id", accountId).maybeSingle(),
    adminDb.from("account_platform").select("status, plan, limits, features, suspended_reason, deletion_due_at, onboarding_completed_at")
      .eq("account_id", accountId).maybeSingle(),
  ]);

  if (accountErr) {
    console.error("[getCurrentAccount] account fetch error:", accountErr);
    throw new ForbiddenError("Could not load account context");
  }
  if (!account) {
    // account_id points at no readable account row — orphaned profile
    // or an RLS gap. Same "can't scope this user" outcome as above.
    throw new ForbiddenError("Profile is not linked to an account");
  }

  // Missing table = migration 132 not applied yet: nothing can be
  // suspended, read as the permissive default. Any other failure refuses
  // the request rather than serving a possibly-suspended account.
  if (platformErr && !(platformErr.code && MISSING_TABLE_CODES.has(platformErr.code))) {
    console.error("[getCurrentAccount] platform fetch error:", platformErr);
    throw new ForbiddenError("Could not load account context");
  }
  const platform = platformErr ? DEFAULT_PLATFORM : parsePlatformRow(platformRow);
  if (platform.status === "suspended") {
    throw new ForbiddenError(ACCOUNT_SUSPENDED_MESSAGE);
  }

  // For cross-account access the admin client is used as ctx.supabase because
  // the user's RLS context (auth.uid()) scopes to their home workspace only.
  // All existing route handlers filter by accountId explicitly so this is safe
  // for the MVP; full cross-account RLS policies will follow in a later migration.
  const supabase = isCrossAccount ? adminDb : createPgDb(userId);

  return {
    supabase,
    userId,
    accountId,
    role,
    customRoleId,
    account: { id: account.id, name: account.name },
    platform,
  };
}

/**
 * Resolve the caller's account context and enforce a minimum role.
 *
 * Throws `UnauthorizedError` / `ForbiddenError` as documented on
 * `getCurrentAccount`, plus `ForbiddenError("Insufficient role")`
 * when the caller is below `min`.
 */
export async function requireRole(min: AccountRole): Promise<AccountContext> {
  const ctx = await getCurrentAccount();
  if (!hasMinRole(ctx.role, min)) {
    throw new ForbiddenError(
      `This action requires the '${min}' role or higher`,
    );
  }
  return ctx;
}

// ------------------------------------------------------------
// Capabilities (migration 079, see ./capabilities.ts)
// ------------------------------------------------------------

/** Account context plus the caller's effective capability set. */
export interface CapabilityContext extends AccountContext {
  /** Effective capabilities of the caller's role (default + overrides). */
  capabilities: ReadonlySet<string>;
}

// One load per request context: `getCurrentAccount()` builds a fresh
// context object per call, so keying on it memoises per request while
// never leaking one caller's capabilities to another.
const capabilityCache = new WeakMap<AccountContext, Promise<Set<string>>>();

/**
 * Resolve the caller's effective capabilities: the role's default set
 * plus the account's overrides for that role. One query, memoised per
 * context. Fails closed: if the overrides cannot be read the request is
 * refused rather than falling back to defaults (which could grant more
 * than an admin allowed). The one exception is a missing table, meaning
 * migration 079 is not applied, where no override can exist yet and the
 * defaults equal the pre-079 role floors.
 */
export function loadCapabilities(ctx: AccountContext): Promise<Set<string>> {
  let pending = capabilityCache.get(ctx);
  if (!pending) {
    pending = (async () => {
      const resolved = await resolveForContext(ctx);
      // A switched-off feature (operator-set, migration 132) loses every
      // one of its capabilities, so its menu, pages and routes all vanish
      // through the checks that already exist.
      return new Set(applyFeatureFlags(resolved, ctx.platform));
    })();
    capabilityCache.set(ctx, pending);
    // A rejected load must not poison a later retry on the same ctx.
    pending.catch(() => capabilityCache.delete(ctx));
  }
  return pending;
}

async function resolveForContext(ctx: AccountContext): Promise<Set<string>> {
  if (ctx.role === "owner") return resolveCapabilities("owner");
  // The base role's (or custom role's) set, plus whatever the person's add-on roles give (migration 191). Add-only.
  const [base, addons] = await Promise.all([resolveBaseCapabilities(ctx), loadAddonCapabilityKeys(ctx)]);
  return withAddonCapabilities(base, ctx.role, addons);
}

/**
 * The capability keys of the add-on roles the caller holds in this workspace (every one named, before the base tier's floor is applied, which
 * `withAddonCapabilities` does). Fails closed like the overrides read: if it cannot be read the request is refused, because the result decides what
 * the caller may do. A missing table (migration 191 not applied yet) means no add-on can exist, so there are none.
 */
async function loadAddonCapabilityKeys(ctx: AccountContext): Promise<string[]> {
  const { data, error } = await ctx.supabase
    .from("member_addon_roles")
    .select("account_addon_roles(account_addon_role_capabilities(capability))")
    .eq("user_id", ctx.userId)
    .eq("account_id", ctx.accountId);
  if (error) {
    if (error.code && MISSING_TABLE_CODES.has(error.code)) return [];
    console.error("[loadCapabilities] add-on roles fetch error:", error);
    throw new ForbiddenError("Could not load permissions");
  }
  type Row = { account_addon_roles?: { account_addon_role_capabilities?: { capability?: unknown }[] | null } | { account_addon_role_capabilities?: { capability?: unknown }[] | null }[] | null };
  const keys: string[] = [];
  for (const row of (data ?? []) as Row[]) {
    const roles = Array.isArray(row.account_addon_roles) ? row.account_addon_roles : row.account_addon_roles ? [row.account_addon_roles] : [];
    for (const role of roles) {
      for (const c of role.account_addon_role_capabilities ?? []) if (typeof c.capability === "string") keys.push(c.capability);
    }
  }
  return keys;
}

async function resolveBaseCapabilities(ctx: AccountContext): Promise<Set<string>> {
  if (ctx.role === "owner") return resolveCapabilities("owner");
  // A custom-role caller (migration 112) resolves overrides against
  // their own account_roles row instead of the literal role — `role`
  // stays the custom role's base tier either way, so the default
  // anchor and min-grant-role floor inside resolveCapabilities need
  // no change, only which table the overrides come from.
  const { data, error } = ctx.customRoleId
    ? await ctx.supabase
        .from("account_role_capabilities")
        .select("capability, granted")
        .eq("account_role_id", ctx.customRoleId)
    : await ctx.supabase
        .from("role_capabilities")
        .select("capability, granted")
        .eq("account_id", ctx.accountId)
        .eq("role", ctx.role);
  if (error) {
    if (error.code && MISSING_TABLE_CODES.has(error.code)) {
      return resolveCapabilities(ctx.role);
    }
    console.error("[loadCapabilities] overrides fetch error:", error);
    throw new ForbiddenError("Could not load permissions");
  }
  return resolveCapabilities(ctx.role, overridesFromRows(data));
}

function capabilityDenied(cap: string): ForbiddenError {
  return new ForbiddenError(`This action requires the '${cap}' permission`);
}

/**
 * Resolve the caller's account context and enforce a capability.
 * Returns the same context as `requireRole` plus `capabilities`.
 *
 * Throws `UnauthorizedError` / `ForbiddenError` as documented on
 * `getCurrentAccount`, plus `ForbiddenError("This action requires the
 * '<capability>' permission")`. An unknown capability key is always
 * denied (deny by default). With more than one key, all of them are needed.
 */
export async function requireCapability(cap: string, ...alsoNeeded: string[]): Promise<CapabilityContext> {
  const ctx = await getCurrentAccount();
  const capabilities = await loadCapabilities(ctx);
  for (const c of [cap, ...alsoNeeded]) {
    if (!getCapability(c) || !capabilities.has(c)) throw capabilityDenied(c);
  }
  return Object.assign(ctx, { capabilities });
}

/** Like `requireCapability`, but any one of `caps` is enough. */
export async function requireAnyCapability(
  caps: readonly string[],
): Promise<CapabilityContext> {
  const ctx = await getCurrentAccount();
  const capabilities = await loadCapabilities(ctx);
  if (!caps.some((c) => getCapability(c) && capabilities.has(c))) {
    throw capabilityDenied(caps.join("' or '"));
  }
  return Object.assign(ctx, { capabilities });
}

/**
 * Second, action-specific check on a context that already passed
 * `requireCapability` (for example `comments.delete` inside a route
 * gated by `comments.moderate`). Throws `ForbiddenError`.
 */
export function assertCapability(ctx: CapabilityContext, cap: string): void {
  if (!getCapability(cap) || !ctx.capabilities.has(cap)) {
    throw capabilityDenied(cap);
  }
}
