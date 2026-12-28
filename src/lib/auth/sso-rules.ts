import { getPool } from "@/lib/postgres/client";

/** What the sign-in page is told (`/login?error=`) when a Google or Microsoft sign-in is refused. */
export type SsoRefusal = "oauth_failed" | "use_google" | "use_microsoft";

/** Microsoft's shared tenants: anyone's directory, or anyone's personal account. */
const SHARED_TENANTS = new Set(["common", "organizations", "consumers"]);

/** The one Microsoft directory sign-ins may come from, or null when none is set. */
export function microsoftTenant(raw = process.env.AUTH_AZURE_AD_TENANT_ID): string | null {
  const tenant = raw?.trim();
  return tenant && !SHARED_TENANTS.has(tenant.toLowerCase()) ? tenant : null;
}

/**
 * Whether a Google or Microsoft sign-in may go on, decided before any login is looked up or made. Logins are matched by email, so the provider has
 * to vouch for the address: Google says so per sign-in, Microsoft only for its own directory. Then the workspace's sign-in rule (accounts.auth_policy)
 * applies: the person's own workspace, or for someone new the one that invited them. Null means go on. Throws when the rule cannot be read.
 */
export async function ssoRefusal(provider: string, email: string | null | undefined, emailVerified: unknown): Promise<SsoRefusal | null> {
  if (!email) return "oauth_failed";
  if (provider === "google" ? emailVerified !== true : !microsoftTenant()) return "oauth_failed";

  const sql = getPool();
  const rows = await sql`
    SELECT COALESCE(
      (SELECT a.auth_policy
         FROM auth.users u
         JOIN public.profiles p ON p.user_id = u.id
         JOIN public.accounts a ON a.id = p.account_id
        WHERE LOWER(u.email) = LOWER(${email}) AND u.deleted_at IS NULL
        LIMIT 1),
      (SELECT a.auth_policy
         FROM public.account_invitations i
         JOIN public.accounts a ON a.id = i.account_id
        WHERE i.id = public.find_pending_email_invitation(${email})),
      'any') AS policy
  ` as unknown as Array<{ policy: string }>;
  const policy = rows[0]?.policy;
  if (policy === "google_only" && provider !== "google") return "use_google";
  if (policy === "microsoft_only" && provider !== "microsoft-entra-id") return "use_microsoft";
  return null;
}
