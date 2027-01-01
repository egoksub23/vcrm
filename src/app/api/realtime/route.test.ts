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
}));

vi.mock("@/auth", () => ({ auth: async () => h.session }));
vi.mock("@/lib/postgres/db", () => ({
  createAdminPgDb: () => ({
    sql: async (text: TemplateStringsArray, userId: string) =>
      text.join("").includes("public.conversations")
        ? userId === "wa" ? [{}] : []
        : h.profiles[userId] ? [{ account_id: h.profiles[userId], sees_all_channels: h.seesAll }] : [],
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
});
