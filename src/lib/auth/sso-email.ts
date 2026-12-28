const TENANT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The address a Google or Microsoft sign-in may be matched to a Halo login by, or null when there is none to trust.
 * Microsoft is accepted only for one named tenant: with "common", any tenant's admin can put anyone's address on an account.
 */
export function ssoEmail(
  provider: string,
  email: string | null | undefined,
  profile: { email_verified?: unknown; preferred_username?: unknown } | undefined,
): string | null {
  let address = email;
  if (provider === "microsoft-entra-id") {
    if (!TENANT_ID.test(process.env.AUTH_AZURE_AD_TENANT_ID ?? "")) return null;
    // Accounts without a mailbox have no email claim; the sign-in name is on a domain the tenant has verified.
    const signInName = profile?.preferred_username;
    if (!address && typeof signInName === "string" && signInName.includes("@")) address = signInName;
  }
  if (provider === "google" && profile?.email_verified === false) return null;
  return address ? address.toLowerCase() : null;
}
