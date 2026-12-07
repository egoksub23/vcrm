"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { useRealtime } from "@/hooks/use-realtime";
import { useSembangSidebarRealtime } from "@/hooks/use-sembang-realtime";
import { CHAT_CHANNELS } from "@/lib/inbox/channel-scope";
import type { Conversation, SembangChannelSummary } from "@/types";

interface UnreadCounts {
  inbox: number;
  sembang: number;
}

const MobileUnreadContext = createContext<UnreadCounts>({ inbox: 0, sembang: 0 });

export function useMobileUnread() {
  return useContext(MobileUnreadContext);
}

export function MobileUnreadProvider({ children }: { children: React.ReactNode }) {
  const [counts, setCounts] = useState<UnreadCounts>({ inbox: 0, sembang: 0 });

  const refresh = useCallback(async () => {
    try {
      const [convData, chanData] = await Promise.all([
        fetch("/api/conversations").then((r) => r.json()),
        fetch("/api/sembang/channels").then((r) => r.json()),
      ]);
      const allConvs: Conversation[] = Array.isArray(convData) ? convData : [];
      // Chat channels only — email conversations are hidden on mobile
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const convs = allConvs.filter((c) => CHAT_CHANNELS.includes(c.last_channel_type as any));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const chans: SembangChannelSummary[] = Array.isArray(chanData) ? chanData : ((chanData as any).channels ?? []);

      const inbox = convs.filter((c) => (c.unread_count ?? 0) > 0).length;
      const sembang = chans.filter((c) => (c.unreadCount ?? 0) > 0).length;
      setCounts({ inbox, sembang });
    } catch {
      // non-fatal — badge just won't show
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  useRealtime({
    channelName: "mobile-unread",
    onMessageEvent: () => { void refresh(); },
    onConversationEvent: () => { void refresh(); },
  });

  useSembangSidebarRealtime({
    onMessageEvent: () => { void refresh(); },
    onMemberEvent: () => { void refresh(); },
  });

  return (
    <MobileUnreadContext.Provider value={counts}>
      {children}
    </MobileUnreadContext.Provider>
  );
}
