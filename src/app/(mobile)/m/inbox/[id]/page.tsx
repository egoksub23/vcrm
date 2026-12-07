"use client";

import { useCallback, useEffect, useRef, useState, use } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Send } from "lucide-react";
import { cn } from "@/lib/utils";
import { useRealtime } from "@/hooks/use-realtime";
import type { Conversation, Message } from "@/types";

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export default function MobileInboxThreadPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const fetchMessages = useCallback(async () => {
    const msgs: Message[] = await fetch(`/api/conversations/${id}/messages`).then((r) => r.json());
    setMessages(Array.isArray(msgs) ? msgs : []);
  }, [id]);

  useEffect(() => {
    Promise.all([
      fetch(`/api/conversations`).then((r) => r.json()),
      fetch(`/api/conversations/${id}/messages`).then((r) => r.json()),
    ])
      .then(([convs, msgs]: [Conversation[], Message[]]) => {
        const conv = Array.isArray(convs) ? convs.find((c) => c.id === id) ?? null : null;
        setConversation(conv);
        setMessages(Array.isArray(msgs) ? msgs : []);
        // Mark as read if there are unread messages
        if (conv && (conv.unread_count ?? 0) > 0) {
          void fetch("/api/conversations/bulk", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "markRead",
              convs: [{ id: conv.id, status: conv.status, unread_count: conv.unread_count }],
            }),
          });
        }
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [id]);

  // Scroll to bottom — smart: only if near bottom already
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    if (nearBottom || messages.length <= 20) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages]);

  // Live incoming messages via SSE
  useRealtime({
    channelName: `conversation-${id}`,
    onMessageEvent: (event) => {
      if (event.eventType === "INSERT" && event.new.conversation_id === id) {
        // Append optimistically, then confirm with a refetch
        setMessages((prev) => {
          if (prev.find((m) => m.id === event.new.id)) return prev;
          return [...prev, event.new];
        });
      }
    },
  });

  async function sendMessage() {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setText("");
    try {
      await fetch("/api/whatsapp/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversation_id: id,
          message_type: "text",
          content_text: trimmed,
        }),
      });
      await fetchMessages();
    } catch (err) {
      console.error(err);
      setText(trimmed);
    } finally {
      setSending(false);
    }
  }

  const contactName = conversation?.contact?.name ?? conversation?.contact?.phone ?? "Contact";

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
          <p className="text-sm font-semibold truncate">{contactName}</p>
          {conversation?.contact?.phone && (
            <p className="text-xs text-muted-foreground truncate">{conversation.contact.phone}</p>
          )}
        </div>
      </header>

      <div ref={listRef} className="flex-1 overflow-y-auto px-4 py-3 space-y-2">
        {loading ? (
          <div className="flex items-center justify-center h-20">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : messages.length === 0 ? (
          <p className="text-center text-xs text-muted-foreground py-8">No messages yet</p>
        ) : (
          messages.map((msg) => {
            const isOutbound = msg.sender_type === "agent" || msg.sender_type === "bot";
            return (
              <div
                key={msg.id}
                className={cn("flex", isOutbound ? "justify-end" : "justify-start")}
              >
                <div
                  className={cn(
                    "max-w-[75%] rounded-2xl px-3 py-2 text-sm",
                    isOutbound
                      ? "bg-primary text-primary-foreground rounded-br-sm"
                      : "bg-muted text-foreground rounded-bl-sm",
                  )}
                >
                  <p className="whitespace-pre-wrap break-words">{msg.content_text}</p>
                  <p
                    className={cn(
                      "text-[10px] mt-0.5 text-right",
                      isOutbound ? "text-primary-foreground/70" : "text-muted-foreground",
                    )}
                  >
                    {formatTime(msg.created_at)}
                  </p>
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
