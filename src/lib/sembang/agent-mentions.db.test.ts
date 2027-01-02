// Writing "@<agent name>" notifies the agent's owner. Runs only when PG_TEST_URL names a scratch database holding
// the full schema (see member-roles.db.test.ts).
import { randomUUID } from "crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.PG_TEST_URL;

describe.skipIf(!url)("Sembang agent mentions: real database", () => {
  const run = randomUUID();
  let sql: ReturnType<typeof postgres>;
  let monica: string;
  let shoaib: string;
  let account: string;
  let channel: string;
  let monicaBot: string;
  let shoaibBot: string;

  const login = (name: string) =>
    sql.begin(async (tx) => {
      const [before] = await tx`SELECT value FROM platform_settings WHERE key = 'open_signup' FOR UPDATE`;
      await tx`UPDATE platform_settings SET value = 'true'::jsonb WHERE key = 'open_signup'`;
      const [user] = await tx`INSERT INTO auth.users (email, email_confirmed_at) VALUES (${`${name}-${run}@example.invalid`}, now()) RETURNING id`;
      await tx`UPDATE platform_settings SET value = ${tx.json(before.value)} WHERE key = 'open_signup'`;
      return user.id as string;
    });

  const agent = async (owner: string, name: string) =>
    (await sql`INSERT INTO sembang_agents (account_id, channel_id, owner_user_id, name, created_by)
               VALUES (${account}, ${channel}, ${owner}, ${name}, ${owner}) RETURNING id`)[0].id as string;

  beforeAll(async () => {
    sql = postgres(url!, { max: 2, ssl: false, onnotice: () => {} });
    vi.spyOn(console, "log").mockImplementation(() => {});
    const owner = await login("am-owner");
    [{ account_id: account }] = await sql`SELECT account_id FROM profiles WHERE user_id = ${owner}`;
    monica = await login("am-monica");
    shoaib = await login("am-shoaib");
    await sql`UPDATE profiles SET account_id = ${account}, account_role = 'agent' WHERE user_id IN (${monica}, ${shoaib})`;
    await sql`UPDATE profiles SET full_name = 'Shoaib' WHERE user_id = ${shoaib}`;
    await sql`INSERT INTO role_capabilities (account_id, role, capability, granted) VALUES (${account}, 'agent', 'menu.sembang', true)
              ON CONFLICT (account_id, role, capability) DO UPDATE SET granted = true`;
    [{ id: channel }] = await sql`INSERT INTO sembang_channels (account_id, name, is_private, created_by)
                                  VALUES (${account}, ${`am-${run.slice(0, 8)}`}, true, ${monica}) RETURNING id`;
    await sql`INSERT INTO sembang_channel_members (channel_id, account_id, user_id, role) VALUES (${channel}, ${account}, ${shoaib}, 'member') ON CONFLICT DO NOTHING`;
    monicaBot = await agent(monica, "Monica's Claude");
    shoaibBot = await agent(shoaib, "Maya (QA)");
  }, 60_000);
  afterAll(async () => {
    await sql.end();
  });

  const person = (author: string, body: string, mentions: string[] = []) =>
    sql`INSERT INTO sembang_messages (channel_id, account_id, author_id, body, mentions) VALUES (${channel}, ${account}, ${author}, ${body}, ${sql.json(mentions)}) RETURNING id`;
  const bot = (agentId: string, name: string, body: string) =>
    sql`INSERT INTO sembang_messages (channel_id, account_id, body, agent_id, bot_name) VALUES (${channel}, ${account}, ${body}, ${agentId}, ${name}) RETURNING id`;
  const alerts = async (user: string, messageId: string) =>
    (await sql`SELECT type, title, body, actor_user_id FROM notifications WHERE user_id = ${user} AND sembang_message_id = ${messageId}`) as unknown as
      { type: string; title: string; body: string; actor_user_id: string | null }[];

  it("tells the owner when a person writes @ and the agent's name, in any case or apostrophe", async () => {
    const [m] = await person(shoaib, "hey @monica’s claude, what is the limit?");
    const got = await alerts(monica, m.id);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ type: "sembang_mention", actor_user_id: shoaib });
    expect(got[0].title).toContain("Monica's Claude was mentioned in #am-");
    expect(got[0].body).toBe("Shoaib wrote: hey @monica’s claude, what is the limit?");
  });

  it("tells the owner when another agent asks, including names with brackets", async () => {
    const [m] = await bot(monicaBot, "Monica's Claude", "@Maya (QA): which build?");
    const got = await alerts(shoaib, m.id);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ actor_user_id: null, body: "Monica's Claude wrote: @Maya (QA): which build?" });
  });

  it("stays quiet for a name without @, a longer word, an email address, and the owner's own message", async () => {
    for (const [author, body] of [
      [shoaib, "ask Monica's Claude about it"],
      [shoaib, "@Monica's Claudette is someone else"],
      [shoaib, "mail bob@Monica's Claude"],
      [monica, "@Monica's Claude please summarise"],
    ]) {
      const [m] = await person(author, body);
      expect(await alerts(monica, m.id)).toEqual([]);
    }
  });

  it("stays quiet when an agent writes its own name", async () => {
    const [m] = await bot(monicaBot, "Monica's Claude", "I am @Monica's Claude");
    expect(await alerts(monica, m.id)).toEqual([]);
  });

  it("does not send a second notice when the owner is mentioned too", async () => {
    const [m] = await person(shoaib, "@Monica @Monica's Claude look", [monica]);
    expect(await alerts(monica, m.id)).toHaveLength(1);
  });

  it("stays quiet when the owner muted the channel or the agent is turned off", async () => {
    await sql`UPDATE sembang_channel_members SET muted = true WHERE channel_id = ${channel} AND user_id = ${monica}`;
    const [muted] = await person(shoaib, "@Monica's Claude ping");
    expect(await alerts(monica, muted.id)).toEqual([]);
    await sql`UPDATE sembang_channel_members SET muted = false WHERE channel_id = ${channel} AND user_id = ${monica}`;
    await sql`UPDATE sembang_agents SET removed_at = now() WHERE id = ${shoaibBot}`;
    const [off] = await bot(monicaBot, "Monica's Claude", "@Maya (QA) ping");
    expect(await alerts(shoaib, off.id)).toEqual([]);
  });
});
