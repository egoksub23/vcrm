// ============================================================
// Auth.js v5 configuration.
//
// Phase 1 of the Supabase → self-hosted PG migration:
//   • Session management moves from @supabase/ssr to Auth.js JWT cookies.
//   • Password verification still delegates to Supabase's GoTrue API
//     (transitional — will switch to bcrypt on self-hosted PG in Phase 2).
//   • The jwt/session callbacks produce a Supabase-compatible JWT
//     (role:"authenticated", sub:<uuid>) so PostgREST and every existing
//     RLS policy continue to work with zero query-layer changes.
//
// Named exports consumed by the rest of the app:
//   handlers — GET/POST for /api/auth/[...nextauth]
//   auth      — server-side session (import in Server Components, API routes)
//   signIn    — programmatic sign-in (used in login page action)
//   signOut   — programmatic sign-out
// ============================================================

import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import MicrosoftEntraID from "next-auth/providers/microsoft-entra-id";
import type { AccountSummary } from "@/types/next-auth";

// ── Credentials: bcrypt against auth.users.encrypted_password ───────────────

async function verifyCredentials(
  email: string,
  password: string,
): Promise<{ id: string; email: string; name: string } | null> {
  try {
    const [{ default: bcrypt }, { getPool }] = await Promise.all([
      import("bcryptjs"),
      import("@/lib/postgres/client"),
    ]);
    const sql = getPool();
    const rows = await sql`
      SELECT id, email, encrypted_password, raw_user_meta_data
        FROM auth.users
       WHERE email             = ${email}
         AND deleted_at        IS NULL
         AND email_confirmed_at IS NOT NULL
         AND is_sso_user       = false
    ` as unknown as Array<{
      id: string;
      email: string;
      encrypted_password: string | null;
      raw_user_meta_data: Record<string, unknown> | null;
    }>;
    if (rows.length === 0) return null;
    const user = rows[0];
    if (!user.encrypted_password) return null; // OAuth-only account
    const match = await bcrypt.compare(password, user.encrypted_password);
    if (!match) return null;
    return {
      id: user.id,
      email: user.email,
      name: (user.raw_user_meta_data?.full_name as string | undefined) ?? "",
    };
  } catch {
    return null;
  }
}

// ── OAuth: find or create the user in auth.users directly ────────────────────

async function findOrCreateOAuthUser(
  email: string,
  name: string,
): Promise<{ id: string; isNew: boolean }> {
  const { getPool } = await import("@/lib/postgres/client");
  const sql = getPool();

  // Find by exact email (case-insensitive via citext or LOWER).
  const existing = await sql`
    SELECT id FROM auth.users
     WHERE LOWER(email) = LOWER(${email})
       AND deleted_at IS NULL
     LIMIT 1
  ` as unknown as Array<{ id: string }>;
  if (existing.length > 0) return { id: existing[0].id, isNew: false };

  // New OAuth user — INSERT directly so handle_new_user trigger fires and
  // builds the profile + account exactly as it did via GoTrue.
  const metaJson = JSON.stringify({ full_name: name });
  const created = await sql`
    INSERT INTO auth.users (
      id, instance_id, aud, role, email,
      email_confirmed_at, raw_user_meta_data, raw_app_meta_data,
      created_at, updated_at, is_anonymous, is_sso_user
    ) VALUES (
      gen_random_uuid(),
      '00000000-0000-0000-0000-000000000000',
      'authenticated', 'authenticated', ${email},
      NOW(), ${metaJson}::jsonb, '{}'::jsonb,
      NOW(), NOW(), false, false
    )
    RETURNING id
  ` as unknown as Array<{ id: string }>;
  if (created.length === 0) throw new Error("OAuth user creation failed");
  return { id: created[0].id, isNew: true };
}

// ── Auto-redeem: move a brand-new SSO user into their invited workspace ───────
// Only called when findOrCreateOAuthUser creates a fresh auth.users row.
// Finds the first pending, non-expired invitation for the email and moves
// the user's profile from the auto-generated empty workspace to the invited
// account. The orphaned empty workspace is left in place (harmless).

async function autoRedeemInvitation(userId: string, email: string): Promise<void> {
  try {
    const { createAdminPgDb } = await import("@/lib/postgres/db");
    const adminDb = createAdminPgDb();

    type InviteRow = { id: string; account_id: string; role: string };
    const { data: invite } = await adminDb
      .from("account_invitations")
      .select("id, account_id, role")
      .ilike("email", email)
      .is("used_at", null)
      .gt("expires_at", new Date().toISOString())
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle() as { data: InviteRow | null };

    if (!invite) return;

    // Move the profile to the invited account and mark the invite accepted.
    await Promise.all([
      adminDb
        .from("profiles")
        .update({ account_id: invite.account_id, account_role: invite.role })
        .eq("user_id", userId),
      adminDb
        .from("account_invitations")
        .update({ accepted_at: new Date().toISOString(), accepted_by_user_id: userId })
        .eq("id", invite.id),
    ]);
  } catch (err) {
    // Best-effort — a failure here just means the user lands in their own
    // new workspace and can still redeem manually via the invite link.
    console.error("[auth] autoRedeemInvitation failed:", err);
  }
}

