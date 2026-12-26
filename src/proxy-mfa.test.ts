// What a session that still owes its second step can reach.
import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/auth", () => ({ auth: async () => ({ user: { id: "u1", mfaPending: true } }) }));
const { proxy } = await import("./proxy");
const go = (path: string, method = "GET") => proxy(new NextRequest(`https://app.test${path}`, { method }));

it.each([
  ["GET", "/mfa"], ["GET", "/api/auth/session"], ["POST", "/api/auth/session"], ["GET", "/api/auth/csrf"],
  ["POST", "/api/auth/signout"], ["GET", "/api/auth/mfa/status"], ["POST", "/api/auth/mfa/send-code"], ["POST", "/api/auth/mfa/verify"],
])("lets %s %s through, so the code page can finish or sign out", async (method, path) => {
  const res = await go(path, method);
  expect(res.status).toBe(200);
  expect(res.headers.get("location")).toBeNull();
});

it.each([
  "/api/auth/mfa/totp", "/api/auth/mfa/totp/setup", "/api/auth/mfa/totp/confirm",
  "/api/auth/change-password", "/api/account/mfa", "/api/account/invitations",
])("refuses %s", async (path) => {
  expect((await go(path)).status).toBe(401);
});

it("sends pages to the code page and remembers where to go next", async () => {
  const res = await go("/inbox?c=1");
  expect(res.status).toBe(307);
  expect(res.headers.get("location")).toBe("https://app.test/mfa?c=1&next=%2Finbox%3Fc%3D1");
});
