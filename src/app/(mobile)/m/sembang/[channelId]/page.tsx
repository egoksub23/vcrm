"use client";

import { useCallback, useEffect, useRef, useState, use } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Send } from "lucide-react";
import { cn } from "@/lib/utils";
import { useSembangChannelRealtime } from "@/hooks/use-sembang-realtime";
import type { SembangMessage } from "@/types";

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export default function MobileSembangThreadPage({
  params,
}: {
  params: Promise<{ channelId: string }>;
}) {
  const { channelId } = use(params);
  const router = useRouter();
  const searchParams = useSearchParams();

  const [channelName, setChannelName] = useState<string>("");
  const [messages, setMessages] = useState<SembangMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const fetchMessages = useCallback(async () => {
    try {
      const msgs: SembangMessage[] = await fetch(
        `/api/sembang/channels/${channelId}/messages`,
      ).then((r) => r.json());
      setMessages(Array.isArray(msgs) ? msgs : []);
    } catch (err) {
      console.error(err);
    }
  }, [channelId]);

  useEffect(() => {
    // Load channel name from channel list
    fetch("/api/sembang/channels")
      .then((r) => r.json())
      .then((data) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const channels = Array.isArray(data) ? data : ((data as any).channels ?? []);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ch = channels.find((c: any) => c.id === channelId);
        if (ch) setChannelName(ch.isDm ? (ch.dmParticipantNames?.[0] ?? "DM") : ch.name);
      })
      .catch(console.error);

    fetchMessages().finally(() => setLoading(false));
  }, [channelId, fetchMessages]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useSembangChannelRealtime({
    channelId,
    onMessageEvent: (event) => {
      if (event.eventType === "INSERT") {
        void fetchMessages();
      }
    },
  });

  async function sendMessage() {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setText("");
    try {
      await fetch(`/api/sembang/channels/${channelId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: trimmed }),
      });
      await fetchMessages();
    } catch (err) {
      console.error(err);
      setText(trimmed);
    } finally {
      setSending(false);
    }
  }

  // If opened from a push notification with ?c=<channelId> (deep link),
  // the channelId param already matches — no extra logic needed.
  void searchParams; // unused but future-proof

  return (
    <div className="flex flex-col h-full">
      <header className="flex items-center gap-3 h-14 px-3 border-b border-border flex-shrink-0">
        <button
          onClick={() => router.back()}
          className="p-1.5 -ml-1.5 rounded-md text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold truncate">
            {channelName || "Channel"}
          </p>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2">
        {loading ? (
          <div className="flex items-center justify-center h-20">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : messages.length === 0 ? (
          <p className="text-center text-xs text-muted-foreground py-8">
            No messages yet
          </p>
        ) : (
          messages.map((msg) => {
            const isMe = msg.senderType === "user" || msg.senderType === undefined;
            return (
              <div key={msg.id} className="flex items-end gap-2">
                {msg.author?.avatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={msg.author.avatarUrl}
                    alt={msg.author.fullName ?? ""}
                    className="h-7 w-7 rounded-full object-cover flex-shrink-0"
                  />
                ) : (
                  <div className="h-7 w-7 rounded-full bg-muted flex items-center justify-center flex-shrink-0">
                    <span className="text-[10px] font-semibold text-muted-foreground">
                      {(msg.author?.fullName ?? "?").slice(0, 2).toUpperCase()}
                    </span>
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <p className="text-[11px] text-muted-foreground mb-0.5">
                    {msg.author?.fullName ?? "Unknown"}
                  </p>
                  <div
                    className={cn(
                      "inline-block max-w-[85%] rounded-2xl rounded-tl-sm px-3 py-2 text-sm bg-muted text-foreground",
                    )}
                  >
                    <p className="whitespace-pre-wrap break-words">{msg.body}</p>
                    <p className="text-[10px] mt-0.5 text-muted-foreground text-right">
                      {formatTime(msg.createdAt)}
                    </p>
                  </div>
                </div>
              </div>
            );
            void isMe;
          })
        )}
        <div ref={bottomRef} />
      </div>

      <div
        className="flex items-end gap-2 px-3 py-2 border-t border-border bg-background flex-shrink-0"
        style={{ paddingBottom: "calc(0.5rem + env(safe-area-inset-bottom, 0px))" }}
      >
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void sendMessage();
            }
          }}
          placeholder="Message…"
          rows={1}
          className="flex-1 resize-none rounded-2xl bg-muted px-3 py-2 text-sm outline-none max-h-32 overflow-y-auto"
        />
        <button
          onClick={() => void sendMessage()}
          disabled={!text.trim() || sending}
          className="h-9 w-9 rounded-full bg-primary flex items-center justify-center flex-shrink-0 disabled:opacity-40 transition-opacity"
        >
          <Send className="h-4 w-4 text-primary-foreground" />
        </button>
      </div>
    </div>
  );
}
