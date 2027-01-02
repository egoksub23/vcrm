"use client";

// Unread Sembang messages across the person's channels and direct messages, for the main menu.
// Muted ones are left out. Counted by the same list the Sembang page shows, so the two agree.

import { useCallback, useEffect, useRef, useState } from "react";

import { useAccountSse, type SsePayload } from "@/hooks/use-account-sse";
import { useAuth } from "@/hooks/use-auth";
import type { SembangChannelSummary } from "@/types";

export function useSembangUnread(enabled: boolean): number {
  const userId = useAuth().user?.id;
  const [count, setCount] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/sembang/channels", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { channels?: SembangChannelSummary[] };
      setCount((data.channels ?? []).reduce((sum, c) => sum + (c.muted ? 0 : c.unreadCount), 0));
    } catch {
      // Keep the last number.
    }
  }, []);

  useEffect(() => {
    if (enabled) void load();
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [enabled, load]);

  // A burst of messages costs one reload. Reading a channel moves the person's own membership row, so it lands here too.
  const soon = useCallback(() => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      void load();
    }, 800);
  }, [load]);

  // Other people reading a channel does not change this person's number.
  const mine = useCallback(
    (payload: SsePayload) => {
      const row = (payload.eventType === "DELETE" ? payload.old : payload.new) as { user_id?: string };
      if (row.user_id === userId) soon();
    },
    [soon, userId],
  );

  useAccountSse("sembang_messages", enabled ? soon : undefined, enabled);
  useAccountSse("sembang_channel_members", enabled ? mine : undefined, enabled);

  return enabled ? count : 0;
}
