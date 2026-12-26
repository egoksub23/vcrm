import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  user: null as Record<string, unknown> | null,
  pass: vi.fn(), verifyOtp: vi.fn(), verifyTotp: vi.fn(), limit: vi.fn(),
  sql: vi.fn(),
}));
vi.mock("@/auth", () => ({ auth: async () => (h.user ? { user: h.user } : null) }));
vi.mock("@/lib/postgres/client", () => ({ getPool: () => h.sql }));
vi.mock("@/lib/mfa/challenge", () => ({ passChallenge: h.pass }));
vi.mock("@/lib/mfa/otp", () => ({ verifyOtp: h.verifyOtp, verifyDeviceToken: vi.fn(), generateDeviceToken: vi.fn(), storeTrustedDevice: vi.fn() }));
vi.mock("@/lib/mfa/totp", () => ({ verifyTotp: h.verifyTotp, decryptSecret: () => "s", encryptSecret: () => "e", generateTotpSecret: () => "s", totpUri: () => "u" }));
vi.mock("@/lib/rate-limit-shared", () => ({ checkSharedRateLimit: h.limit }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: vi.fn() }) }));

const { POST: verify } = await import("./verify/route");
const { GET: setup } = await import("./totp/setup/route");
const { POST: confirm } = await import("./totp/confirm/route");
const { DELETE: remove } = await import("./totp/route");

const post = (body: unknown) => new Request("https://app.test/x", { method: "POST", body: JSON.stringify(body) });
const pending = { id: "u1", email: "a@b.test", active_account_id: "acc", mfaPending: true, mfaChallenge: "ch-1" };

beforeEach(() => {
  h.user = pending;
  h.limit.mockResolvedValue({ success: true });
  h.sql.mockResolvedValue([{ secret_encrypted: "x", verified_at: new Date() }]);
});

describe("entering a code", () => {
  it("records this sign-in only when the code is right", async () => {
    h.verifyOtp.mockResolvedValue({ ok: false, reason: "wrong" });
    expect((await verify(post({ code: "111111", method: "email" }))).status).toBe(400);
    expect(h.pass).not.toHaveBeenCalled();

    h.verifyOtp.mockResolvedValue({ ok: true });
    expect((await verify(post({ code: "222222", method: "email" }))).status).toBe(200);
    expect(h.pass).toHaveBeenCalledWith(h.sql, { userId: "u1", accountId: "acc", challenge: "ch-1", method: "email" });
  });

  it("stops checking after too many tries, for authenticator codes as well", async () => {
    h.limit.mockResolvedValue({ success: false });
    expect((await verify(post({ code: "111111", method: "totp" }))).status).toBe(429);
    expect(h.verifyTotp).not.toHaveBeenCalled();
  });
});

it("a password alone cannot add, confirm or remove an authenticator app", async () => {
  for (const res of [await setup(), await confirm(post({ code: "111111" })), await remove()]) expect(res.status).toBe(401);
  expect(h.sql).not.toHaveBeenCalled();
});
