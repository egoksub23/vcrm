import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// --- Scenario knob ---------------------------------------------------------
// `mockSession` — the session `auth()` resolves to.
let mockSession: { user: { id: string; email: string } } | null = null;

vi.mock("@/auth", () => ({
  auth: async () => mockSession,
}));

const { proxy } = await import("./proxy");

beforeEach(() => {
  mockSession = null;
});

afterEach(() => vi.clearAllMocks());

const SESSION = { user: { id: "user-1", email: "user@example.com" } };

describe("proxy — route protection", () => {
  it("redirects a signed-in user off /login to /dashboard", async () => {
    mockSession = SESSION;
    const res = await proxy(new NextRequest("https://app.test/login"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/dashboard");
  });

  it("redirects an unauthenticated user from /dashboard to /login", async () => {
    mockSession = null;
    const res = await proxy(new NextRequest("https://app.test/dashboard"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
  });

  it("redirects a signed-in user with an invite token to /join/<token>", async () => {
    mockSession = SESSION;
    const res = await proxy(
      new NextRequest("https://app.test/login?invite=abc123"),
    );
    expect(res.headers.get("location")).toContain("/join/abc123");
  });

  it("passes through for a signed-in user on a protected page, handing the browser no token of its own", async () => {
    mockSession = SESSION;
    const res = await proxy(new NextRequest("https://app.test/dashboard"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("lets a signed-out visitor reach /login, setting no cookie", async () => {
    const res = await proxy(new NextRequest("https://app.test/login"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
