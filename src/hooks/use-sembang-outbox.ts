"use client";

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useAuth } from "@/hooks/use-auth";
import {
  OUTBOX_CHANGED,
  OUTBOX_SENT,
  parseOutbox,
  readOutboxRaw,
  type OutboxItem,
  type OutboxOwner,
} from "@/lib/sembang/outbox";

export function useOutboxOwner(): OutboxOwner | null {
  const { user, accountId } = useAuth();
  const userId = user?.id;
  return useMemo(() => (userId && accountId ? { userId, accountId } : null), [userId, accountId]);
}

function subscribe(callback: () => void) {
  window.addEventListener(OUTBOX_CHANGED, callback);
  window.addEventListener("storage", callback); // another tab
  return () => {
    window.removeEventListener(OUTBOX_CHANGED, callback);
    window.removeEventListener("storage", callback);
  };
}

/** The signed-in person's waiting messages for a channel, or for one thread in it. */
export function useQueuedMessages(channelId: string, parentMessageId?: string): OutboxItem[] {
  const owner = useOutboxOwner();
  const raw = useSyncExternalStore(subscribe, readOutboxRaw, () => null);
  return useMemo(
    () =>
      parseOutbox(raw).filter(
        (i) =>
          i.userId === owner?.userId &&
          i.accountId === owner?.accountId &&
          i.channelId === channelId &&
          i.payload.parentMessageId === parentMessageId,
      ),
    [raw, owner, channelId, parentMessageId],
  );
}

export function useOnQueuedSent(callback: (sent: OutboxItem[]) => void) {
  const ref = useRef(callback);
  useEffect(() => {
    ref.current = callback;
  });
  useEffect(() => {
    const listener = (e: Event) => ref.current((e as CustomEvent<OutboxItem[]>).detail);
    window.addEventListener(OUTBOX_SENT, listener);
    return () => window.removeEventListener(OUTBOX_SENT, listener);
  }, []);
}
