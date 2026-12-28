import { afterEach, describe, expect, it, vi } from "vitest";

import { ssoEmail } from "./sso-email";

const tenant = "11111111-2222-3333-4444-555555555555";
afterEach(() => vi.unstubAllEnvs());

describe("ssoEmail", () => {
  it("takes the Microsoft email, or the sign-in name when there is no mailbox", () => {
    vi.stubEnv("AUTH_AZURE_AD_TENANT_ID", tenant);
    expect(ssoEmail("microsoft-entra-id", "Pat@X.test", {})).toBe("pat@x.test");
    expect(ssoEmail("microsoft-entra-id", undefined, { preferred_username: "Pat@X.test" })).toBe("pat@x.test");
    expect(ssoEmail("microsoft-entra-id", undefined, {})).toBeNull();
  });

  it.each(["", "common", "organizations"])("refuses Microsoft when the tenant is %j", (value) => {
    vi.stubEnv("AUTH_AZURE_AD_TENANT_ID", value);
    expect(ssoEmail("microsoft-entra-id", "pat@x.test", {})).toBeNull();
  });

  it("refuses a Google address Google has not verified", () => {
    expect(ssoEmail("google", "pat@x.test", { email_verified: false })).toBeNull();
    expect(ssoEmail("google", "pat@x.test", { email_verified: true })).toBe("pat@x.test");
  });
});
