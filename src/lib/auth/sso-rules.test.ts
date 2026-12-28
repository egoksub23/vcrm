// Which Google and Microsoft sign-ins may go on. sign-up-confirm.db.test.ts checks the workspace rule against a real database.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ policy: "any", config: null as null | { callbacks: { signIn: unknown } } }));
vi.mock("next-auth", () => ({
  default: (config: typeof h.config) => { h.config = config; return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }; },
}));
vi.mock("@/lib/postgres/client", () => ({ getPool: () => async () => [{ policy: h.policy }] }));
await import("@/auth");
const { microsoftTenant, ssoRefusal } = await import("./sso-rules");

const MS = "microsoft-entra-id";
beforeEach(() => {
  h.policy = "any";
  vi.stubEnv("AUTH_AZURE_AD_TENANT_ID", "11111111-2222-3333-4444-555555555555");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.unstubAllEnvs());

describe("who vouches for the email", () => {
  it.each(["", "  ", "common", "Common", "organizations", "consumers"])("Microsoft is refused when the directory is %j", async (tenant) => {
    vi.stubEnv("AUTH_AZURE_AD_TENANT_ID", tenant);
    expect(microsoftTenant()).toBeNull();
    expect(await ssoRefusal(MS, "p@x.test", undefined)).toBe("oauth_failed");
  });

  it("Microsoft is taken from our own directory", async () => {
    expect(await ssoRefusal(MS, "p@x.test", undefined)).toBeNull();
  });

  it.each([false, undefined, "true"])("Google is refused when it says verified = %j", async (verified) => {
    expect(await ssoRefusal("google", "p@x.test", verified)).toBe("oauth_failed");
  });

  it("a sign-in without an email is refused", async () => {
    expect(await ssoRefusal("google", null, true)).toBe("oauth_failed");
  });
});

describe("the workspace's sign-in rule", () => {
  it.each([
    ["any", "google", null], ["any", MS, null],
    ["sso_only", "google", null], ["sso_only", MS, null],
    ["google_only", "google", null], ["google_only", MS, "use_google"],
    ["microsoft_only", "google", "use_microsoft"], ["microsoft_only", MS, null],
  ])("%s with %s gives %j", async (policy, provider, expected) => {
    h.policy = policy;
    expect(await ssoRefusal(provider, "p@x.test", true)).toBe(expected);
  });
});

describe("the sign-in callback", () => {
  const signIn = (type: string, provider: string) =>
    (h.config!.callbacks.signIn as (a: unknown) => Promise<unknown>)({
      user: { email: "p@x.test" }, account: { type, provider }, profile: { email_verified: true },
    });

  it("sends a refused person back to the sign-in page with the reason", async () => {
    h.policy = "google_only";
    expect(await signIn("oidc", MS)).toBe("/login?error=use_google");
    expect(await signIn("oidc", "google")).toBe(true);
  });

  it("leaves password sign-ins to their own check", async () => {
    h.policy = "google_only";
    expect(await signIn("credentials", "credentials")).toBe(true);
  });
});
