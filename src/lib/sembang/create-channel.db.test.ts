// A staff member with Sembang, and no admin or "manage" rights, can start a private channel and a direct message.
// Runs the real routes against the real row rules. Runs only when PG_TEST_URL names a scratch database holding the
// full schema (see member-roles.db.test.ts).
import { randomUUID } from "crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.PG_TEST_URL;

const h = vi.hoisted(() => ({ userId: "", accountId: "" }));
vi.mock("@/lib/auth/account", () => ({
  requireCapability: async () => {
    const { createPgDb } = await import("@/lib/postgres/db");
    return { supabase: createPgDb(h.userId), userId: h.userId, accountId: h.accountId };
  },
  toErrorResponse: (error: unknown) => {
    throw error;
  },
}));

describe.skipIf(!url)("starting private Sembang chats as staff: real database", { timeout: 60_000 }, () => {
  const run = randomUUID();
  let sql: ReturnType<typeof postgres>;
  let account: string;
  let staff: string;
  let colleague: string;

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
    vi.spyOn(console, "error").mockImplementation(() => {});
    sql = postgres(url!, { max: 2, ssl: false, onnotice: () => {} });
    const owner = await login("cc-owner");
    [{ account_id: account }] = await sql`SELECT account_id FROM profiles WHERE user_id = ${owner}`;
    staff = await login("cc-staff");
    colleague = await login("cc-colleague");
    await sql`UPDATE profiles SET account_id = ${account}, account_role = 'agent' WHERE user_id IN (${staff}, ${colleague})`;
    await sql`INSERT INTO role_capabilities (account_id, role, capability, granted) VALUES (${account}, 'agent', 'menu.sembang', true)
              ON CONFLICT (account_id, role, capability) DO UPDATE SET granted = true`;
    h.accountId = account;
    h.userId = staff;
  }, 60_000);
  afterAll(async () => {
    const { getPool } = await import("@/lib/postgres/client");
    await Promise.all([sql.end(), getPool().end()]);
  });

  const post = async (route: "channels" | "dms", body: unknown) => {
    const { POST } = route === "channels" ? await import("@/app/api/sembang/channels/route") : await import("@/app/api/sembang/dms/route");
    const res = await POST(new Request("http://localhost/x", { method: "POST", body: JSON.stringify(body) }));
    return { status: res.status, body: (await res.json()) as { channel?: { id: string } } };
  };
  const members = async (channelId: string) =>
    (await sql`SELECT user_id FROM sembang_channel_members WHERE channel_id = ${channelId}`).map((r) => r.user_id as string).sort();

  it("creates a private channel with the people invited", async () => {
    const res = await post("channels", { name: `ours-${run.slice(0, 8)}`, isPrivate: true, inviteUserIds: [colleague] });
    expect(res.status).toBe(201);
    expect(await members(res.body.channel!.id)).toEqual([staff, colleague].sort());
  });

  it("starts a direct message with both people in it", async () => {
    const res = await post("dms", { participantUserIds: [colleague] });
    expect(res.status).toBeLessThan(300);
    expect(await members(res.body.channel!.id)).toEqual([staff, colleague].sort());
  });

  it("does not hand a channel with history back to the person who made it after they leave", async () => {
    const res = await post("channels", { name: `left-${run.slice(0, 8)}`, isPrivate: true });
    const id = res.body.channel!.id;
    await sql`INSERT INTO sembang_messages (channel_id, account_id, author_id, body) VALUES (${id}, ${account}, ${staff}, 'history')`;
    await sql`DELETE FROM sembang_channel_members WHERE channel_id = ${id}`;
    const { createPgDb } = await import("@/lib/postgres/db");
    const seen = await createPgDb(staff).from("sembang_channels").select("id").eq("id", id);
    expect(seen.data).toEqual([]);
  });
});
