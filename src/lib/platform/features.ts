// ============================================================
// Per-account platform settings (migration 132, `account_platform`):
// status, plan, limits and feature flags that the operator sets and a
// tenant's own admins can only read. Pure, no I/O, so the server context,
// the browser auth provider and the operator console share one reading of
// the row.
//
// A missing row, a missing key or a malformed value always reads as the
// permissive default (active, nothing limited, every feature on). A new
// flag must therefore never switch an existing feature off for tenants
// that predate it; the operator turns things off explicitly.
// The one deliberate exception is DEFAULT_OFF_FEATURES below: a feature that
// holds especially sensitive data (KYC review, children's ID) reads as OFF
// unless the operator turned it on explicitly.
// ============================================================

export type AccountStatus = "active" | "suspended";

export interface AccountPlatform {
  status: AccountStatus;
  plan: string;
  /** e.g. `{ seats: 10 }`. An absent key means unlimited. */
  limits: Record<string, number>;
  /** e.g. `{ incidents: false }`. An absent key means enabled, except for DEFAULT_OFF_FEATURES (KYC review), where it means disabled. */
  features: Record<string, boolean>;
  suspendedReason: string | null;
  /** When the workspace will be deleted, if the owner or the operator asked (migration 153). */
  deletionDueAt: string | null;
  /** Null = new tenant who hasn't completed the first-login onboarding wizard (migration 241). */
  onboardingCompletedAt: string | null;
}

export const DEFAULT_PLATFORM: AccountPlatform = {
  status: "active",
  plan: "standard",
  limits: {},
  features: {},
  suspendedReason: null,
  deletionDueAt: null,
  onboardingCompletedAt: "default", // treated as "not a new tenant" when the row doesn't exist
};

/** The flags the operator console offers. Add a key here to add a toggle. */
export const PLATFORM_FEATURES = ["incidents", "jira", "vircle_chat", "sign", "sign_merchant", "kyc", "compliance", "share"] as const;
export type PlatformFeature = (typeof PLATFORM_FEATURES)[number];

/** The limits the operator console offers (and the app enforces). */
export const PLATFORM_LIMITS = [
  "seats",
  "broadcast_per_day",
  "contacts",
  "messages_per_month",
  "ai_tokens_per_month",
  "storage_mb",
  "sign_documents_per_month",
] as const;
export type PlatformLimit = (typeof PLATFORM_LIMITS)[number];

/** Shown to a member of a suspended account (API message and screen). */
export const ACCOUNT_SUSPENDED_MESSAGE =
  "This account is suspended. Please contact support.";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Read an `account_platform` row (or anything else) tolerantly. */
export function parsePlatformRow(row: unknown): AccountPlatform {
  if (!isPlainObject(row)) return DEFAULT_PLATFORM;

  const limits: Record<string, number> = {};
  if (isPlainObject(row.limits)) {
    for (const [k, v] of Object.entries(row.limits)) {
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) limits[k] = v;
    }
  }
  const features: Record<string, boolean> = {};
  if (isPlainObject(row.features)) {
    for (const [k, v] of Object.entries(row.features)) {
      if (typeof v === "boolean") features[k] = v;
    }
  }

  return {
    status: row.status === "suspended" ? "suspended" : "active",
    plan: typeof row.plan === "string" && row.plan ? row.plan : DEFAULT_PLATFORM.plan,
    limits,
    features,
    suspendedReason:
      typeof row.suspended_reason === "string" && row.suspended_reason
        ? row.suspended_reason
        : null,
    deletionDueAt:
      typeof row.deletion_due_at === "string" && row.deletion_due_at ? row.deletion_due_at : null,
    onboardingCompletedAt:
      typeof row.onboarding_completed_at === "string" && row.onboarding_completed_at
        ? row.onboarding_completed_at
        : null,
  };
}

/**
 * Features that read as OFF when the key is absent, the platform row is missing or it could not be read: only an explicit `true` turns
 * them on. KYC review holds identity documents of children, so a missing row or key must never switch it on (migration 182 also writes
 * an explicit false for every workspace and the signup seed does the same for new ones; this is the belt to those braces).
 */
export const DEFAULT_OFF_FEATURES: readonly string[] = ["kyc", "compliance"];

export function isFeatureEnabled(
  platform: AccountPlatform | null | undefined,
  feature: string,
): boolean {
  if (DEFAULT_OFF_FEATURES.includes(feature)) return platform?.features[feature] === true;
  return platform?.features[feature] !== false;
}

/** The numeric limit for `key`, or null when unlimited. */
export function limitFor(
  platform: AccountPlatform | null | undefined,
  key: PlatformLimit,
): number | null {
  const v = platform?.limits[key];
  return typeof v === "number" ? v : null;
}

// Which capabilities belong to which feature flag. A switched-off feature
// loses every one of them, so its menu, pages and routes all disappear
// through the existing capability checks instead of each being patched.
const FEATURE_CAPABILITIES: Record<PlatformFeature, (capability: string) => boolean> = {
  incidents: (c) => c === "menu.incidents" || c.startsWith("incidents."),
  // The Jira link (Settings > Integrations, the Jira section of a ticket,
  // every /api/integrations/jira route) is gated by the three jira.* caps.
  jira: (c) => c.startsWith("jira."),
  // Vircle Chat has no capability of its own: it is configured under
  // `channels.manage`, which every other channel shares. Its routes, the
  // webhook, the send path and the Settings card read the flag directly
  // (lib/vircle-chat/feature.ts, and `isFeatureEnabled` in the browser).
  vircle_chat: () => false,
  // Doc Sign (migration 157): the reading gate and every sign.* capability. Off until the
  // operator turns it on, for existing and new workspaces alike.
  sign: (c) => c === "menu.sign" || c.startsWith("sign."),
  // The Merchant Registration add-on has no capability of its own: its templates are read and
  // sent through the sign.* ones, and the installer reads the flag directly.
  sign_merchant: () => false,
  // KYC review (migration 182): the menu, the screen and every /api/kyc route. Off for every workspace, existing and new, until
  // the operator turns it on; only the operator console can (the migration writes an explicit false, as 157 did for sign).
  kyc: (c) => c === "menu.kyc" || c.startsWith("kyc."),
  // Compliance requests (migration 183): the menu, the area and every /api/compliance route. Off for every workspace until the operator turns it on
  // (an explicit false is written for each; the app also reads an absent key as off).
  compliance: (c) => c === "menu.compliance" || c.startsWith("compliance."),
  // Secure Share (migration 198): tracked document sharing via /v/[token]. Missing key reads as on.
  share: (c) => c === "menu.share" || c.startsWith("share."),
};

/** Remove the capabilities of every disabled feature. Returns the same set when nothing changes. */
export function applyFeatureFlags<T extends ReadonlySet<string>>(
  capabilities: T,
  platform: AccountPlatform | null | undefined,
): T | Set<string> {
  // A missing platform row reads as permissive for every feature except the default-off ones (KYC review).
  const disabled = PLATFORM_FEATURES.filter((f) => !isFeatureEnabled(platform, f));
  if (disabled.length === 0) return capabilities;
  const kept = new Set<string>();
  for (const cap of capabilities) {
    if (!disabled.some((f) => FEATURE_CAPABILITIES[f](cap))) kept.add(cap);
  }
  return kept.size === capabilities.size ? capabilities : kept;
}
