// Who gets a browser alert for a new Sembang message, against the real schema. Runs only when PG_TEST_URL names a
// scratch database holding the full schema (supabase/ci/replay-migrations.sh):
//   PG_TEST_URL=postgres://wacrm@127.0.0.1:5432/scratch npx vitest run src/lib/sembang/push-notify.db
import { randomUUID } from "crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.PG_TEST_URL;

const sent = vi.hoisted(() => [] as { endpoint: string; payload: Record<string, unknown> }[]);
vi.mock("web-push", () => ({
  setVapidDetails: vi.fn(),
  sendNotification: vi.fn(async (sub: { endpoint: string }, payload: string) => {
    sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) });
  }),
}));

describe.skipIf(!url)("Sembang browser alerts: real database", () => {
  const run = randomUUID();
  let sql: ReturnType<typeof postgres>;
  const people: Record<string, string> = {};
  let account: string;
  let channel: string;
  let name: string;

  // Sign-up is opened inside this transaction only and put back before it commits: other test files
  // share the database and switch it on and off while this one runs.
  const login = (who: string) =>
    sql.begin(async (tx) => {
      const [before] = await tx`SELECT value FROM platform_settings WHERE key = 'open_signup' FOR UPDATE`;
      await tx`UPDATE platform_settings SET value = 'true'::jsonb WHERE key = 'open_signup'`;
      const [user] = await tx`INSERT INTO auth.users (email, email_confirmed_at) VALUES (${`${who}-${run}@example.invalid`}, now()) RETURNING id`;
      await tx`UPDATE platform_settings SET value = ${tx.json(before.value)} WHERE key = 'open_signup'`;
      return user.id as string;
    });
  const endpoint = (who: string) => `https://push.example.invalid/${run}/${who}`;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_SSL = "false";
    process.env.VAPID_PUBLIC_KEY = "test-public";
    process.env.VAPID_PRIVATE_KEY = "test-private";
    vi.spyOn(console, "log").mockImplementation(() => {});
    sql = postgres(url!, { max: 2, ssl: false, onnotice: () => {} });

    people.owner = await login("owner");
    [{ account_id: account }] = await sql`SELECT account_id FROM profiles WHERE user_id = ${people.owner}`;
    await sql`UPDATE profiles SET full_name = 'Olive Owner' WHERE user_id = ${people.owner}`;
    for (const who of ["member", "muted", "bystander", "revoked"]) people[who] = await login(who);
    await sql`UPDATE profiles SET account_id = ${account}, account_role = 'agent'
              WHERE user_id IN (${people.member}, ${people.muted}, ${people.bystander}, ${people.revoked})`;
    await sql`INSERT INTO role_capabilities (account_id, role, capability, granted) VALUES (${account}, 'agent', 'menu.sembang', true)
              ON CONFLICT (account_id, role, capability) DO UPDATE SET granted = true`;

    name = `alerts-${run.slice(0, 8)}`;
    [{ id: channel }] = await sql`INSERT INTO sembang_channels (account_id, name, is_private, created_by)
                                  VALUES (${account}, ${name}, true, ${people.owner}) RETURNING id`;
    for (const who of ["member", "muted", "revoked"]) {
      await sql`INSERT INTO sembang_channel_members (channel_id, account_id, user_id) VALUES (${channel}, ${account}, ${people[who]})`;
    }
    await sql`UPDATE sembang_channel_members SET muted = true WHERE channel_id = ${channel} AND user_id = ${people.muted}`;
    // Someone whose account moved on still has a membership row and a browser subscription.
    const [{ account_id: elsewhere }] = await sql`SELECT account_id FROM profiles WHERE user_id = ${await login("elsewhere")}`;
    await sql`UPDATE profiles SET account_id = ${elsewhere} WHERE user_id = ${people.revoked}`;

    for (const [who, id] of Object.entries(people)) {
      await sql`INSERT INTO sembang_push_subscriptions (account_id, user_id, endpoint, p256dh, auth_key)
                VALUES (${account}, ${id}, ${endpoint(who)}, 'key', 'auth')`;
    }
  });
  afterAll(async () => {
    const { getPool } = await import("@/lib/postgres/client");
    await Promise.all([sql.end(), getPool().end()]);
  });

  async function post(senderId: string | null, senderName?: string) {
    sent.length = 0;
    const { sendSembangPushNotifications } = await import("./push-notify");
    await sendSembangPushNotifications({ accountId: account, channelId: channel, messageId: "m1", messageBody: "lunch?", senderId, senderName });
    return sent;
  }

  it("alerts the other members, not the sender, muted people, non-members or people who lost access", async () => {
    const out = await post(people.owner);
    expect(out.map((s) => s.endpoint)).toEqual([endpoint("member")]);
    expect(out[0].payload).toMatchObject({
      title: `#${name} · Olive Owner`,
      body: "lunch?",
      url: `/sembang?c=${channel}`,
      channelId: channel,
      messageId: "m1",
    });
  });

  it("alerts every member, the owner included, for a post with no person behind it", async () => {
    const out = await post(null, "Build bot");
    expect(out.map((s) => s.endpoint).sort()).toEqual([endpoint("member"), endpoint("owner")].sort());
    expect(out[0].payload.title).toBe(`#${name} · Build bot`);
  });
});
