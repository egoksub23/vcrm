// Changing a login's email, from the settings screen to the link that makes it happen, against a real database. Runs only when PG_TEST_URL names a
// scratch database holding the full schema (see ensure-profile.db.test.ts).
import { randomUUID } from "crypto";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { hashInviteToken } from "./invitations";

const url = process.env.PG_TEST_URL;
type Config = { callbacks: { jwt: (a: unknown) => Promise<{ email?: string } | null> } };
const h = vi.hoisted(() => ({ config: null as unknown, mail: vi.fn(), session: vi.fn() }));
vi.mock("next-auth", () => ({
  default: (config: unknown) => { h.config = config; return { handlers: {}, auth: h.session, signIn: vi.fn(), signOut: vi.fn() }; },
}));
vi.mock("@/lib/email/workspace-mail", () => ({ sendWorkspaceEmail: h.mail }));

describe.skipIf(!url)("changing a login's email: real database", () => {
  const run = randomUUID();
  const mail = (name: string) => `${name}-${run}@example.invalid`;
  let sql: ReturnType<typeof postgres>;

  /** A confirmed login with its own workspace, signed in. */
  async function person(name: string) {
    const [{ id }] = await sql`INSERT INTO auth.users (email, email_confirmed_at) VALUES (${mail(name)}, now()) RETURNING id`;
    signInAs(id);
    return id as string;
  }
  const signInAs = (id: string | null) => h.session.mockResolvedValue(id ? { user: { id } } : null);
  const call = async (method: "PATCH" | "POST", body: unknown) => {
    const route = await import("@/app/api/account/me/email/route");
    return route[method](new Request("http://halo.test/api/account/me/email", { method, body: JSON.stringify(body) }));
  };
  const ask = (email: string) => call("PATCH", { email });
  const confirm = (token: string) => call("POST", { token });
  const emails = async (id: string) => {
    const [r] = await sql`SELECT u.email AS login, p.email AS profile, p.account_id FROM auth.users u JOIN profiles p ON p.user_id = u.id WHERE u.id = ${id}`;
    return { login: r.login, profile: r.profile };
  };
  const both = (email: string) => ({ login: email, profile: email });
  const sentTo = () => h.mail.mock.calls.map((c) => (c[1] as { to: string }).to);
  /** The token in the last link mailed. */
  const mailed = () => {
    const link = new URL((h.mail.mock.lastCall![1] as { text: string }).text.match(/http\S+/)![0]);
    expect(link.pathname).toBe("/confirm-email");
    return link.searchParams.get("token")!;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_SSL = "false";
    delete process.env.NEXT_PUBLIC_SITE_URL;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    sql = postgres(url!, { max: 2, ssl: false, onnotice: () => {} });
    await sql`UPDATE platform_settings SET value = 'true'::jsonb WHERE key = 'open_signup'`;
    await import("@/auth");
  });
  beforeEach(() => { h.mail.mockReset().mockResolvedValue({ status: "sent" }); });
  afterAll(async () => {
    const { getPool } = await import("@/lib/postgres/client");
    await Promise.all([sql.end(), getPool().end()]);
  });

  it("changes nothing until the link mailed to the new address is used", async () => {
    const id = await person("old");
    const res = await ask(`  ${mail("New").toUpperCase()} `);
    expect(await res.json()).toEqual({ pending: true });
    expect(sentTo()).toEqual([mail("new")]);
    expect(await emails(id)).toEqual(both(mail("old")));

    expect(await (await confirm(mailed())).json()).toEqual({ email: mail("new") });
    expect(await emails(id)).toEqual(both(mail("new")));
  });

  it("tells the old address once the change is made", async () => {
    await person("told");
    await ask(mail("told-new"));
    const token = mailed();
    expect(sentTo()).not.toContain(mail("told"));
    await confirm(token);
    expect(sentTo()).toEqual([mail("told-new"), mail("told")]);
    expect((h.mail.mock.lastCall![1] as { text: string }).text).toContain(mail("told-new"));
  });

  it("keeps the change when the old address cannot be told", async () => {
    const id = await person("untold");
    await ask(mail("untold-new"));
    const token = mailed();
    h.mail.mockResolvedValue({ status: "failed", detail: "down" });
    expect((await confirm(token)).status).toBe(200);
    expect(await emails(id)).toEqual(both(mail("untold-new")));
  });

  it("the link works only for the login that asked, and still works for it afterwards", async () => {
    const owner = await person("asker");
    await ask(mail("asker-new"));
    const token = mailed();
    const other = await person("other");
    expect((await confirm(token)).status).toBe(400);
    signInAs(null);
    expect((await confirm(token)).status).toBe(401);
    expect(await emails(other)).toEqual(both(mail("other")));
    signInAs(owner);
    expect((await confirm(token)).status).toBe(200);
  });

  it("the link works once", async () => {
    const id = await person("once");
    await ask(mail("once-new"));
    const token = mailed();
    await confirm(token);
    const again = await confirm(token);
    expect(again.status).toBe(400);
    expect((await again.json()).code).toBe("link_invalid");
    expect(await emails(id)).toEqual(both(mail("once-new")));
  });

  it("the link stops working after a day", async () => {
    const id = await person("late");
    await ask(mail("late-new"));
    const [{ hours }] = await sql`SELECT extract(epoch FROM expires - now()) / 3600 AS hours FROM verification_tokens WHERE identifier LIKE ${`email_change:${id}:%`}`;
    expect(Number(hours)).toBeCloseTo(24, 0);
    await sql`UPDATE verification_tokens SET expires = now() - interval '1 second' WHERE identifier LIKE ${`email_change:${id}:%`}`;
    expect((await confirm(mailed())).status).toBe(400);
    expect(await emails(id)).toEqual(both(mail("late")));
  });

  it("asking again, or asking for the current address, cancels the earlier link", async () => {
    const id = await person("twice");
    await ask(mail("typo"));
    const typo = mailed();
    await ask(mail("meant"));
    const meant = mailed();
    expect((await confirm(typo)).status).toBe(400);
    h.mail.mockClear();
    expect(await (await ask(mail("twice"))).json()).toEqual({ pending: false });
    expect(h.mail).not.toHaveBeenCalled();
    expect((await confirm(meant)).status).toBe(400);
    expect(await emails(id)).toEqual(both(mail("twice")));
  });

  it("an address another login uses gets no mail, and the answer does not say so", async () => {
    await person("taken");
    await person("wants");
    const res = await ask(mail("TAKEN"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ pending: true });
    expect(h.mail).not.toHaveBeenCalled();
  });

  it("an address another login took in the meantime is refused", async () => {
    const id = await person("slow");
    await ask(mail("raced"));
    const token = mailed();
    await person("raced");
    signInAs(id);
    expect((await confirm(token)).status).toBe(400);
    expect(await emails(id)).toEqual(both(mail("slow")));
  });

  it("asking joins no workspace that invited the address", async () => {
    const owner = await person("inviter");
    await sql`INSERT INTO account_invitations (account_id, token_hash, role, created_by_user_id, expires_at, email)
              SELECT account_id, ${hashInviteToken(`i-${run}`)}, 'agent', user_id, now() + interval '1 day', ${mail("invited")} FROM profiles WHERE user_id = ${owner}`;
    const id = await person("outsider");
    const workspace = async () => (await sql`SELECT account_id FROM profiles WHERE user_id = ${id}`)[0].account_id;
    const before = await workspace();
    await ask(mail("invited"));
    expect(await workspace()).toBe(before);
    expect((await sql`SELECT accepted_at FROM account_invitations WHERE email = ${mail("invited")}`)[0].accepted_at).toBeNull();
  });

  it("the session carries the new address without signing in again", async () => {
    const id = await person("session");
    const read = () => (h.config as Config).callbacks.jwt({ token: { sub: id, email: mail("session") } });
    await ask(mail("session-new"));
    expect((await read())!.email).toBe(mail("session"));
    await confirm(mailed());
    expect((await read())!.email).toBe(mail("session-new"));
  });

  it("says so when the link cannot be sent", async () => {
    const id = await person("nomail");
    h.mail.mockResolvedValue({ status: "not_configured" });
    const res = await ask(mail("nomail-new"));
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("email_not_sent");
    expect(await emails(id)).toEqual(both(mail("nomail")));
  });

  it("limits how many links one login can have mailed", async () => {
    await person("eager");
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await ask(mail(`eager-${i}`))).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it("limits how many links one address can be sent, whoever asks", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      await person(`crowd-${i}`);
      statuses.push((await ask(mail("target"))).status);
    }
    expect(statuses.at(-1)).toBe(429);
  });

  it("refuses something that is not an address or not a token", async () => {
    await person("typos");
    expect((await ask("nope")).status).toBe(400);
    expect((await call("PATCH", { email: 5 })).status).toBe(400);
    expect((await call("POST", { token: 5 })).status).toBe(400);
  });
});
