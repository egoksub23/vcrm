// The session callback decides when a sign-in that owes a second step is unlocked.
import { beforeEach, describe, expect, it, vi } from "vitest";

type JwtArgs = { token: Record<string, unknown>; user?: unknown; account?: unknown; trigger?: string; session?: unknown };
const h = vi.hoisted(() => ({
  config: null as null | { callbacks: { jwt: (a: unknown) => Promise<Record<string, unknown>> } },
  passed: vi.fn(),
}));
vi.mock("next-auth", () => ({
  default: (config: typeof h.config) => { h.config = config; return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }; },
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (o: unknown) => o }));
vi.mock("next-auth/providers/google", () => ({ default: (o: unknown) => o }));
vi.mock("next-auth/providers/microsoft-entra-id", () => ({ default: (o: unknown) => o }));
vi.mock("@/lib/mfa/challenge", () => ({ hasPassedChallenge: h.passed }));
vi.mock("@/lib/postgres/db", () => ({ createAdminPgDb: () => { throw new Error("no database in this test"); } }));
await import("./auth");

const jwt = (a: JwtArgs) => h.config!.callbacks.jwt(a);
const signIn = (mfaRequired: boolean) =>
  jwt({ token: {}, user: { id: "u1", email: "a@b.test", mfaRequired }, account: { type: "credentials" } });

beforeEach(() => h.passed.mockResolvedValue(false));

describe("second step at sign-in", () => {
  it("is owed, with its own id per sign-in, only when the workspace requires it", async () => {
    const [a, b, none] = [await signIn(true), await signIn(true), await signIn(false)];
    expect(a.mfaPending).toBe(true);
    expect(a.mfaChallenge).toBeTruthy();
    expect(a.mfaChallenge).not.toBe(b.mfaChallenge);
    expect(none.mfaPending).toBe(false);
  });

  it("is not cleared because the browser says so", async () => {
    const token = await signIn(true);
    const after = await jwt({ token, trigger: "update", session: { mfaCompleted: true, mfaPending: false } });
    expect(after.mfaPending).toBe(true);
  });

  it("is cleared once the server recorded this very sign-in", async () => {
    const token = await signIn(true);
    const challenge = token.mfaChallenge;
    h.passed.mockImplementation(async (u: string, c: string) => u === "u1" && c === challenge);
    expect((await jwt({ token, trigger: "update", session: {} })).mfaPending).toBe(false);
    // Another sign-in by the same person still owes its own.
    expect((await jwt({ token: await signIn(true), trigger: "update", session: {} })).mfaPending).toBe(true);
  });
});
