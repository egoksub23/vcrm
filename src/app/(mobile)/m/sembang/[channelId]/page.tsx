"use client";

import { useCallback, useEffect, useRef, useState, use } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Send } from "lucide-react";
import { cn } from "@/lib/utils";
import { useSembangChannelRealtime } from "@/hooks/use-sembang-realtime";
import { useAuth } from "@/hooks/use-auth";
import { useAnswerViewing } from "@/hooks/use-answer-viewing";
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
  useAnswerViewing(channelId);
  const router = useRouter();
  const { user } = useAuth();

  const [channelName, setChannelName] = useState<string>("");
  const [messages, setMessages] = useState<SembangMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const fetchMessages = useCallback(async () => {
    try {
      const data = await fetch(
        `/api/sembang/channels/${channelId}/messages`,
      ).then((r) => r.json());
      // API returns { messages: [...] }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const msgs: SembangMessage[] = Array.isArray(data) ? data : ((data as any).messages ?? []);
      setMessages(msgs);
    } catch (err) {
      console.error(err);
    }
  }, [channelId]);

  useEffect(() => {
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

    // Mark channel as read when thread is opened
    void fetch(`/api/sembang/channels/${channelId}/read`, { method: "POST" });

    fetchMessages().finally(() => setLoading(false));
  }, [channelId, fetchMessages]);

  // Scroll to bottom on new messages, but only if already near bottom
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    if (nearBottom || messages.length <= 10) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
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

      <div ref={listRef} className="flex-1 overflow-y-auto px-3 py-3 space-y-1">
        {loading ? (
          <div className="flex items-center justify-center h-20">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : messages.length === 0 ? (
          <p className="text-center text-xs text-muted-foreground py-8">
            No messages yet
          </p>
        ) : (
          messages.map((msg, i) => {
            const isMe = !!user && msg.authorId === user.id;
            const prevMsg = i > 0 ? messages[i - 1] : null;
            const sameAuthor = prevMsg?.authorId === msg.authorId;

            return (
              <div
                key={msg.id}
                className={cn(
                  "flex items-end gap-2",
                  isMe ? "flex-row-reverse" : "flex-row",
                  sameAuthor ? "mt-0.5" : "mt-3",
                )}
              >
                {/* Avatar — show for others, only on first of a group */}
                {!isMe && (
                  <div className="flex-shrink-0 w-7">
                    {!sameAuthor && (
                      msg.author?.avatarUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={msg.author.avatarUrl}
                          alt={msg.author.fullName ?? ""}
                          className="h-7 w-7 rounded-full object-cover"
                        />
                      ) : (
                        <div className="h-7 w-7 rounded-full bg-muted flex items-center justify-center">
                          <span className="text-[10px] font-semibold text-muted-foreground">
                            {(msg.author?.fullName ?? "?").slice(0, 2).toUpperCase()}
                          </span>
                        </div>
                      )
                    )}
                  </div>
                )}

                <div className={cn("flex flex-col max-w-[75%]", isMe ? "items-end" : "items-start")}>
                  {!sameAuthor && !isMe && (
                    <p className="text-[11px] text-muted-foreground mb-0.5 px-1">
                      {msg.author?.fullName ?? "Unknown"}
                    </p>
                  )}
                  <div
                    className={cn(
                      "rounded-2xl px-3 py-2 text-sm",
                      isMe
                        ? "bg-primary text-primary-foreground rounded-br-sm"
                        : "bg-muted text-foreground rounded-bl-sm",
                    )}
                  >
                    <p className="whitespace-pre-wrap break-words">{msg.body}</p>
                    <p
                      className={cn(
                        "text-[10px] mt-0.5 text-right",
                        isMe ? "text-primary-foreground/70" : "text-muted-foreground",
                      )}
                    >
                      {formatTime(msg.createdAt)}
                    </p>
                  </div>
                </div>
              </div>
            );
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
