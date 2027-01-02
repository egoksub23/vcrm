// A private channel, and a direct message, is read by the people in it and nobody else: a workspace admin has to join
// first, and joining is announced. Runs only when PG_TEST_URL names a scratch database holding the full schema (see
// member-roles.db.test.ts).
import { randomUUID } from "crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.PG_TEST_URL;

describe.skipIf(!url)("reading private Sembang channels: real database", { timeout: 60_000 }, () => {
  const run = randomUUID();
  let sql: ReturnType<typeof postgres>;
  let account: string;
  let creator: string;
  let member: string;
  let admin: string;
  let manager: string;

  const login = (name: string) =>
    sql.begin(async (tx) => {
      const [before] = await tx`SELECT value FROM platform_settings WHERE key = 'open_signup' FOR UPDATE`;
      await tx`UPDATE platform_settings SET value = 'true'::jsonb WHERE key = 'open_signup'`;
      const [user] = await tx`INSERT INTO auth.users (email, email_confirmed_at) VALUES (${`${name}-${run}@example.invalid`}, now()) RETURNING id`;
      await tx`UPDATE platform_settings SET value = ${tx.json(before.value)} WHERE key = 'open_signup'`;
      return user.id as string;
    });

  const channel = async (name: string, isPrivate = true, isDm = false) => {
    const [row] = await sql`
      INSERT INTO sembang_channels (account_id, name, is_private, is_dm, dm_key, created_by)
      VALUES (${account}, ${isDm ? null : `${name}-${run.slice(0, 8)}`}, ${isPrivate}, ${isDm},
              ${isDm ? `${name}-${run}` : null}, ${creator})
      RETURNING id`;
    await sql`INSERT INTO sembang_channel_members (channel_id, account_id, user_id) VALUES (${row.id}, ${account}, ${member}) ON CONFLICT DO NOTHING`;
    return row.id as string;
  };
  const say = async (channelId: string, body: string) =>
    (await sql`INSERT INTO sembang_messages (channel_id, account_id, author_id, body)
               VALUES (${channelId}, ${account}, ${creator}, ${body}) RETURNING id`)[0].id as string;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_SSL = "false";
    vi.spyOn(console, "log").mockImplementation(() => {});
    sql = postgres(url!, { max: 2, ssl: false, onnotice: () => {} });
    const owner = await login("pr-owner");
    [{ account_id: account }] = await sql`SELECT account_id FROM profiles WHERE user_id = ${owner}`;
    creator = await login("pr-creator");
    member = await login("pr-member");
    admin = await login("pr-admin");
    manager = await login("pr-manager");
    await sql`UPDATE profiles SET account_id = ${account}, account_role = 'agent' WHERE user_id IN (${creator}, ${member})`;
    await sql`UPDATE profiles SET account_id = ${account}, account_role = 'admin', full_name = 'Ada Admin' WHERE user_id = ${admin}`;
    // Not an admin, but the workspace gave their role "manage Sembang" (the creator and member share it, and are in
    // the channels anyway).
    await sql`UPDATE profiles SET account_id = ${account}, account_role = 'agent' WHERE user_id = ${manager}`;
    for (const capability of ["menu.sembang", "sembang.manage"]) {
      await sql`INSERT INTO role_capabilities (account_id, role, capability, granted) VALUES (${account}, 'agent', ${capability}, true)
                ON CONFLICT (account_id, role, capability) DO UPDATE SET granted = true`;
    }
  }, 60_000);
  afterAll(async () => {
    const { getPool } = await import("@/lib/postgres/client");
    await Promise.all([sql.end(), getPool().end()]);
  });

  const db = async (user: string) => (await import("@/lib/postgres/db")).createPgDb(user);
  const rows = async (user: string, table: string, column: string, value: string) => {
    const { data, error } = await (await db(user)).from(table).select("*").eq(column, value);
    expect(error).toBeNull();
    return (data ?? []) as unknown[];
  };

  /** One private channel holding something in every place content lives. */
  const filled = async (name: string) => {
    const channelId = await channel(name);
    const message = await say(channelId, "salary list https://example.invalid/pay");
    await sql`INSERT INTO sembang_attachments (message_id, account_id, storage_path, filename, size_bytes, mime_type)
              VALUES (${message}, ${account}, ${`${account}/pay.pdf`}, 'pay.pdf', 10, 'application/pdf')`;
    await sql`INSERT INTO sembang_reactions (message_id, account_id, user_id, emoji) VALUES (${message}, ${account}, ${member}, '+1')`;
    await sql`INSERT INTO sembang_pins (channel_id, message_id, account_id, pinned_by) VALUES (${channelId}, ${message}, ${account}, ${member})`;
    await sql`INSERT INTO sembang_bookmarks (channel_id, account_id, url, added_by) VALUES (${channelId}, ${account}, 'https://example.invalid/pay', ${member})`;
    await sql`INSERT INTO sembang_link_previews (message_id, account_id, url) VALUES (${message}, ${account}, 'https://example.invalid/pay')`;
    const [task] = await sql`INSERT INTO sembang_tasks (channel_id, account_id, title, created_by) VALUES (${channelId}, ${account}, 'Pay run', ${member}) RETURNING id`;
    await sql`INSERT INTO sembang_task_assignees (task_id, user_id, account_id, added_by) VALUES (${task.id}, ${member}, ${account}, ${member}) ON CONFLICT DO NOTHING`;
    await sql`INSERT INTO sembang_subtasks (task_id, account_id, title, created_by) VALUES (${task.id}, ${account}, 'Check totals', ${member})`;
    await sql`INSERT INTO sembang_task_comments (task_id, account_id, author_id, body) VALUES (${task.id}, ${account}, ${member}, 'ready')`;
    const places: [string, string, string][] = [
      ["sembang_messages", "channel_id", channelId],
      ["sembang_attachments", "message_id", message],
      ["sembang_reactions", "message_id", message],
      ["sembang_pins", "channel_id", channelId],
      ["sembang_bookmarks", "channel_id", channelId],
      ["sembang_link_previews", "message_id", message],
      ["sembang_tasks", "channel_id", channelId],
      ["sembang_task_assignees", "task_id", task.id],
      ["sembang_subtasks", "task_id", task.id],
      ["sembang_task_activity", "task_id", task.id],
      ["sembang_task_comments", "task_id", task.id],
    ];
    return { channelId, message, places };
  };
  const readable = async (user: string, places: [string, string, string][]) => {
    const found: string[] = [];
    for (const [table, column, value] of places) {
      if ((await rows(user, table, column, value)).length > 0) found.push(table);
    }
    return found;
  };

  it("gives an admin or Sembang manager who has not joined nothing out of a private channel", async () => {
    const { message, places } = await filled("payroll");
    expect((await (await db(manager)).rpc("is_sembang_manager", { p_account_id: account })).data).toBe(true);
    expect(await readable(member, places)).toEqual(places.map(([table]) => table));
    expect(await readable(admin, places)).toEqual([]);
    expect(await readable(manager, places)).toEqual([]);
    const { error } = await (await db(admin)).from("sembang_stars").insert({ message_id: message, account_id: account, user_id: admin });
    expect(error?.code).toBe("42501");
  });

  it("keeps a direct message to the people in it, and lets nobody add themselves to it", async () => {
    const dm = await channel("dm", true, true);
    await say(dm, "between us");
    expect(await rows(member, "sembang_messages", "channel_id", dm)).toHaveLength(1);
    for (const who of [admin, manager]) {
      expect(await rows(who, "sembang_messages", "channel_id", dm)).toEqual([]);
      const { error } = await (await db(who)).from("sembang_channel_members")
        .insert({ channel_id: dm, account_id: account, user_id: who, role: "member" });
      expect(error?.code).toBe("42501");
    }
    // Starting one still works: its creator adds the other person.
    const id = randomUUID();
    const started = await (await db(creator)).from("sembang_channels")
      .insert({ id, account_id: account, is_private: true, is_dm: true, dm_key: `new-${run}`, created_by: creator });
    expect(started.error).toBeNull();
    const added = await (await db(creator)).from("sembang_channel_members")
      .insert({ channel_id: id, account_id: account, user_id: member, role: "member" });
    expect(added.error).toBeNull();
  });

  it("lets the admin read once they have joined, and still shows them the channel and its members before", async () => {
    const { channelId, places } = await filled("board");
    expect(await rows(admin, "sembang_channels", "id", channelId)).toHaveLength(1);
    expect((await rows(admin, "sembang_channel_members", "channel_id", channelId)).length).toBeGreaterThan(0);
    const { error } = await (await db(admin)).rpc("join_sembang_channel_as_admin", { p_channel_id: channelId });
    expect(error).toBeNull();
    expect(await readable(admin, places)).toEqual(places.map(([table]) => table));
  });

  it("does not let someone who is not in a private channel open it to everyone", async () => {
    const closed = await channel("closed");
    for (const who of [admin, manager]) {
      const { error } = await (await db(who)).from("sembang_channels").update({ is_private: false }).eq("id", closed);
      expect(error?.code).toBe("42501");
    }
    expect((await sql`SELECT is_private FROM sembang_channels WHERE id = ${closed}`)[0].is_private).toBe(true);
    // The person who made it is its moderator and may.
    const { error } = await (await db(creator)).from("sembang_channels").update({ is_private: false }).eq("id", closed);
    expect(error).toBeNull();
    expect((await sql`SELECT is_private FROM sembang_channels WHERE id = ${closed}`)[0].is_private).toBe(false);
  });

  it("announces an admin who joins after emptying the channel", async () => {
    const emptied = await channel("emptied");
    await say(emptied, "old history");
    for (const who of [creator, member]) {
      const { error } = await (await db(admin)).from("sembang_channel_members").delete().eq("channel_id", emptied).eq("user_id", who);
      expect(error).toBeNull();
    }
    expect(await sql`SELECT 1 FROM sembang_channel_members WHERE channel_id = ${emptied}`).toHaveLength(0);
    const { error } = await (await db(admin)).rpc("join_sembang_channel_as_admin", { p_channel_id: emptied });
    expect(error).toBeNull();
    expect(await sql`SELECT 1 FROM sembang_messages WHERE channel_id = ${emptied} AND bot_name = 'Halo'`).toHaveLength(1);
  });

  it("does not let the join notice be removed or reworded, by the admin or a moderator", async () => {
    const noticed = await channel("noticed");
    await (await db(admin)).rpc("join_sembang_channel_as_admin", { p_channel_id: noticed });
    const [notice] = await sql`SELECT id, body FROM sembang_messages WHERE channel_id = ${noticed} AND bot_name = 'Halo'`;
    for (const who of [admin, creator]) {
      for (const change of [{ deleted_at: new Date().toISOString(), deleted_by: who }, { body: "nothing to see" }, { bot_name: "Someone" }]) {
        const { error } = await (await db(who)).from("sembang_messages").update(change).eq("id", notice.id);
        expect(error?.code).toBe("42501");
      }
    }
    const [after] = await sql`SELECT body, bot_name, deleted_at FROM sembang_messages WHERE id = ${notice.id}`;
    expect(after).toEqual({ body: notice.body, bot_name: "Halo", deleted_at: null });
    // People can still answer it.
    const reply = await (await db(member)).from("sembang_messages")
      .insert({ channel_id: noticed, account_id: account, author_id: member, body: "hello", parent_message_id: notice.id });
    expect(reply.error).toBeNull();
  });
});
