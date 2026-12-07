"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Hash } from "lucide-react";
import { cn } from "@/lib/utils";
import { PushBanner } from "@/components/mobile/push-banner";
import type { SembangChannelSummary } from "@/types";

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

export default function MobileSembangPage() {
  const [channels, setChannels] = useState<SembangChannelSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const router = useRouter();

  useEffect(() => {
    fetch("/api/sembang/channels")
      .then((r) => r.json())
      .then((data: { channels?: SembangChannelSummary[] } | SembangChannelSummary[]) => {
        const list = Array.isArray(data) ? data : ((data as { channels?: SembangChannelSummary[] }).channels ?? []);
        setChannels(list);
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="flex flex-col h-full">
      <header className="flex items-center h-14 px-4 border-b border-border flex-shrink-0">
        <h1 className="text-base font-semibold">Sembang</h1>
      </header>

      <div className="flex-1 overflow-y-auto">
        <PushBanner />

        {loading ? (
          <div className="flex items-center justify-center h-32">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : channels.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-40 gap-3 text-muted-foreground">
            <Hash className="h-9 w-9 opacity-30" />
            <p className="text-sm">No channels yet</p>
          </div>
        ) : (
          <ul>
            {channels.map((ch) => {
              const unread = (ch.unreadCount ?? 0) > 0;
              const label = ch.isDm
                ? (ch.dmParticipantNames?.[0] ?? "DM")
                : ch.name;
              return (
                <li key={ch.id}>
                  <button
                    onClick={() => router.push(`/m/sembang/${ch.id}`)}
                    className="w-full flex items-center gap-3 px-4 py-3 border-b border-border hover:bg-muted/50 active:bg-muted transition-colors text-left"
                  >
                    <div className="h-10 w-10 rounded-full bg-primary/15 flex items-center justify-center flex-shrink-0">
                      {ch.isDm ? (
                        <span className="text-sm font-semibold text-primary">
                          {(ch.dmParticipantNames?.[0] ?? "DM").slice(0, 2).toUpperCase()}
                        </span>
                      ) : (
                        <Hash className="h-5 w-5 text-primary" />
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1">
                        <span className={cn("text-sm truncate", unread ? "font-semibold" : "font-medium")}>
                          {label}
                        </span>
                        <span className="text-[11px] text-muted-foreground flex-shrink-0">
                          {timeAgo(ch.lastMessageAt)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-1 mt-0.5">
                        <span className={cn("text-xs truncate", unread ? "text-foreground" : "text-muted-foreground")}>
                          {ch.lastMessageBody ?? "No messages"}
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
