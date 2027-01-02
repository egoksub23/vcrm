// Moderators and channel visibility against the real row rules. Runs only when PG_TEST_URL names a scratch database
// holding the full schema (supabase/ci/replay-migrations.sh):
//   PG_TEST_URL=postgres://wacrm@127.0.0.1:5432/scratch npx vitest run src/lib/sembang/member-roles.db
import { randomUUID } from "crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.PG_TEST_URL;

describe.skipIf(!url)("Sembang moderators and visibility: real database", () => {
  const run = randomUUID();
  let sql: ReturnType<typeof postgres>;
  let owner: string;
  let creator: string;
  let member: string;
  let other: string;
  let account: string;
  let channel: string;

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

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.DATABASE_SSL = "false";
    vi.spyOn(console, "log").mockImplementation(() => {});
    sql = postgres(url!, { max: 2, ssl: false, onnotice: () => {} });
    owner = await login("owner");
    [{ account_id: account }] = await sql`SELECT account_id FROM profiles WHERE user_id = ${owner}`;
    creator = await login("creator");
    member = await login("member");
    other = await login("other");
    await sql`UPDATE profiles SET account_id = ${account}, account_role = 'agent' WHERE user_id IN (${creator}, ${member}, ${other})`;
    await sql`INSERT INTO role_capabilities (account_id, role, capability, granted) VALUES (${account}, 'agent', 'menu.sembang', true)
              ON CONFLICT (account_id, role, capability) DO UPDATE SET granted = true`;
    // The trigger makes the creator the first moderator.
    [{ id: channel }] = await sql`INSERT INTO sembang_channels (account_id, name, is_private, created_by)
                                  VALUES (${account}, ${`mods-${run.slice(0, 8)}`}, true, ${creator}) RETURNING id`;
    await sql`INSERT INTO sembang_channel_members (channel_id, account_id, user_id) VALUES (${channel}, ${account}, ${member})`;
  });
  afterAll(async () => {
    const { getPool } = await import("@/lib/postgres/client");
    await Promise.all([sql.end(), getPool().end()]);
  });

  async function setRole(caller: string, target: string, role: string, channelId = channel) {
    const { createPgDb } = await import("@/lib/postgres/db");
    const { error } = await createPgDb(caller).rpc("set_sembang_member_role", {
      p_channel_id: channelId,
      p_user_id: target,
      p_role: role,
    });
    return error?.code ?? null;
  }
  const roleOf = async (userId: string) =>
    (await sql`SELECT role FROM sembang_channel_members WHERE channel_id = ${channel} AND user_id = ${userId}`)[0]?.role as string;

  it("does not let a plain member promote anyone, themselves included", async () => {
    expect(await setRole(member, member, "moderator")).toBe("42501");
    const { createPgDb } = await import("@/lib/postgres/db");
    await createPgDb(member).from("sembang_channel_members").update({ role: "moderator" }).eq("channel_id", channel).eq("user_id", member);
    expect(await roleOf(member)).toBe("member");
  });

  it("refuses to take away the last moderator", async () => {
    expect(await setRole(creator, creator, "member")).toBe("23514");
    expect(await roleOf(creator)).toBe("moderator");
  });

  it("lets a moderator promote a member, who can then demote the first one", async () => {
    expect(await setRole(creator, member, "moderator")).toBeNull();
    expect(await roleOf(member)).toBe("moderator");
    expect(await setRole(member, creator, "member")).toBeNull();
    expect(await roleOf(creator)).toBe("member");
  });

  it("lets the workspace owner change roles without joining", async () => {
    expect(await setRole(owner, creator, "moderator")).toBeNull();
    expect(await roleOf(creator)).toBe("moderator");
  });

  it("only changes people who are in the channel, and only to a real role", async () => {
    expect(await setRole(creator, other, "moderator")).toBe("P0002");
    expect(await setRole(creator, member, "admin")).toBe("22023");
  });

  it("gives direct messages no moderators", async () => {
    const [{ id: dm }] = await sql`INSERT INTO sembang_channels (account_id, is_private, is_dm, dm_key, created_by)
                                   VALUES (${account}, true, true, ${run}, ${creator}) RETURNING id`;
    expect(await setRole(owner, creator, "moderator", dm)).toBe("22023");
  });

  it("refuses someone from another workspace", async () => {
    const stranger = await login("stranger");
    expect(await setRole(stranger, member, "member")).toBe("42501");
  });

  it("lets a moderator, but not a member, make a private channel public", async () => {
    const { createPgDb } = await import("@/lib/postgres/db");
    await setRole(creator, member, "member");
    const attempt = (who: string) =>
      createPgDb(who).from("sembang_channels").update({ is_private: false }).eq("id", channel).select("id").maybeSingle();
    expect((await attempt(member)).data).toBeNull();
    expect((await attempt(creator)).data).toEqual({ id: channel });
  });
});
