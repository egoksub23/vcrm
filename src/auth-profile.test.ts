// A login without a profile: the two places that repair it (Google / Microsoft sign-in and accepting an invitation), and what they do when
// the repair fails. ensure-profile.db.test.ts runs the same two against a real database.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Jwt = (a: unknown) => Promise<Record<string, unknown>>;
const h = vi.hoisted(() => ({
  config: null as null | { providers: Array<{ id: string; type: string }>; callbacks: { jwt: unknown } },
  session: vi.fn(),
  profile: { data: null as unknown, error: null as null | { message: string } },
  adminRpc: vi.fn(),
  userRpc: vi.fn(),
  logins: [] as Array<{ id: string; confirmed: boolean }>,
}));
// The providers are the real ones: their type decides which way the callback goes.
vi.mock("next-auth", () => ({
  default: (config: typeof h.config) => { h.config = config; return { handlers: {}, auth: h.session, signIn: vi.fn(), signOut: vi.fn() }; },
}));
vi.mock("@/lib/postgres/client", () => ({
  getPool: () => Object.assign(async (parts: TemplateStringsArray) => (parts.join("").includes("INSERT INTO auth.users") ? [{ id: "new-login" }] : h.logins), { json: (v: unknown) => v }),
}));
vi.mock("@/lib/postgres/db", () => {
  const query = { select: () => query, eq: () => query, maybeSingle: async () => h.profile, then: (ok: (v: unknown) => void) => ok({ data: [], error: null }) };
  return { createAdminPgDb: () => ({ from: () => query, rpc: h.adminRpc }), createPgDb: () => ({ rpc: h.userRpc }) };
});
await import("./auth");
const { POST } = await import("./app/api/invitations/[token]/redeem/route");

const signIn = (provider: string) =>
  (h.config!.callbacks.jwt as Jwt)({
    token: { sub: "random-id-from-auth-js" },
    user: { id: "random-id-from-auth-js", email: "p@x.test", name: "Pat" },
    account: { provider, type: h.config!.providers.find((p) => p.id === provider)!.type },
    profile: { tid: "11111111-2222-3333-4444-555555555555" },
  });
const redeem = () =>
  POST(new Request("http://localhost/api/invitations/t/redeem", { method: "POST" }), { params: Promise.resolve({ token: "t" }) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("AUTH_AZURE_AD_TENANT_ID", "11111111-2222-3333-4444-555555555555");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.logins = [{ id: "login-1", confirmed: true }];
  h.profile = { data: null, error: null };
  h.adminRpc.mockResolvedValue({ data: null, error: null });
  h.userRpc.mockResolvedValue({ data: "workspace-1", error: null });
  h.session.mockResolvedValue({ user: { id: "login-1", email: "p@x.test", name: "Pat" } });
});

describe.each(["google", "microsoft-entra-id"])("signing in with %s", (provider) => {
  it("uses our login, not the id Auth.js made up, and repairs a missing profile", async () => {
    expect((await signIn(provider)).sub).toBe("login-1");
    expect(h.adminRpc).toHaveBeenCalledExactlyOnceWith("bootstrap_user_profile", { p_user_id: "login-1", p_display_name: "Pat" });
  });

  it("leaves a login with a profile alone", async () => {
    h.profile.data = { user_id: "login-1", account_id: "workspace-1" };
    expect((await signIn(provider)).active_account_id).toBe("workspace-1");
    expect(h.adminRpc).not.toHaveBeenCalled();
  });

  it("checks a login it has just created too", async () => {
    h.logins = [];
    expect((await signIn(provider)).sub).toBe("new-login");
    expect(h.adminRpc).toHaveBeenCalledWith("bootstrap_user_profile", expect.objectContaining({ p_user_id: "new-login" }));
  });

  it("stops when the profile cannot be created or read", async () => {
    h.adminRpc.mockResolvedValue({ data: null, error: { message: "refused", code: "22023" } });
    await expect(signIn(provider)).rejects.toThrow("refused");
    h.profile = { data: null, error: { message: "database down" } };
    await expect(signIn(provider)).rejects.toThrow("database down");
  });
});

describe("a session read after sign-in", () => {
  const read = () => (h.config!.callbacks.jwt as Jwt)({ token: { sub: "login-1" } });

  it("is kept while its login exists", async () => {
    expect(await read()).toEqual({ sub: "login-1" });
  });

  it("is ended when there is no such login", async () => {
    h.logins = [];
    expect(await read()).toBeNull();
  });

  it("is kept when the database cannot be asked", async () => {
    h.logins = { then: (_ok: unknown, fail: (e: Error) => void) => fail(new Error("database down")) } as never;
    expect(await read()).toEqual({ sub: "login-1" });
  });
});

describe("accepting an invitation", () => {
  it("repairs a missing profile first", async () => {
    const res = await redeem();
    expect(await res.json()).toEqual({ ok: true, accountId: "workspace-1" });
    expect(h.adminRpc).toHaveBeenCalledExactlyOnceWith("bootstrap_user_profile", { p_user_id: "login-1", p_display_name: "Pat" });
    expect(h.adminRpc.mock.invocationCallOrder[0]).toBeLessThan(h.userRpc.mock.invocationCallOrder[0]);
  });

  it("does not repair a login that has a profile", async () => {
    h.profile.data = { user_id: "login-1" };
    expect((await redeem()).status).toBe(200);
    expect(h.adminRpc).not.toHaveBeenCalled();
  });

  it("answers 500 and leaves the invitation unused when the repair fails", async () => {
    h.adminRpc.mockResolvedValue({ data: null, error: { message: "internal detail", code: "22023" } });
    const res = await redeem();
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("internal detail");
    expect(h.userRpc).not.toHaveBeenCalled();
  });
});