// ── Multi-account: resolve which workspaces a user belongs to ────────────────
// Returns the list of additional workspace memberships from
// user_account_memberships. The user's primary workspace (from profiles) is
// included only when it differs from at least one membership, so callers can
// build a full unified list by combining profile + memberships.

async function resolveUserAccounts(userId: string): Promise<{
  profileAccountId: string | null;
  memberships: AccountSummary[];
}> {
  try {
    const { createAdminPgDb } = await import("@/lib/postgres/db");
    const adminDb = createAdminPgDb();

    const [profileRes, membRes] = await Promise.all([
      adminDb
        .from("profiles")
        .select("account_id")
        .eq("user_id", userId)
        .maybeSingle(),
      adminDb
        .from("user_account_memberships")
        .select("account_id, role, accounts(name)")
        .eq("user_id", userId),
    ]);

    const profileAccountId = (profileRes.data as { account_id?: string } | null)?.account_id ?? null;

    type MemRow = { account_id: string; role: string; accounts?: { name?: string } | null };
    const memberships: AccountSummary[] = ((membRes.data ?? []) as MemRow[]).map((m) => ({
      id: m.account_id,
      name: m.accounts?.name ?? "",
      role: m.role,
    }));

    return { profileAccountId, memberships };
  } catch {
    return { profileAccountId: null, memberships: [] };
  }
}

// ── Auth.js config ───────────────────────────────────────────

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [
    Credentials({
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        const email = credentials?.email as string | undefined;
        const password = credentials?.password as string | undefined;
        if (!email || !password) return null;
        return verifyCredentials(email, password);
      },
    }),

    Google({
      clientId: process.env.AUTH_GOOGLE_ID!,
      clientSecret: process.env.AUTH_GOOGLE_SECRET!,
      authorization: { params: { access_type: "offline", prompt: "consent" } },
    }),

    MicrosoftEntraID({
      clientId: process.env.AUTH_AZURE_AD_CLIENT_ID!,
      clientSecret: process.env.AUTH_AZURE_AD_CLIENT_SECRET!,
      issuer: process.env.AUTH_AZURE_AD_TENANT_ID
        ? `https://login.microsoftonline.com/${process.env.AUTH_AZURE_AD_TENANT_ID}/v2.0`
        : undefined,
    }),
  ],

  session: { strategy: "jwt" },

  callbacks: {
    async jwt({ token, user, account, trigger, session }) {
      // On initial sign-in: persist user id and resolve workspace memberships.
      // For OAuth providers the `user.id` is the provider's own ID (e.g. a
      // Google numeric string), NOT a UUID from our auth.users table, so we
      // must resolve the real DB UUID here where `account` is available.
      if (user && account) {
        if (account.type === "oauth" && user.email) {
          try {
            const { id: dbUserId, isNew } = await findOrCreateOAuthUser(
              user.email,
              user.name ?? user.email,
            );
            token.sub = dbUserId;
            if (isNew) {
              await autoRedeemInvitation(dbUserId, user.email);
            }
          } catch (err) {
            console.error("[auth] OAuth user resolution failed:", err);
          }
        } else {
          // Credentials sign-in: user.id is already our DB UUID.
          token.sub = user.id;
        }
        token.email = user.email ?? undefined;

        const { profileAccountId, memberships } = await resolveUserAccounts(token.sub!);

        if (memberships.length > 0) {
          // User has cross-workspace access. Build a unified list that includes
          // the home workspace (from profiles) if it isn't already in memberships.
          const allAccounts: AccountSummary[] = [...memberships];
          if (profileAccountId && !memberships.find((m) => m.id === profileAccountId)) {
            // Need the home workspace name too.
            try {
              const { createAdminPgDb } = await import("@/lib/postgres/db");
              const adminDb = createAdminPgDb();
              const { data: acct } = await adminDb
                .from("accounts")
                .select("name")
                .eq("id", profileAccountId)
                .maybeSingle();
              allAccounts.unshift({
                id: profileAccountId,
                name: (acct as { name?: string } | null)?.name ?? "",
                role: "admin",
              });
            } catch {
              allAccounts.unshift({ id: profileAccountId, name: "", role: "admin" });
            }
          }
          token.accounts = allAccounts;
          // No pre-selection — the client shows the picker.
          token.active_account_id = null;
        } else {
          // Single-workspace (the common case). Pre-select the home workspace.
          token.active_account_id = profileAccountId;
          token.accounts = undefined;
        }
      }

      // Session update triggered by the account-picker (`useSession().update()`).
      // Validate the requested account is in the user's known list before accepting.
      if (trigger === "update" && session && typeof session === "object") {
        const req = session as { active_account_id?: unknown };
        if (typeof req.active_account_id === "string") {
          const allowed =
            token.accounts?.some((a) => a.id === req.active_account_id) ||
            // Single-account user requesting their own account is always fine.
            token.active_account_id === req.active_account_id;
          if (allowed) {
            token.active_account_id = req.active_account_id;
          }
        }
      }

      return token;
    },

    async session({ session, token }) {
      if (token.sub) session.user.id = token.sub;
      session.user.active_account_id = (token.active_account_id as string | null | undefined) ?? null;
      if (token.accounts) {
        session.user.accounts = token.accounts as AccountSummary[];
      }
      return session;
    },
  },

  pages: {
    signIn: "/login",
    error: "/login",
  },
});
