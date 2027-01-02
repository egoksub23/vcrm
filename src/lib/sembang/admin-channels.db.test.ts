// Workspace admins and platform admins find and join private channels in their own workspace, and the channel is
// told when they do. Runs only when PG_TEST_URL names a scratch database holding the full schema (see
// member-roles.db.test.ts).
import { randomUUID } from "crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.PG_TEST_URL;

describe.skipIf(!url)("Sembang private channels for admins: real database", () => {
  const run = randomUUID();
  let sql: ReturnType<typeof postgres>;
  let platform: string;
  let creator: string;
  let colleague: string;
  let admin: string;
  let member: string;
  let stranger: string;
  let account: string;
  let hidden: string;
  let second: string;
  let dm: string;
  let open: string;

  const login = (name: string) =>
    sql.begin(async (tx) => {
      const [before] = await tx`SELECT value FROM platform_settings WHERE key = 'open_signup' FOR UPDATE`;
      await tx`UPDATE platform_settings SET value = 'true'::jsonb WHERE key = 'open_signup'`;
      const [user] = await tx`INSERT INTO auth.users (email, email_confirmed_at) VALUES (${`${name}-${run}@example.invalid`}, now()) RETURNING id`;
      await tx`UPDATE platform_settings SET value = ${tx.json(before.value)} WHERE key = 'open_signup'`;
      return user.id as string;
    });

  const channel = async (name: string, isPrivate: boolean, isDm = false) =>
    (await sql`INSERT INTO sembang_channels (account_id, name, is_private, is_dm, dm_key, created_by)
               VALUES (${account}, ${isDm ? null : `${name}-${run.slice(0, 8)}`}, ${isPrivate}, ${isDm}, ${isDm ? run : null}, ${creator}) RETURNING id`)[0].id as string;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_SSL = "false";
    vi.spyOn(console, "log").mockImplementation(() => {});
    sql = postgres(url!, { max: 2, ssl: false, onnotice: () => {} });
    const owner = await login("ac-owner");
    [{ account_id: account }] = await sql`SELECT account_id FROM profiles WHERE user_id = ${owner}`;
    creator = await login("ac-creator");
    colleague = await login("ac-colleague");
    platform = await login("ac-platform");
    admin = await login("ac-admin");
    member = await login("ac-member");
    stranger = await login("ac-stranger");
    await sql`UPDATE profiles SET account_id = ${account}, account_role = 'agent' WHERE user_id IN (${creator}, ${colleague}, ${platform}, ${member})`;
    await sql`UPDATE profiles SET account_id = ${account}, account_role = 'admin', full_name = 'Ada Admin' WHERE user_id = ${admin}`;
    await sql`UPDATE profiles SET full_name = 'Cara Creator' WHERE user_id = ${creator}`;
    await sql`INSERT INTO role_capabilities (account_id, role, capability, granted) VALUES (${account}, 'agent', 'menu.sembang', true)
              ON CONFLICT (account_id, role, capability) DO UPDATE SET granted = true`;
    // The stranger keeps their own workspace and is a platform admin too.
    await sql`INSERT INTO platform_admins (user_id) VALUES (${platform}), (${stranger})`;
    hidden = await channel("hidden", true);
    second = await channel("second", true);
    dm = await channel("dm", true, true);
    open = await channel("open", false);
  }, 60_000);
  afterAll(async () => {
    await sql`DELETE FROM platform_admins WHERE user_id IN (${platform}, ${stranger})`;
    const { getPool } = await import("@/lib/postgres/client");
    await Promise.all([sql.end(), getPool().end()]);
  });

  const db = async (user: string) => (await import("@/lib/postgres/db")).createPgDb(user);
  type Listed = { id: string; member_count: string; members: { name: string; email: string | null }[] };
  const listed = async (user: string) => {
    const { data, error } = await (await db(user)).rpc("list_sembang_private_channels_for_admin", { p_account_id: account });
    expect(error).toBeNull();
    return (data ?? []) as Listed[];
  };
  const ids = async (user: string) => (await listed(user)).map((r) => r.id);
  const join = async (user: string, channelId: string) => {
    const { error } = await (await db(user)).rpc("join_sembang_channel_as_admin", { p_channel_id: channelId });
    return error?.code ?? null;
  };
  const isMember = async (user: string, channelId: string) =>
    (await sql`SELECT 1 FROM sembang_channel_members WHERE channel_id = ${channelId} AND user_id = ${user}`).length === 1;
  const notices = async (channelId: string) =>
    (await sql`SELECT body, author_id, bot_name FROM sembang_messages WHERE channel_id = ${channelId} AND bot_name = 'Halo' ORDER BY created_at`) as unknown as
      { body: string; author_id: string | null; bot_name: string }[];

  it("lists private channels for workspace and platform admins only, without direct messages or public channels", async () => {
    for (const who of [platform, admin]) {
      const found = await ids(who);
      expect(found).toContain(hidden);
      expect(found).not.toContain(dm);
      expect(found).not.toContain(open);
    }
    expect(await ids(member)).toEqual([]);
    expect(await ids(stranger)).toEqual([]);
  });

  it("names the members, so an admin can tell two logins apart before joining", async () => {
    const row = (await listed(admin)).find((r) => r.id === hidden)!;
    expect(row.members).toEqual([{ name: "Cara Creator", email: `ac-creator-${run}@example.invalid` }]);
  });

  it("refuses anyone else, direct messages, and another workspace's platform admin", async () => {
    expect(await join(member, hidden)).toBe("42501");
    expect(await join(stranger, hidden)).toBe("42501");
    expect(await join(admin, dm)).toBe("42501");
    expect(await isMember(admin, dm)).toBe(false);
  });

  it("does not announce the creator, or people a member adds", async () => {
    await sql`INSERT INTO sembang_channel_members (channel_id, account_id, user_id, role) VALUES (${second}, ${account}, ${member}, 'member') ON CONFLICT DO NOTHING`;
    const { error } = await (await db(creator)).from("sembang_channel_members")
      .insert({ channel_id: hidden, account_id: account, user_id: colleague, role: "member" });
    expect(error).toBeNull();
    expect(await notices(hidden)).toEqual([]);
  });

  it("lets a workspace admin join once, and tells the channel", async () => {
    expect(await join(admin, hidden)).toBeNull();
    expect(await join(admin, hidden)).toBeNull();
    expect(await isMember(admin, hidden)).toBe(true);
    expect(await ids(admin)).not.toContain(hidden);
    const posted = await notices(hidden);
    expect(posted).toHaveLength(1);
    expect(posted[0].author_id).toBeNull();
    expect(posted[0].body).toBe("Ada Admin joined this private channel as an admin.");
  });

  it("tells the channel just the same when an admin adds themselves through the members list", async () => {
    const { error } = await (await db(admin)).from("sembang_channel_members")
      .insert({ channel_id: second, account_id: account, user_id: admin, role: "member" });
    expect(error).toBeNull();
    expect(await notices(second)).toHaveLength(1);
  });

  it("says nothing when someone joins a public channel", async () => {
    await sql`INSERT INTO sembang_channel_members (channel_id, account_id, user_id, role) VALUES (${open}, ${account}, ${colleague}, 'member') ON CONFLICT DO NOTHING`;
    const { error } = await (await db(member)).from("sembang_channel_members")
      .insert({ channel_id: open, account_id: account, user_id: member, role: "member" });
    expect(error).toBeNull();
    expect(await notices(open)).toEqual([]);
  });
});
