// Incoming webhooks against the real schema. Runs only when PG_TEST_URL names a scratch database holding the full
// schema (supabase/ci/replay-migrations.sh):
//   PG_TEST_URL=postgres://wacrm@127.0.0.1:5432/scratch npx vitest run "src/app/api/sembang/webhook"
import { randomUUID } from "crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.PG_TEST_URL;

vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: vi.fn(),
}));

describe.skipIf(!url)("Sembang incoming webhook: real database", () => {
  const run = randomUUID();
  const token = run.replace(/-/g, "");
  let sql: ReturnType<typeof postgres>;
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
    const owner = await login("hook");
    const [{ account_id }] = await sql`SELECT account_id FROM profiles WHERE user_id = ${owner}`;
    [{ id: channel }] = await sql`INSERT INTO sembang_channels (account_id, name, is_private, created_by)
                                  VALUES (${account_id}, ${`hook-${run.slice(0, 8)}`}, true, ${owner}) RETURNING id`;
    await sql`INSERT INTO sembang_webhooks (account_id, channel_id, name, token, created_by)
              VALUES (${account_id}, ${channel}, 'CI', ${token}, ${owner})`;
  });
  afterAll(async () => {
    const { getPool } = await import("@/lib/postgres/client");
    await Promise.all([sql.end(), getPool().end()]);
  });

  async function post(body: unknown) {
    const { POST } = await import("./route");
    const request = new Request("https://halo.invalid/hook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await POST(request, { params: Promise.resolve({ token }) })).status;
  }
  const latest = async () =>
    (await sql`SELECT body, bot_name, cards FROM sembang_messages WHERE channel_id = ${channel} ORDER BY created_at DESC LIMIT 1`)[0];

  it("posts a plain text message", async () => {
    expect(await post({ text: "build passed", username: "Builder" })).toBe(200);
    expect(await latest()).toMatchObject({ body: "build passed", bot_name: "Builder", cards: null });
  });

  it("posts a message with an attachment as a card", async () => {
    expect(await post({ text: "deploy", attachments: [{ title: "v1.2", text: "done" }] })).toBe(200);
    expect((await latest()).cards).toEqual([expect.objectContaining({ title: "v1.2", text: "done" })]);
  });
});
