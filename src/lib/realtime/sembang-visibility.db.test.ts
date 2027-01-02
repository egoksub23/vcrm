// The live feed's Sembang filter against the real row rules. Runs only when PG_TEST_URL names a scratch database holding
// the full schema (supabase/ci/replay-migrations.sh):
//   PG_TEST_URL=postgres://wacrm@127.0.0.1:5432/scratch npx vitest run src/lib/realtime/sembang-visibility.db
import { randomUUID } from "crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.PG_TEST_URL;

describe.skipIf(!url)("who receives a Sembang change: real database", () => {
  const run = randomUUID();
  let sql: ReturnType<typeof postgres>;
  let owner: string;
  let member: string;
  let outsider: string;
  let account: string;
  let secret: string;
  let open: string;
  let secretMessage: string;

  // Sign-up is opened inside this transaction only and put back before it commits: other test files
  // share the database and switch it on and off while this one runs.
  const login = (name: string) =>
    sql.begin(async (tx) => {
      const [before] = await tx`SELECT value FROM platform_settings WHERE key = 'open_signup' FOR UPDATE`;
      await tx`UPDATE platform_settings SET value = 'true'::jsonb WHERE key = 'open_signup'`;
      const [user] = await tx`INSERT INTO auth.users (email, email_confirmed_at) VALUES (${`${name}-${run}@example.invalid`}, now()) RETURNING id`;
      await tx`UPDATE platform_settings SET value = ${tx.json(before.value)} WHERE key = 'open_signup'`;
      return user.id as string;
    });
  const channel = async (name: string, isPrivate: boolean) =>
    (await sql`INSERT INTO sembang_channels (account_id, name, is_private, created_by)
               VALUES (${account}, ${`${name}-${run.slice(0, 8)}`}, ${isPrivate}, ${owner}) RETURNING id`)[0].id as string;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_SSL = "false";
    vi.spyOn(console, "log").mockImplementation(() => {});
    sql = postgres(url!, { max: 2, ssl: false, onnotice: () => {} });
    owner = await login("owner");
    [{ account_id: account }] = await sql`SELECT account_id FROM profiles WHERE user_id = ${owner}`;
    member = await login("member");
    outsider = await login("outsider");
    await sql`UPDATE profiles SET account_id = ${account}, account_role = 'agent' WHERE user_id IN (${member}, ${outsider})`;
    // Agents have no Sembang until the workspace grants it.
    await sql`INSERT INTO role_capabilities (account_id, role, capability, granted) VALUES (${account}, 'agent', 'menu.sembang', true)
              ON CONFLICT (account_id, role, capability) DO UPDATE SET granted = true`;
    secret = await channel("secret", true);
    open = await channel("open", false);
    await sql`INSERT INTO sembang_channel_members (channel_id, account_id, user_id) VALUES (${secret}, ${account}, ${member})`;
    [{ id: secretMessage }] = await sql`INSERT INTO sembang_messages (channel_id, account_id, author_id, body)
                                        VALUES (${secret}, ${account}, ${owner}, 'salary list') RETURNING id`;
  });
  afterAll(async () => {
    const { getPool } = await import("@/lib/postgres/client");
    await Promise.all([sql.end(), getPool().end()]);
  });

  async function reaches(userId: string, table: string, row: Record<string, unknown>) {
    const { sembangChangeMayReach, sembangReader } = await import("./sembang-visibility");
    return sembangChangeMayReach({ table, new: row }, userId, sembangReader(userId));
  }

  it("sends a workspace admin who has not joined a private channel none of what is said in it", async () => {
    const admin = await login("admin");
    await sql`UPDATE profiles SET account_id = ${account}, account_role = 'admin' WHERE user_id = ${admin}`;
    for (const [table, row] of [
      ["sembang_messages", { channel_id: secret }],
      ["sembang_messages", { id: secretMessage }],
      ["sembang_reactions", { message_id: secretMessage }],
      ["sembang_link_previews", { message_id: secretMessage }],
      ["sembang_pins", { channel_id: secret }],
      ["sembang_tasks", { channel_id: secret }],
    ] as [string, Record<string, unknown>][]) {
      expect([table, await reaches(admin, table, row)]).toEqual([table, false]);
    }
    // The channel and who is in it are what the admin view already shows them.
    expect(await reaches(admin, "sembang_channels", { id: secret })).toBe(true);
    expect(await reaches(admin, "sembang_channel_members", { channel_id: secret, user_id: member })).toBe(true);
  }, 60_000);

  it("keeps a private channel's changes to its members (the workspace's owner made this one)", async () => {
    const changes: [string, Record<string, unknown>][] = [
      ["sembang_messages", { channel_id: secret }],
      ["sembang_messages", { id: secretMessage }],
      ["sembang_channels", { id: secret }],
      ["sembang_reactions", { message_id: secretMessage }],
      ["sembang_link_previews", { message_id: secretMessage }],
      ["sembang_pins", { channel_id: secret }],
      ["sembang_tasks", { channel_id: secret }],
      ["sembang_channel_members", { channel_id: secret, user_id: member }],
    ];
    for (const [table, row] of changes) {
      expect([table, await reaches(outsider, table, row)]).toEqual([table, false]);
      expect([table, await reaches(member, table, row)]).toEqual([table, true]);
      expect([table, await reaches(owner, table, row)]).toEqual([table, true]);
    }
  });

  it("sends a public channel's changes to anyone in the workspace", async () => {
    expect(await reaches(outsider, "sembang_messages", { channel_id: open })).toBe(true);
  });

  it("sends nothing to someone from another workspace", async () => {
    const stranger = await login("stranger");
    expect(await reaches(stranger, "sembang_messages", { channel_id: open })).toBe(false);
  });
});
