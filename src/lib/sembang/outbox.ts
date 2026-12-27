// Messages written while offline. Kept in localStorage until the server confirms them
// (201), owned by the person and workspace that wrote them, so nothing is sent by anyone else.

const KEY = "sembang_outbox_v2";
// The first version stored no owner.
const LEGACY_KEY = "sembang_outbox";
export const OUTBOX_CHANGED = "sembang:outbox";
export const OUTBOX_SENT = "sembang:outbox-sent";
export const OUTBOX_FAILED = "sembang:outbox-failed";

export interface OutboxPayload {
  body: string;
  mentions: string[];
  attachments?: { filename: string }[];
  parentMessageId?: string;
  alsoInChannel?: boolean;
  quotedMessageId?: string;
}

export interface OutboxOwner {
  userId: string;
  accountId: string;
}

export interface OutboxItem extends OutboxOwner {
  id: string;
  channelId: string;
  payload: OutboxPayload;
  queuedAt: number;
  /** Set when the server refused it: it waits for the person to retry or discard. */
  error?: string;
  /** Set for items of unknown author: never sent without a click. */
  held?: boolean;
}

export function parseOutbox(raw: string | null): OutboxItem[] {
  try {
    const items = JSON.parse(raw ?? "[]");
    return Array.isArray(items) ? (items as OutboxItem[]).filter((i) => i?.id && i.payload) : [];
  } catch {
    return [];
  }
}

export function readOutboxRaw(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

const readAll = () => parseOutbox(readOutboxRaw());

function writeAll(items: OutboxItem[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(items));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(OUTBOX_CHANGED));
  return true;
}

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** False when the browser would not store it, so the caller keeps the text on screen. */
export function queueMessage(owner: OutboxOwner, channelId: string, payload: OutboxPayload): boolean {
  return writeAll([...readAll(), { ...owner, id: newId(), channelId, payload, queuedAt: Date.now() }]);
}

export function discardQueued(id: string): void {
  writeAll(readAll().filter((i) => i.id !== id));
}

export function retryQueued(id: string): void {
  writeAll(
    readAll().map((i) => {
      if (i.id !== id) return i;
      const next = { ...i };
      delete next.error;
      delete next.held;
      return next;
    }),
  );
}

export function adoptLegacy(owner: OutboxOwner): void {
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (!raw) return;
    const old = JSON.parse(raw) as { channelId: string; payload: OutboxPayload; queuedAt: number }[];
    const held = old.map((o) => ({ ...o, ...owner, id: newId(), held: true }));
    if (writeAll([...readAll(), ...held])) localStorage.removeItem(LEGACY_KEY);
  } catch {
    // unreadable: leave it where it is
  }
}

// Worth another try later without asking the person.
const isTemporary = (status: number) => status === 401 || status === 408 || status === 429 || status >= 500;

async function drain(owner: OutboxOwner): Promise<void> {
  const blocked = new Set<string>();
  const sent: OutboxItem[] = [];
  let refused = 0;
  const mine = (i: OutboxItem) => i.userId === owner.userId && i.accountId === owner.accountId;

  for (const item of readAll().filter(mine)) {
    // A channel with a temporary failure waits whole, so its messages stay in order.
    if (item.error || item.held || blocked.has(item.channelId)) continue;
    let res: Response;
    try {
      res = await fetch(`/api/sembang/channels/${item.channelId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(item.payload),
      });
    } catch {
      break;
    }
    if (res.status === 201) {
      discardQueued(item.id);
      sent.push(item);
    } else if (res.ok || isTemporary(res.status)) {
      // `ok` without 201 is a redirect to a page, not a saved message.
      blocked.add(item.channelId);
    } else {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      writeAll(readAll().map((i) => (i.id === item.id ? { ...i, error: data.error || `HTTP ${res.status}` } : i)));
      refused++;
    }
  }

  if (sent.length > 0) window.dispatchEvent(new CustomEvent(OUTBOX_SENT, { detail: sent }));
  if (refused > 0) window.dispatchEvent(new Event(OUTBOX_FAILED));
}

let flushing = false;

/** Sends what is waiting. Safe to call often: only one run at a time, across tabs where the browser allows. */
export async function flushOutbox(owner: OutboxOwner): Promise<void> {
  if (flushing || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
  flushing = true;
  try {
    if (typeof navigator !== "undefined" && navigator.locks) {
      await navigator.locks.request("sembang-outbox", { ifAvailable: true }, async (lock) => {
        if (lock) await drain(owner);
      });
    } else {
      await drain(owner);
    }
  } finally {
    flushing = false;
  }
}
