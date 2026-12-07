"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Ticket as TicketIcon, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Ticket, TicketStatus } from "@/types";

const STATUS_TABS: { key: TicketStatus | "all"; label: string }[] = [
  { key: "all",         label: "All" },
  { key: "open",        label: "Open" },
  { key: "in_progress", label: "In Progress" },
  { key: "pending",     label: "Pending" },
  { key: "resolved",    label: "Resolved" },
  { key: "closed",      label: "Closed" },
];

const STATUS_COLORS: Record<TicketStatus, string> = {
  open:        "bg-blue-500/15 text-blue-600",
  in_progress: "bg-amber-500/15 text-amber-600",
  pending:     "bg-orange-500/15 text-orange-600",
  resolved:    "bg-green-500/15 text-green-600",
  closed:      "bg-muted text-muted-foreground",
};

const PRIORITY_DOT: Record<string, string> = {
  urgent: "bg-red-500",
  high:   "bg-orange-400",
  normal: "bg-muted-foreground",
  low:    "bg-muted-foreground/50",
};

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

export default function MobileTicketsPage() {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<TicketStatus | "all">("open");
  const router = useRouter();

  useEffect(() => {
    setLoading(true);
    fetch("/api/tickets/list")
      .then((r) => r.json())
      .then((data) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const list: Ticket[] = Array.isArray(data) ? data : ((data as any).tickets ?? []);
        setTickets(list);
      })
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  const filtered = activeTab === "all"
    ? tickets
    : tickets.filter((t) => t.status === activeTab);

  return (
    <div className="flex flex-col h-full">
      <header className="flex items-center h-14 px-4 border-b border-border flex-shrink-0">
        <h1 className="text-base font-semibold">Tickets</h1>
      </header>

      {/* Status filter tabs */}
      <div className="flex overflow-x-auto gap-1.5 px-3 py-2 border-b border-border flex-shrink-0 no-scrollbar">
        {STATUS_TABS.map(({ key, label }) => (
          <button
            key={key}
            onClick={() => setActiveTab(key)}
            className={cn(
              "flex-shrink-0 rounded-full px-3 py-1 text-xs font-medium transition-colors",
              activeTab === key
                ? "bg-primary text-primary-foreground"
                : "bg-muted text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex items-center justify-center h-32">
            <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-40 gap-3 text-muted-foreground">
            <TicketIcon className="h-9 w-9 opacity-30" />
            <p className="text-sm">
              {activeTab === "all" ? "No tickets yet" : `No ${activeTab.replace("_", " ")} tickets`}
            </p>
          </div>
        ) : (
          <ul>
            {filtered.map((ticket) => (
              <li key={ticket.id}>
                <button
                  onClick={() => router.push(`/m/tickets/${ticket.id}`)}
                  className="w-full flex items-center gap-3 px-4 py-3 border-b border-border hover:bg-muted/50 active:bg-muted transition-colors text-left"
                >
                  <div
                    className={cn(
                      "h-1.5 w-1.5 rounded-full flex-shrink-0 mt-1",
                      PRIORITY_DOT[ticket.priority] ?? "bg-muted-foreground",
                    )}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-sm font-medium line-clamp-2 flex-1">
                        {ticket.subject}
                      </span>
                      <span className="text-[11px] text-muted-foreground flex-shrink-0 mt-0.5">
                        {timeAgo(ticket.updated_at ?? ticket.created_at)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 mt-1">
                      <span className="text-[11px] text-muted-foreground">
                        #{ticket.ticket_number}
                        {ticket.contact?.name ? ` · ${ticket.contact.name}` : ""}
                      </span>
                      <span
                        className={cn(
                          "text-[10px] font-medium rounded-full px-1.5 py-0.5 capitalize",
                          STATUS_COLORS[ticket.status],
                        )}
                      >
                        {ticket.status.replace("_", " ")}
                      </span>
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
