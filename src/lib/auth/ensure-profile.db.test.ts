// The Google / Microsoft sign-in callback and the redeem route, for logins that have no profile, against a real database. Runs only when
// PG_TEST_URL names a scratch database holding the full schema (supabase/ci/replay-migrations.sh):
//   PG_TEST_URL=postgres://wacrm@127.0.0.1:5432/scratch npx vitest run src/lib/auth/ensure-profile
import { randomUUID } from "crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { hashInviteToken } from "./invitations";

const url = process.env.PG_TEST_URL;
const h = vi.hoisted(() => ({ config: null as null | { callbacks: { jwt: unknown } }, session: vi.fn() }));
vi.mock("next-auth", () => ({
  default: (config: typeof h.config) => { h.config = config; return { handlers: {}, auth: h.session, signIn: vi.fn(), signOut: vi.fn() }; },
}));

describe.skipIf(!url)("a login without a profile: real database", () => {
  const run = randomUUID();
  const mail = (name: string) => `${name}-${run}@example.invalid`;
  let sql: ReturnType<typeof postgres>;
  let workspace: string;

  /** A login as handle_new_user leaves it when creating the profile failed. */
  async function orphan(name: string): Promise<string> {
    const [{ id }] = await sql`INSERT INTO auth.users (email, email_confirmed_at) VALUES (${mail(name)}, now()) RETURNING id`;
    await sql`DELETE FROM profiles WHERE user_id = ${id}`;
    await sql.begin(async (tx) => {
      const [{ id: account }] = await tx`SELECT id FROM accounts WHERE owner_user_id = ${id}`;
      await tx`SELECT set_config('vircle.purge_account', ${account}, true)`;
      await tx`DELETE FROM accounts WHERE id = ${account}`;
    });
    return id;
  }
  async function invite(name: string): Promise<string> {
    const token = `${name}-${run}`;
    await sql`INSERT INTO account_invitations (account_id, token_hash, role, created_by_user_id, expires_at, email)
              SELECT account_id, ${hashInviteToken(token)}, 'agent', user_id, now() + interval '1 day', ${mail(name)}
                FROM profiles WHERE account_id = ${workspace}::uuid AND account_role = 'owner'`;
    return token;
  }
  const profileOf = async (id: string) => (await sql`SELECT full_name, email, account_id, account_role FROM profiles WHERE user_id = ${id}`)[0];
  const signIn = (name: string) =>
    (h.config!.callbacks.jwt as (a: unknown) => Promise<Record<string, unknown>>)({
      token: {},
      user: { id: randomUUID(), email: mail(name), name: "Pat" },
      account: { provider: "google", type: "oidc" },
    });
  async function redeem(id: string, name: string, token: string) {
    h.session.mockResolvedValue({ user: { id, email: mail(name), name: "Pat" } });
    const { POST } = await import("@/app/api/invitations/[token]/redeem/route");
    return POST(new Request("http://localhost/", { method: "POST" }), { params: Promise.resolve({ token }) });
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_SSL = "false";
    vi.spyOn(console, "log").mockImplementation(() => {});
    sql = postgres(url!, { max: 2, ssl: false, onnotice: () => {} });
    await sql`UPDATE platform_settings SET value = 'true'::jsonb WHERE key = 'open_signup'`;
    const [{ id }] = await sql`INSERT INTO auth.users (email, email_confirmed_at) VALUES (${mail("owner")}, now()) RETURNING id`;
    workspace = (await profileOf(id)).account_id;
    await import("@/auth");
  });
  afterAll(async () => {
    const { getPool } = await import("@/lib/postgres/client");
    await Promise.all([sql.end(), getPool().end()]);
  });

  it("signing in with Google creates the profile, and the person can then accept an invitation", async () => {
    const id = await orphan("sso");
    const token = await signIn("sso");
    expect(token.sub).toBe(id);
    const before = await profileOf(id);
    expect(before).toMatchObject({ full_name: "Pat", email: mail("sso"), account_role: "owner" });
    expect(token.active_account_id).toBe(before.account_id);

    const res = await redeem(id, "sso", await invite("sso"));
    expect(await res.json()).toEqual({ ok: true, accountId: workspace });
    expect(await profileOf(id)).toMatchObject({ account_id: workspace, account_role: "agent", full_name: "Pat" });
  });

  it("accepting an invitation creates the profile and joins the workspace", async () => {
    const id = await orphan("invited");
    const res = await redeem(id, "invited", await invite("invited"));
    expect(await res.json()).toEqual({ ok: true, accountId: workspace });
    expect(await profileOf(id)).toMatchObject({ account_id: workspace, account_role: "agent", full_name: "Pat", email: mail("invited") });
  });

  it("two repairs at once make one workspace", async () => {
    const id = await orphan("twice");
    await Promise.all([signIn("twice"), signIn("twice"), signIn("twice")]);
    expect(await sql`SELECT 1 FROM accounts WHERE owner_user_id = ${id}`).toHaveLength(1);
  });
});
