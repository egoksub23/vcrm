const TENANT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Anyone can create a Microsoft organisation and put any address on an account in it, so only named organisations are believed.
function isAllowedTenant(tid: unknown): boolean {
  if (typeof tid !== "string" || !TENANT_ID.test(tid)) return false;
  const listed = `${process.env.AUTH_AZURE_AD_TENANT_ID ?? ""},${process.env.AUTH_AZURE_AD_ALLOWED_TENANTS ?? ""}`;
  return listed.toLowerCase().split(/[\s,]+/).includes(tid.toLowerCase());
}

/** The address a Google or Microsoft sign-in may be matched to a Halo login by, or null when there is none to trust. */
export function ssoEmail(
  provider: string,
  email: string | null | undefined,
  profile: { email_verified?: unknown; preferred_username?: unknown; tid?: unknown } | undefined,
): string | null {
  let address = email;
  if (provider === "microsoft-entra-id") {
    if (!isAllowedTenant(profile?.tid)) return null;
    // Accounts without a mailbox have no email claim; the sign-in name is on a domain that organisation has verified.
    const signInName = profile?.preferred_username;
    if (!address && typeof signInName === "string" && signInName.includes("@")) address = signInName;
  }
  if (provider === "google" && profile?.email_verified === false) return null;
  return address ? address.toLowerCase() : null;
}
