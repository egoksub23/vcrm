import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ssoEmail } from "./sso-email";

const ours = "11111111-2222-3333-4444-555555555555";
const partner = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const stranger = "99999999-9999-9999-9999-999999999999";
const microsoft = (email: string | undefined, profile: Record<string, unknown>) => ssoEmail("microsoft-entra-id", email, profile);

beforeEach(() => {
  vi.stubEnv("AUTH_AZURE_AD_TENANT_ID", "common");
  vi.stubEnv("AUTH_AZURE_AD_ALLOWED_TENANTS", `${ours}, ${partner.toUpperCase()}`);
});
afterEach(() => vi.unstubAllEnvs());

describe("ssoEmail", () => {
  it("takes the Microsoft email, or the sign-in name when there is no mailbox", () => {
    expect(microsoft("Pat@X.test", { tid: ours })).toBe("pat@x.test");
    expect(microsoft(undefined, { tid: partner, preferred_username: "Pat@X.test" })).toBe("pat@x.test");
    expect(microsoft(undefined, { tid: ours })).toBeNull();
  });

  it("refuses an organisation that is not listed", () => {
    expect(microsoft("pat@x.test", { tid: stranger })).toBeNull();
    expect(microsoft("pat@x.test", {})).toBeNull();
  });

  it("accepts the single tenant sign-in is pinned to without a list", () => {
    vi.stubEnv("AUTH_AZURE_AD_TENANT_ID", ours);
    vi.stubEnv("AUTH_AZURE_AD_ALLOWED_TENANTS", "");
    expect(microsoft("pat@x.test", { tid: ours })).toBe("pat@x.test");
  });

  it("refuses everyone when sign-in is open and nothing is listed", () => {
    vi.stubEnv("AUTH_AZURE_AD_ALLOWED_TENANTS", "");
    expect(microsoft("pat@x.test", { tid: ours })).toBeNull();
  });

  it("refuses a Google address Google has not verified", () => {
    expect(ssoEmail("google", "pat@x.test", { email_verified: false })).toBeNull();
    expect(ssoEmail("google", "pat@x.test", { email_verified: true })).toBe("pat@x.test");
  });
});
