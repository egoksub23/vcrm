// Password sign-up from the form to the first sign-in, and Google meeting a login nobody confirmed, against a real database. Runs only when
// PG_TEST_URL names a scratch database holding the full schema (see ensure-profile.db.test.ts).
import { randomUUID } from "crypto";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { hashInviteToken } from "./invitations";

const url = process.env.PG_TEST_URL;
type Config = { providers: Array<{ id?: string; options?: { authorize?: unknown } }>; callbacks: { jwt: unknown } };
const h = vi.hoisted(() => ({ config: null as unknown, mail: vi.fn() }));
vi.mock("next-auth", () => ({
  default: (config: unknown) => { h.config = config; return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }; },
}));
vi.mock("@/lib/email/workspace-mail", () => ({ sendWorkspaceEmail: h.mail }));

describe.skipIf(!url)("signing up with a password: real database", () => {
  const run = randomUUID();
  const mail = (name: string) => `${name}-${run}@example.invalid`;
  let sql: ReturnType<typeof postgres>;
  let workspace: string;
  let ip = 0;

  async function signUp(name: string, password: string, inviteToken?: string) {
    const { POST } = await import("@/app/api/auth/signup/route");
    return POST(new Request("http://halo.test/api/auth/signup", {
      method: "POST",
      headers: { "x-forwarded-for": `10.0.0.${++ip}` },
      body: JSON.stringify({ email: mail(name), password, fullName: "Pat Lee", inviteToken }),
    }));
  }
  /** The token in the last mail sent. */
  const mailed = () => new URL((h.mail.mock.lastCall![1] as { text: string }).text.match(/http\S+/)![0]).searchParams;
  const signIn = (name: string, password: string, confirmToken?: string) => {
    const credentials = (h.config as Config).providers.find((p) => p.options?.authorize)!;
    return (credentials.options!.authorize as (c: unknown) => Promise<{ id: string; name: string } | null>)({ email: mail(name), password, confirmToken });
  };
  const google = (name: string) =>
    ((h.config as Config).callbacks.jwt as (a: unknown) => Promise<{ sub: string }>)({
      token: {}, user: { id: randomUUID(), email: mail(name), name: "Real Owner" }, account: { provider: "google", type: "oidc" },
    });
  const login = async (name: string) =>
    (await sql`SELECT u.id, u.email_confirmed_at, u.encrypted_password, p.full_name, p.account_id
                 FROM auth.users u LEFT JOIN profiles p ON p.user_id = u.id WHERE u.email = ${mail(name)}`)[0];
  async function invite(name: string, forEmail: string | null) {
    const token = `${name}-${run}`;
    await sql`INSERT INTO account_invitations (account_id, token_hash, role, created_by_user_id, expires_at, email)
              SELECT account_id, ${hashInviteToken(token)}, 'agent', user_id, now() + interval '1 day', ${forEmail}
                FROM profiles WHERE account_id = ${workspace}::uuid AND account_role = 'owner'`;
    return token;
  }
  const openSignUp = (open: boolean) => sql`UPDATE platform_settings SET value = to_jsonb(${open}::boolean) WHERE key = 'open_signup'`;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_SSL = "false";
    delete process.env.NEXT_PUBLIC_SITE_URL;
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    sql = postgres(url!, { max: 2, ssl: false, onnotice: () => {} });
    await openSignUp(true);
    const [{ id }] = await sql`INSERT INTO auth.users (email, email_confirmed_at) VALUES (${mail("owner")}, now()) RETURNING id`;
    workspace = (await sql`SELECT account_id FROM profiles WHERE user_id = ${id}`)[0].account_id;
    await import("@/auth");
  });
  beforeEach(async () => {
    h.mail.mockReset().mockResolvedValue({ status: "sent" });
    await openSignUp(true);
  });
  afterAll(async () => {
    const { getPool } = await import("@/lib/postgres/client");
    await Promise.all([sql.end(), getPool().end()]);
  });

  it("needs both the link and the password, once", async () => {
    expect((await signUp("new", "secret-1")).status).toBe(200);
    const token = mailed().get("confirm")!;
    expect((await login("new")).email_confirmed_at).toBeNull();

    expect(await signIn("new", "secret-1")).toBeNull();
    expect(await signIn("new", "wrong", token)).toBeNull();
    expect(await signIn("new", "secret-1", "0".repeat(64))).toBeNull();
    expect(await signIn("new", "secret-1", token)).toMatchObject({ name: "Pat Lee" });
    expect(await signIn("new", "secret-1")).toMatchObject({ name: "Pat Lee" });
    expect((await login("new")).full_name).toBe("Pat Lee");
  });

  it("a link works only for the login it was mailed for", async () => {
    await signUp("first", "secret-1");
    const token = mailed().get("confirm")!;
    await signUp("second", "secret-2");
    expect(await signIn("second", "secret-2", token)).toBeNull();
    expect(await signIn("first", "secret-1", token)).not.toBeNull();
  });

  it("signing up again before confirming replaces the password and the link", async () => {
    await signUp("again", "stranger");
    const old = mailed().get("confirm")!;
    await signUp("again", "mine");
    expect(await signIn("again", "stranger", old)).toBeNull();
    expect(await signIn("again", "mine", old)).toBeNull();
    expect(await signIn("again", "mine", mailed().get("confirm")!)).not.toBeNull();
  });

  it("signing up with a login in use changes nothing, sends nothing and does not say so", async () => {
    await signUp("used", "mine");
    await signIn("used", "mine", mailed().get("confirm")!);
    h.mail.mockClear();
    const res = await signUp("used", "stranger");
    expect(await res.json()).toEqual({ success: true });
    expect(h.mail).not.toHaveBeenCalled();
    expect(await signIn("used", "stranger")).toBeNull();
    expect(await signIn("used", "mine")).not.toBeNull();
  });

  it("an invited address joins the workspace only once it is confirmed", async () => {
    await openSignUp(false);
    const invitation = await invite("guest", mail("guest"));
    await signUp("guest", "secret-1", invitation);
    expect(h.mail.mock.lastCall![0]).toBe(workspace);
    expect(mailed().get("invite")).toBe(invitation);
    expect((await login("guest")).account_id).not.toBe(workspace);
    await signIn("guest", "secret-1", mailed().get("confirm")!);
    expect((await login("guest")).account_id).toBe(workspace);
  });

  it("an invitation link lets someone sign up while sign-up is by invitation only", async () => {
    await openSignUp(false);
    const refused = await signUp("stranger", "secret-1");
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe("invite_only");
    expect((await signUp("linked", "secret-1", await invite("linked", null))).status).toBe(200);
  });

  it("says so when the mail cannot be sent, and trying again works", async () => {
    h.mail.mockResolvedValue({ status: "not_configured" });
    const res = await signUp("nomail", "secret-1");
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("email_not_sent");
    h.mail.mockResolvedValue({ status: "sent" });
    expect((await signUp("nomail", "secret-1")).status).toBe(200);
    expect(await signIn("nomail", "secret-1", mailed().get("confirm")!)).not.toBeNull();
  });

  it("Google takes over a login nobody confirmed, without the password a stranger gave it", async () => {
    await signUp("claimed", "stranger");
    const token = mailed().get("confirm")!;
    const { sub } = await google("claimed");
    expect(await login("claimed")).toMatchObject({ id: sub, encrypted_password: null });
    expect((await login("claimed")).email_confirmed_at).not.toBeNull();
    expect(await signIn("claimed", "stranger", token)).toBeNull();
  });

  it("Google leaves the password of a confirmed login alone", async () => {
    await signUp("both", "mine");
    await signIn("both", "mine", mailed().get("confirm")!);
    await google("both");
    expect(await signIn("both", "mine")).not.toBeNull();
  });

  it("someone new from Google keeps their name", async () => {
    await google("fresh");
    expect((await login("fresh")).full_name).toBe("Real Owner");
  });

  it("the workspace's rule holds for its people and for those it invited", async () => {
    const { ssoRefusal } = await import("./sso-rules");
    await invite("asked", mail("asked"));
    await sql`UPDATE accounts SET auth_policy = 'microsoft_only' WHERE id = ${workspace}`;
    try {
      expect(await ssoRefusal("google", mail("OWNER"), true)).toBe("use_microsoft");
      expect(await ssoRefusal("google", mail("asked"), true)).toBe("use_microsoft");
      expect(await ssoRefusal("google", mail("nobody"), true)).toBeNull();
    } finally {
      await sql`UPDATE accounts SET auth_policy = 'any' WHERE id = ${workspace}`;
    }
  });
});
