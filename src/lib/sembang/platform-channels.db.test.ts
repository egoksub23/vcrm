// A platform admin finds and joins private channels in their own workspace. Runs only when PG_TEST_URL names a
// scratch database holding the full schema (see member-roles.db.test.ts).
import { randomUUID } from "crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.PG_TEST_URL;

describe.skipIf(!url)("Sembang private channels for platform admins: real database", () => {
  const run = randomUUID();
  let sql: ReturnType<typeof postgres>;
  let platform: string;
  let creator: string;
  let admin: string;
  let stranger: string;
  let account: string;
  let hidden: string;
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
    const owner = await login("pc-owner");
    [{ account_id: account }] = await sql`SELECT account_id FROM profiles WHERE user_id = ${owner}`;
    creator = await login("pc-creator");
    platform = await login("pc-platform");
    admin = await login("pc-admin");
    stranger = await login("pc-stranger");
    await sql`UPDATE profiles SET account_id = ${account}, account_role = 'agent' WHERE user_id IN (${creator}, ${platform})`;
    await sql`UPDATE profiles SET account_id = ${account}, account_role = 'admin' WHERE user_id = ${admin}`;
    await sql`INSERT INTO role_capabilities (account_id, role, capability, granted) VALUES (${account}, 'agent', 'menu.sembang', true)
              ON CONFLICT (account_id, role, capability) DO UPDATE SET granted = true`;
    // The stranger keeps their own workspace and is a platform admin too.
    await sql`INSERT INTO platform_admins (user_id) VALUES (${platform}), (${stranger})`;
    hidden = await channel("hidden", true);
    dm = await channel("dm", true, true);
    open = await channel("open", false);
  });
  afterAll(async () => {
    await sql`DELETE FROM platform_admins WHERE user_id IN (${platform}, ${stranger})`;
    const { getPool } = await import("@/lib/postgres/client");
    await Promise.all([sql.end(), getPool().end()]);
  });

  const db = async (user: string) => (await import("@/lib/postgres/db")).createPgDb(user);
  const listed = async (user: string) => {
    const { data, error } = await (await db(user)).rpc("list_sembang_private_channels_for_platform_admin", { p_account_id: account });
    expect(error).toBeNull();
    return ((data ?? []) as { id: string }[]).map((r) => r.id);
  };
  const join = async (user: string, channelId: string) => {
    const { error } = await (await db(user)).rpc("join_sembang_channel_as_platform_admin", { p_channel_id: channelId });
    return error?.code ?? null;
  };
  const isMember = async (user: string, channelId: string) =>
    (await sql`SELECT 1 FROM sembang_channel_members WHERE channel_id = ${channelId} AND user_id = ${user}`).length === 1;

  it("lists private channels for a platform admin only, without direct messages or public channels", async () => {
    const ids = await listed(platform);
    expect(ids).toContain(hidden);
    expect(ids).not.toContain(dm);
    expect(ids).not.toContain(open);
    expect(await listed(admin)).toEqual([]);
    expect(await listed(stranger)).toEqual([]);
  });

  it("refuses anyone else, direct messages, and another workspace's platform admin", async () => {
    expect(await join(admin, hidden)).toBe("42501");
    expect(await join(stranger, hidden)).toBe("42501");
    expect(await join(platform, dm)).toBe("42501");
    expect(await isMember(platform, dm)).toBe(false);
  });

  it("lets a platform admin join, after which the channel is theirs like any member's", async () => {
    expect(await join(platform, hidden)).toBeNull();
    expect(await join(platform, hidden)).toBeNull();
    expect(await isMember(platform, hidden)).toBe(true);
    expect(await listed(platform)).not.toContain(hidden);
    const { data } = await (await db(platform)).from("sembang_channels").select("id").eq("id", hidden);
    expect(data).toHaveLength(1);
  });
});
