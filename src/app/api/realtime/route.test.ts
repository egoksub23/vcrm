import { beforeEach, describe, expect, it, vi } from "vitest";

// Live updates are one stream per signed-in person. What a person receives is decided here, by the server, from their
// own profile: the stream listens to their workspace's channel and their own, and nothing the browser sends can change that.

const h = vi.hoisted(() => ({
  session: null as { user: { id: string } } | null,
  profiles: {} as Record<string, string>,
  seesAll: true,
  listened: [] as string[],
  handlers: new Map<string, (payload: string) => void>(),
  end: vi.fn(async () => {}),
  // "user-1 sembang_channels c-open": what the row rules let each person read.
  readable: new Set<string>(),
}));

vi.mock("@/auth", () => ({ auth: async () => h.session }));
vi.mock("@/lib/postgres/db", () => ({
  createAdminPgDb: () => ({
    sql: async (text: TemplateStringsArray, userId: string) =>
      text.join("").includes("public.conversations")
        ? userId === "wa" ? [{}] : []
        : h.profiles[userId] ? [{ account_id: h.profiles[userId], sees_all_channels: h.seesAll }] : [],
  }),
  createPgDb: (userId: string) => ({
    // Migration 272: seeing that a channel exists is not reading it.
    rpc: async (_fn: string, args: { p_channel_id: string }) => ({ data: h.readable.has(`${userId} content ${args.p_channel_id}`) }),
    from: (table: string) => ({
      select: () => ({
        eq: (_column: string, id: string) => ({
          maybeSingle: async () => ({ data: h.readable.has(`${userId} ${table} ${id}`) ? { id } : null }),
        }),
      }),
    }),
  }),
}));
vi.mock("postgres", () => ({
  default: () => ({
    listen: async (channel: string, handler: (payload: string) => void) => {
      h.listened.push(channel);
      h.handlers.set(channel, handler);
    },
    end: h.end,
  }),
}));

import { GET } from "./route";

async function open(url = "http://localhost/api/realtime") {
  const abort = new AbortController();
  const response = await GET(new Request(url, { signal: abort.signal }));
  return { response, close: () => abort.abort() };
}

beforeEach(() => {
  h.session = null;
  h.seesAll = true;
  h.profiles = { "user-1": "acct-1", "user-2": "acct-2" };
  h.listened = [];
  h.handlers.clear();
  h.readable.clear();
  h.end.mockClear();
  vi.stubEnv("DATABASE_URL", "postgres://localhost/test");
});

