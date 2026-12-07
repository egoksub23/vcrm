"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { MessageSquare } from "lucide-react";
import { cn } from "@/lib/utils";
import { useRealtime } from "@/hooks/use-realtime";
import { CHAT_CHANNELS } from "@/lib/inbox/channel-scope";
import type { Conversation } from "@/types";

function getInitials(name: string | undefined) {
  if (!name) return "?";
  return name.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
}

function timeAgo(isoString: string | undefined | null): string {
  if (!isoString) return "";
  const diff = Date.now() - new Date(isoString).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

export default function MobileInboxPage() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(true);
  const router = useRouter();

  const fetchConversations = useCallback(() => {
    return fetch("/api/conversations")
      .then((r) => r.json())
      .then((data: Conversation[]) => {
        const all: Conversation[] = Array.isArray(data) ? data : [];
        // Mobile inbox shows chat channels only — email (gmail/email) is hidden
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        setConversations(all.filter((c) => CHAT_CHANNELS.includes(c.last_channel_type as any)));
      })
      .catch(console.error);
  }, []);

  useEffect(() => {
    fetchConversations().finally(() => setLoading(false));
  }, [fetchConversations]);

  // Refresh list when new messages arrive so unread + order stay current
  useRealtime({
    channelName: "inbox-list",
    onConversationEvent: () => { void fetchConversations(); },
    onMessageEvent: () => { void fetchConversations(); },
  });

  return (
    <div className="flex flex-col h-full">
      <header className="flex items-center h-14 px-4 border-b border-border flex-shrink-0">
        <h1 className="text-base font-semibold">Inbox</h1>
      </header>

      <div className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex items-center justify-center h-32">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : conversations.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-40 gap-3 text-muted-foreground">
            <MessageSquare className="h-9 w-9 opacity-30" />
            <p className="text-sm">No conversations yet</p>
          </div>
        ) : (
          <ul>
            {conversations.map((conv) => {
              const name = conv.contact?.name ?? conv.contact?.phone ?? "Unknown";
              const unread = (conv.unread_count ?? 0) > 0;
              return (
                <li key={conv.id}>
                  <button
                    onClick={() => router.push(`/m/inbox/${conv.id}`)}
                    className="w-full flex items-center gap-3 px-4 py-3 border-b border-border hover:bg-muted/50 active:bg-muted transition-colors text-left"
                  >
                    <div className="h-10 w-10 rounded-full bg-primary/15 flex items-center justify-center flex-shrink-0">
                      <span className="text-sm font-semibold text-primary">{getInitials(name)}</span>
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1">
                        <span className={cn("text-sm truncate", unread ? "font-semibold" : "font-medium")}>
                          {name}
                        </span>
                        <span className="text-[11px] text-muted-foreground flex-shrink-0">
                          {timeAgo(conv.last_message_at)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-1 mt-0.5">
                        <span className={cn("text-xs truncate", unread ? "text-foreground" : "text-muted-foreground")}>
                          {conv.last_message_text ?? "No messages"}
                        </span>
                        {unread && (
                          <span className="h-2 w-2 rounded-full bg-primary flex-shrink-0" />
                        )}
                      </div>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
