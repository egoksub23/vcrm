import { beforeEach, describe, expect, it, vi } from "vitest";

// The Gmail push webhook must never turn mail Halo sent itself (Doc Sign) into a conversation of the shared inbox. These tests run the real route
// with Gmail and the database faked: a message that carries Doc Sign's header, or the label SENT, or comes from the mailbox itself, stops before any
// contact or conversation is made; an ordinary customer's message goes on to make them.

const h = vi.hoisted(() => ({
  message: null as Record<string, unknown> | null,
  config: { id: "g1", account_id: "A", connected_by_user_id: "U", email_address: "support@vircle.com", pubsub_verify_token: "secret", history_id: "100", enabled: true } as Record<string, unknown>,
  pending: [] as Promise<unknown>[],
  findContact: vi.fn(async () => null),
  fetched: 0,
  listed: 0,
}));

vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof import("next/server")>("next/server");
  return { ...actual, after: (fn: () => Promise<unknown>) => void h.pending.push(fn()) };
});
vi.mock("@/lib/postgres/db", () => {
  const chain = (result: unknown): unknown =>
    new Proxy(() => undefined, {
      get: (_t, prop) => (prop === "then" ? (resolve: (v: unknown) => void) => resolve(result) : () => chain(result)),
    });
  return { createAdminPgDb: () => ({ from: (table: string) => ({ select: () => chain({ data: table === "email_suppression_rules" ? [] : h.config, error: null }), update: () => chain({ error: null }) }), storage: {}, rpc: async () => ({ error: null }) }) };
});
vi.mock("@/lib/gmail/token", () => ({ getValidAccessToken: async () => "tok" }));
vi.mock("@/lib/gmail/gmail-api", () => ({
  getMessage: async () => (h.fetched++, h.message),
  listHistory: async () => (h.listed++, { newMessageIds: ["m1"], latestHistoryId: "101", historyExpired: false }),
  getCurrentHistoryId: async () => "100",
  downloadAttachmentBytes: async () => null,
}));
vi.mock("@/lib/meta/contact-identity", () => ({ findOrCreateContactByExternalId: (...a: unknown[]) => (h.findContact as unknown as (...x: unknown[]) => unknown)(...a) }));
vi.mock("@/lib/whatsapp/mirror-inbound-media", () => ({ mirrorInboundMedia: async () => null }));
vi.mock("@/lib/conversations/find-or-create", () => ({ findOrCreateConversation: async () => null }));
vi.mock("@/lib/conversations/reopen", () => ({ reopenClosedConversation: async () => undefined }));
vi.mock("@/lib/automations/engine", () => ({ runAutomationsForTrigger: async () => undefined }));
vi.mock("@/lib/flows/engine", () => ({ dispatchInboundToFlows: async () => ({ consumed: false }) }));
vi.mock("@/lib/ai/auto-reply", () => ({ dispatchInboundToAiReply: async () => undefined }));
vi.mock("@/lib/webhooks/deliver", () => ({ dispatchWebhookEvent: async () => undefined }));

import { POST } from "./route";

const customer = { id: "m1", threadId: "t1", subject: "Hello", fromAddress: "customer@example.com", fromName: "Customer", bodyText: "hi", bodyHtml: null, attachments: [], internalDate: "1", labelIds: ["INBOX"], haloSign: false };

async function push() {
  h.pending.length = 0;
  const body = { message: { data: Buffer.from(JSON.stringify({ emailAddress: "support@vircle.com", historyId: "101" })).toString("base64") } };
  const res = await POST(new Request("https://halo.test/api/gmail/webhook?token=secret", { method: "POST", body: JSON.stringify(body) }));
  expect(res.status).toBe(200);
  await Promise.all(h.pending);
}

beforeEach(() => {
  h.fetched = 0;
  h.listed = 0;
  h.config.enabled = true;
  delete h.config.inbox_enabled;
  h.findContact.mockClear();
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

describe("Gmail webhook: what becomes a conversation", () => {
  it("takes a customer's message as far as making the contact", async () => {
    h.message = { ...customer };
    await push();
    expect(h.findContact).toHaveBeenCalledTimes(1);
  });

  it("stops a Secure Sign message addressed to the mailbox itself (it is in INBOX and SENT)", async () => {
    h.message = { ...customer, fromAddress: "support@vircle.com", labelIds: ["INBOX", "SENT", "UNREAD"], haloSign: true };
    await push();
    expect(h.findContact).not.toHaveBeenCalled();
  });

  it("stops a message that carries Secure Sign's header, whoever it says it is from", async () => {
    h.message = { ...customer, haloSign: true };
    await push();
    expect(h.findContact).not.toHaveBeenCalled();
  });

  it("stops anything the mailbox sent, by the label SENT alone", async () => {
    h.message = { ...customer, fromAddress: "alias@vircle.com", labelIds: ["INBOX", "SENT"] };
    await push();
    expect(h.findContact).not.toHaveBeenCalled();
  });

  it("stops a message from the mailbox's own address", async () => {
    h.message = { ...customer, fromAddress: "Support@Vircle.com" };
    await push();
    expect(h.findContact).not.toHaveBeenCalled();
  });
});

// The two switches of a mailbox: `enabled` is the master pause (nothing in, nothing out); `inbox_enabled` is "use this mailbox for the customer care
// inbox". Either one off, and a push is acknowledged and dropped before anything is listed, fetched or stored; the history baseline is not touched.
describe("Gmail webhook: the mailbox switches", () => {
  it("drops a customer's message, without listing or fetching, when the mailbox is not used for the customer care inbox", async () => {
    h.message = { ...customer };
    h.config.inbox_enabled = false;
    await push();
    expect(h.findContact).not.toHaveBeenCalled();
    expect(h.listed).toBe(0);
    expect(h.fetched).toBe(0);
  });

  it("drops it too when the whole mailbox is paused, whatever the inbox switch says", async () => {
    h.message = { ...customer };
    h.config.enabled = false;
    h.config.inbox_enabled = true;
    await push();
    expect(h.findContact).not.toHaveBeenCalled();
    expect(h.listed).toBe(0);
  });

  it("takes it again once the inbox is back on, and treats a row without the column as on", async () => {
    h.message = { ...customer };
    h.config.inbox_enabled = true;
    await push();
    expect(h.findContact).toHaveBeenCalledTimes(1);
    delete h.config.inbox_enabled;
    await push();
    expect(h.findContact).toHaveBeenCalledTimes(2);
  });
});