describe("GET /api/realtime", () => {
  it("refuses a signed-out caller and listens to nothing", async () => {
    const { response } = await open();
    expect(response.status).toBe(401);
    expect(h.listened).toEqual([]);
  });

  it("refuses a person with no profile and listens to nothing", async () => {
    h.session = { user: { id: "nobody" } };
    const { response } = await open();
    expect(response.status).toBe(404);
    expect(h.listened).toEqual([]);
  });

  it("listens only to the caller's own workspace and own channel, whatever the address asks for", async () => {
    h.session = { user: { id: "user-1" } };
    const { response, close } = await open("http://localhost/api/realtime?accountId=acct-2&userId=user-2");
    expect(response.headers.get("Content-Type")).toBe("text/event-stream");
    await vi.waitFor(() => expect(h.listened).toHaveLength(2));
    expect(h.listened).toEqual(["halo_acct_acct-1", "halo_user_user-1"]);
    close();
  });

  it("passes a change on, deletes included, and closes its database connection when the browser leaves", async () => {
    h.session = { user: { id: "user-1" } };
    const { response, close } = await open();
    await vi.waitFor(() => expect(h.listened).toHaveLength(2));
    const reader = response.body!.getReader();
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await read()).toContain("event: connected");
    const change = JSON.stringify({ table: "messages", eventType: "DELETE", new: null, old: { id: "m-1" } });
    h.handlers.get("halo_acct_acct-1")!(change);
    expect(await read()).toBe(`data: ${change}\n\n`);
    close();
    expect(h.end).toHaveBeenCalled();
  });

  it("sends someone limited to WhatsApp nothing about other channels", async () => {
    h.session = { user: { id: "user-1" } };
    h.seesAll = false;
    const { response, close } = await open();
    await vi.waitFor(() => expect(h.listened).toHaveLength(2));
    const reader = response.body!.getReader();
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await read()).toContain("event: connected");
    const account = h.handlers.get("halo_acct_acct-1")!;
    const own = h.handlers.get("halo_user_user-1")!;
    account(JSON.stringify({ table: "messages", new: { channel_type: "email", content_text: "private" } }));
    account(JSON.stringify({ table: "sembang_messages", new: { body: "private" } }));
    own(JSON.stringify({ table: "notifications", new: { conversation_id: "mail", body: "private" } }));
    own(JSON.stringify({ table: "notifications", new: { conversation_id: "wa", body: "first" } }));
    // the first thing to arrive is the first thing allowed
    expect(await read()).toContain("first");
    close();
  });

  it.each([true, false])("sends Sembang changes only to people who can read them (sees all channels: %s)", async (seesAll) => {
    h.session = { user: { id: "user-1" } };
    h.seesAll = seesAll;
    h.readable.add("user-1 sembang_channels c-mine");
    h.readable.add("user-1 sembang_messages m-mine");
    h.readable.add("user-1 content c-mine");
    // An admin who has not joined: the channel is visible to them, what is said in it is not.
    h.readable.add("user-1 sembang_channels c-unjoined");
    const { response, close } = await open();
    await vi.waitFor(() => expect(h.listened).toHaveLength(2));
    const reader = response.body!.getReader();
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await read()).toContain("event: connected");
    const account = h.handlers.get("halo_acct_acct-1")!;
    const change = (table: string, row: Record<string, unknown>, eventType = "INSERT") =>
      JSON.stringify({ table, eventType, new: eventType === "DELETE" ? null : row, old: eventType === "DELETE" ? row : null });

    const hidden = [
      change("sembang_messages", { id: "m-1", channel_id: "c-other", body: "secret" }),
      change("sembang_messages", { id: "m-other" }), // too long to publish: ids only
      change("sembang_channels", { id: "c-other", name: "secret" }),
      change("sembang_channel_members", { channel_id: "c-other", user_id: "user-9" }),
      change("sembang_pins", { channel_id: "c-other", message_id: "m-other" }),
      change("sembang_tasks", { id: "t-1", channel_id: "c-other", title: "secret" }),
      change("sembang_reactions", { message_id: "m-other", emoji: "x" }),
      change("sembang_link_previews", { message_id: "m-other", title: "secret" }),
      // Other people's browser keys, even their own channel's: no screen listens for these.
      change("sembang_push_subscriptions", { id: "p-1", user_id: "user-9", endpoint: "secret" }),
      change("sembang_messages", { id: "m-3", channel_id: "c-unjoined", body: "secret" }),
      change("sembang_pins", { channel_id: "c-unjoined", message_id: "m-other" }),
      change("sembang_tasks", { id: "t-2", channel_id: "c-unjoined", title: "secret" }),
    ];
    const shown = [
      change("sembang_messages", { id: "m-2", channel_id: "c-mine", body: "hello" }),
      change("sembang_messages", { id: "m-mine" }),
      change("sembang_reactions", { message_id: "m-mine", emoji: "x" }, "DELETE"),
      change("sembang_pins", { channel_id: "c-mine", message_id: "m-mine" }),
      change("sembang_channels", { id: "c-mine" }, "UPDATE"),
      // Removed from a channel they can no longer read: their own row still arrives.
      change("sembang_channel_members", { channel_id: "c-gone", user_id: "user-1" }, "DELETE"),
    ];
    for (const payload of [...hidden, ...shown]) account(payload);
    for (const payload of shown) expect(await read()).toBe(`data: ${payload}\n\n`);
    close();
  });
});
