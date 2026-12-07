"use client";

import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Send, User } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Ticket, TicketComment, TicketStatus } from "@/types";

const STATUS_COLORS: Record<TicketStatus, string> = {
  open:        "bg-blue-500/15 text-blue-600",
  in_progress: "bg-amber-500/15 text-amber-600",
  pending:     "bg-orange-500/15 text-orange-600",
  resolved:    "bg-green-500/15 text-green-600",
  closed:      "bg-muted text-muted-foreground",
};

const NEXT_STATUS: Partial<Record<TicketStatus, { label: string; value: TicketStatus }>> = {
  open:        { label: "Start",   value: "in_progress" },
  in_progress: { label: "Resolve", value: "resolved" },
  pending:     { label: "Resolve", value: "resolved" },
  resolved:    { label: "Close",   value: "closed" },
};

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

interface TicketDetail {
  ticket: Ticket & { comments?: { count: number }[] };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  contact: any;
  comments: TicketComment[];
}

export default function MobileTicketDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();

  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [comment, setComment] = useState("");
  const [sending, setSending] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);

  const reload = async () => {
    const data = await fetch(`/api/tickets/${id}`).then((r) => r.json());
    setDetail(data as TicketDetail);
  };

  useEffect(() => {
    reload().finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function addComment() {
    const body = comment.trim();
    if (!body || sending) return;
    setSending(true);
    setComment("");
    try {
      await fetch(`/api/tickets/${id}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
      });
      await reload();
    } catch (err) {
      console.error(err);
      setComment(body);
    } finally {
      setSending(false);
    }
  }

  async function advanceStatus(nextStatus: TicketStatus) {
    setUpdatingStatus(true);
    try {
      await fetch("/api/tickets/bulk", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [id], patch: { status: nextStatus } }),
      });
      await reload();
    } catch (err) {
      console.error(err);
    } finally {
      setUpdatingStatus(false);
    }
  }

  if (loading) {
    return (
      <div className="flex flex-col h-full">
        <header className="flex items-center gap-3 h-14 px-3 border-b border-border flex-shrink-0">
          <button onClick={() => router.back()} className="p-1.5 -ml-1.5 rounded-md text-muted-foreground">
            <ArrowLeft className="h-5 w-5" />
          </button>
        </header>
        <div className="flex items-center justify-center flex-1">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="flex flex-col h-full">
        <header className="flex items-center gap-3 h-14 px-3 border-b border-border flex-shrink-0">
          <button onClick={() => router.back()} className="p-1.5 -ml-1.5 rounded-md text-muted-foreground">
            <ArrowLeft className="h-5 w-5" />
          </button>
        </header>
        <p className="text-center text-sm text-muted-foreground mt-10">Ticket not found</p>
      </div>
    );
  }

  const { ticket, contact, comments } = detail;
  const nextAction = ticket.status ? NEXT_STATUS[ticket.status] : undefined;

  return (
    <div className="flex flex-col h-full">
      <header className="flex items-center gap-3 h-14 px-3 border-b border-border flex-shrink-0">
        <button
          onClick={() => router.back()}
          className="p-1.5 -ml-1.5 rounded-md text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div className="flex-1 min-w-0 flex items-center gap-2">
          <span className="text-sm font-semibold text-muted-foreground flex-shrink-0">
            #{ticket.ticket_number}
          </span>
          <span
            className={cn(
              "text-[11px] font-medium rounded-full px-2 py-0.5 capitalize flex-shrink-0",
              STATUS_COLORS[ticket.status],
            )}
          >
            {ticket.status.replace("_", " ")}
          </span>
        </div>
        {nextAction && (
          <button
            onClick={() => void advanceStatus(nextAction.value)}
            disabled={updatingStatus}
            className="text-xs font-medium text-primary rounded-full border border-primary/40 px-3 py-1 flex-shrink-0 disabled:opacity-50"
          >
            {nextAction.label}
          </button>
        )}
      </header>

      <div className="flex-1 overflow-y-auto">
        {/* Subject + meta */}
        <div className="px-4 py-4 border-b border-border">
          <h2 className="text-base font-semibold leading-snug">{ticket.subject}</h2>
          <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-xs text-muted-foreground">
            <span className="capitalize">{ticket.priority} priority</span>
            <span>Created {formatDate(ticket.created_at)}</span>
            {ticket.due_date && <span>Due {ticket.due_date}</span>}
          </div>
          {ticket.description && (
            <p className="mt-3 text-sm text-foreground whitespace-pre-wrap leading-relaxed">
              {ticket.description}
            </p>
          )}
        </div>

        {/* Contact */}
        {contact && (
          <div className="flex items-center gap-3 px-4 py-3 border-b border-border">
            <div className="h-8 w-8 rounded-full bg-muted flex items-center justify-center flex-shrink-0">
              <User className="h-4 w-4 text-muted-foreground" />
            </div>
            <div>
              <p className="text-sm font-medium">{contact.name ?? "Unknown"}</p>
              {contact.phone && <p className="text-xs text-muted-foreground">{contact.phone}</p>}
            </div>
          </div>
        )}

        {/* Comments */}
        <div className="px-4 py-3">
          <p className="text-xs font-semibold text-muted-foreground mb-3">
            {comments.length === 0 ? "No comments" : `${comments.length} comment${comments.length === 1 ? "" : "s"}`}
          </p>
          <div className="space-y-3">
            {comments.map((c) => (
              <div key={c.id} className="rounded-xl bg-muted px-3 py-2.5">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-xs font-medium">
                    {c.jira_author ?? "Agent"}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {formatDate(c.created_at)} {formatTime(c.created_at)}
                  </span>
                </div>
                <p className="text-sm whitespace-pre-wrap break-words">{c.body}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Bottom padding so compose bar doesn't overlap last comment */}
        <div className="h-4" />
      </div>

      {/* Compose bar */}
      <div
        className="flex items-end gap-2 px-3 py-2 border-t border-border bg-background flex-shrink-0"
        style={{ paddingBottom: "calc(0.5rem + env(safe-area-inset-bottom, 0px))" }}
      >
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void addComment();
            }
          }}
          placeholder="Add a comment…"
          rows={1}
          className="flex-1 resize-none rounded-2xl bg-muted px-3 py-2 text-sm outline-none max-h-32 overflow-y-auto"
        />
        <button
          onClick={() => void addComment()}
          disabled={!comment.trim() || sending}
          className="h-9 w-9 rounded-full bg-primary flex items-center justify-center flex-shrink-0 disabled:opacity-40 transition-opacity"
        >
          <Send className="h-4 w-4 text-primary-foreground" />
        </button>
      </div>
    </div>
  );
}
