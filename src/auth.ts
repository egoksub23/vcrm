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
): Promise<{ id: string; email: string; name: string; mfaRequired: boolean } | "sso_required" | null> {
  try {
    const [{ default: bcrypt }, { getPool }] = await Promise.all([
      import("bcryptjs"),
      import("@/lib/postgres/client"),
    ]);
    const sql = getPool();
    const rows = await sql`
      SELECT u.id, u.email, u.encrypted_password, u.raw_user_meta_data,
             COALESCE(a.auth_policy, 'any') AS auth_policy,
             pr.account_id
        FROM auth.users u
        LEFT JOIN public.profiles pr ON pr.user_id = u.id
        LEFT JOIN public.accounts  a  ON a.id = pr.account_id
       WHERE u.email              = ${email}
         AND u.deleted_at         IS NULL
         AND u.email_confirmed_at IS NOT NULL
         AND u.is_sso_user        = false
    ` as unknown as Array<{
      id: string;
      email: string;
      encrypted_password: string | null;
      raw_user_meta_data: Record<string, unknown> | null;
      auth_policy: string;
      account_id: string | null;
    }>;
    if (rows.length === 0) return null;
    const user = rows[0];
    if (!user.encrypted_password) return null; // OAuth-only account
    const match = await bcrypt.compare(password, user.encrypted_password);
    if (!match) return null;
    // Policy check: if the workspace requires SSO, reject password login.
    if (user.auth_policy !== "any") return "sso_required";

    // Check workspace MFA requirement
    let mfaRequired = false;
    if (user.account_id) {
      const mfaRows = await sql`
        SELECT mfa_required FROM workspace_mfa_config
         WHERE account_id = ${user.account_id}
         LIMIT 1
      ` as unknown as Array<{ mfa_required: boolean }>;
      mfaRequired = mfaRows[0]?.mfa_required ?? false;
    }

    return {
      id: user.id,
      email: user.email,
      name: (user.raw_user_meta_data?.full_name as string | undefined) ?? "",
      mfaRequired,
    };
  } catch {
    return null;
  }
}

// ── OAuth: find or create the user in auth.users directly ────────────────────

async function findOrCreateOAuthUser(
  email: string,
  name: string,
): Promise<string> {
  const { getPool } = await import("@/lib/postgres/client");
  const sql = getPool();

  // Find by exact email (case-insensitive via citext or LOWER).
  // Also join profiles so we can detect and repair orphaned auth.users rows
  // that have no profile (e.g. a password signup whose email was never confirmed).
  const existing = await sql`
    SELECT u.id, p.account_id IS NOT NULL AS has_profile
      FROM auth.users u
      LEFT JOIN public.profiles p ON p.user_id = u.id
     WHERE LOWER(u.email) = LOWER(${email})
       AND u.deleted_at IS NULL
     LIMIT 1
  ` as unknown as Array<{ id: string; has_profile: boolean }>;

  if (existing.length > 0) {
    const { id: userId, has_profile } = existing[0];

    // If the user exists in auth.users but has no profile (unconfirmed password
    // signup, failed trigger, etc.), bootstrap a personal account + profile now
    // so that subsequent operations like invite acceptance succeed.
    if (!has_profile) {
      const metaJson = JSON.stringify({ full_name: name });
      await sql`
        UPDATE auth.users
           SET email_confirmed_at = COALESCE(email_confirmed_at, NOW()),
               raw_user_meta_data  = COALESCE(NULLIF(raw_user_meta_data, '{}'::jsonb), ${metaJson}::jsonb),
               updated_at          = NOW()
         WHERE id = ${userId}
      `;
      // Create personal account + profile (mirror what handle_new_user does).
      await sql`
        WITH new_account AS (
          INSERT INTO public.accounts (name, owner_user_id)
          VALUES (${name || 'My Account'}, ${userId})
          RETURNING id
        )
        INSERT INTO public.profiles (user_id, account_id, account_role)
        SELECT ${userId}, id, 'owner' FROM new_account
        ON CONFLICT (user_id) DO NOTHING
      `;
    }

    return userId;
  }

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
  return created[0].id;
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
        const result = await verifyCredentials(email, password);
        if (result === "sso_required") {
          // Throw so NextAuth surfaces a specific error code the login page can read.
          throw new Error("sso_required");
        }
        // Pass mfaRequired through to the jwt callback via the user object.
        // NextAuth forwards the full return value of authorize() as `user` in jwt().
        return result as typeof result & { mfaRequired?: boolean };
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
      checks: ["nonce"],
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
        // Google and Microsoft are "oidc" providers, not "oauth".
        if (account.type !== "credentials" && user.email) {
          console.log(`[auth] OAuth sign-in provider=${account.provider} email=${user.email}`);
          const dbUserId = await findOrCreateOAuthUser(
            user.email,
            user.name ?? user.email,
          );
          console.log(`[auth] OAuth user resolved dbUserId=${dbUserId}`);
          token.sub = dbUserId;
          // OAuth users skip MFA for now — they are verified by the IdP.
          token.mfaPending = false;
        } else {
          // Credentials sign-in: user.id is already our DB UUID.
          token.sub = user.id;
          // If the workspace requires MFA, mark the session as pending.
          const mfaRequired = (user as { mfaRequired?: boolean }).mfaRequired ?? false;
          token.mfaPending = mfaRequired;
          token.mfaChallenge = mfaRequired ? crypto.randomUUID() : undefined;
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

      // Session update triggered by the account-picker or MFA completion.
      if (trigger === "update" && session && typeof session === "object") {
        const req = session as { active_account_id?: unknown };

        // The browser asks for this after the code page, but its word is not
        // proof: clear the flag only if the server recorded this sign-in as passed.
        if (token.mfaPending && token.sub && typeof token.mfaChallenge === "string") {
          const { hasPassedChallenge } = await import("@/lib/mfa/challenge");
          if (await hasPassedChallenge(token.sub, token.mfaChallenge)) {
            token.mfaPending = false;
            token.mfaChallenge = undefined;
          }
        }

        // Account-picker — validate the requested account is in the user's known list.
        if (typeof req.active_account_id === "string") {
          const allowed =
            (token.accounts as AccountSummary[] | undefined)?.some((a) => a.id === req.active_account_id) ||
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
      if (token.email) session.user.email = token.email as string;
      session.user.active_account_id = (token.active_account_id as string | null | undefined) ?? null;
      if (token.accounts) {
        session.user.accounts = token.accounts as AccountSummary[];
      }
      // Expose MFA pending state so middleware and pages can check it.
      session.user.mfaPending = token.mfaPending === true;
      if (token.mfaPending) session.user.mfaChallenge = token.mfaChallenge as string | undefined;
      return session;
    },
  },

  pages: {
    signIn: "/login",
    error: "/login",
  },
});
