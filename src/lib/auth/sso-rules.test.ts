// The workspace's sign-in rule for Google and Microsoft (sso-email.test.ts covers which addresses are trusted). sign-up-confirm.db.test.ts checks the workspace rule against a real database.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ policy: "any", config: null as null | { callbacks: { signIn: unknown } } }));
vi.mock("next-auth", () => ({
  default: (config: typeof h.config) => { h.config = config; return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }; },
}));
vi.mock("@/lib/postgres/client", () => ({ getPool: () => async () => [{ policy: h.policy }] }));
await import("@/auth");
const { ssoRefusal } = await import("./sso-rules");

const MS = "microsoft-entra-id";
const OURS = "11111111-2222-3333-4444-555555555555";
beforeEach(() => {
  h.policy = "any";
  vi.stubEnv("AUTH_AZURE_AD_TENANT_ID", "common");
  vi.stubEnv("AUTH_AZURE_AD_ALLOWED_TENANTS", OURS);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.unstubAllEnvs());

describe("the workspace's sign-in rule", () => {
  it.each([
    ["any", "google", null], ["any", MS, null],
    ["sso_only", "google", null], ["sso_only", MS, null],
    ["google_only", "google", null], ["google_only", MS, "use_google"],
    ["microsoft_only", "google", "use_microsoft"], ["microsoft_only", MS, null],
  ])("%s with %s gives %j", async (policy, provider, expected) => {
    h.policy = policy;
    expect(await ssoRefusal(provider, "p@x.test")).toBe(expected);
  });
});

describe("the sign-in callback", () => {
  const signIn = (type: string, provider: string, profile: Record<string, unknown> = { email_verified: true, tid: OURS }) =>
    (h.config!.callbacks.signIn as (a: unknown) => Promise<unknown>)({
      user: { email: "p@x.test" }, account: { type, provider }, profile,
    });

  it("sends a refused person back to the sign-in page with the reason", async () => {
    h.policy = "google_only";
    expect(await signIn("oidc", MS)).toBe("/login?error=use_google");
    expect(await signIn("oidc", "google")).toBe(true);
  });

  it("refuses an address it cannot trust", async () => {
    expect(await signIn("oidc", MS, { tid: "99999999-9999-9999-9999-999999999999" })).toBe("/login?error=oauth_failed");
    expect(await signIn("oidc", "google", { email_verified: false })).toBe("/login?error=oauth_failed");
  });

  it("leaves password sign-ins to their own check", async () => {
    h.policy = "google_only";
    expect(await signIn("credentials", "credentials")).toBe(true);
  });
});
