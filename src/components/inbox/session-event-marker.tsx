"use client";

import { useTranslations } from "next-intl";
import { format } from "date-fns";
import { Lock, RotateCcw, UserCheck, UserMinus } from "lucide-react";

import type { ConversationEvent } from "@/types";

export function SessionEventMarker({
  event,
  actorName,
  targetName,
}: {
  event: ConversationEvent;
  actorName: string | null;
  /** For assigned events: the agent the conversation was assigned to. */
  targetName?: string | null;
}) {
  const t = useTranslations("Inbox.sessionMarker");
  const { event_type } = event;

  if (event_type === "assigned" || event_type === "unassigned") {
    const assigned = event_type === "assigned";
    const Icon = assigned ? UserCheck : UserMinus;
    const label = assigned
      ? targetName
        ? actorName
          ? t("assignedToBy", { target: targetName, actor: actorName })
          : t("assignedTo", { target: targetName })
        : actorName
          ? t("assignedBy", { actor: actorName })
          : t("assigned")
      : actorName
        ? t("unassignedBy", { actor: actorName })
        : t("unassigned");

    return (
      <div className="my-1 flex items-center gap-3" role="separator">
        <div className="h-px flex-1 bg-border" />
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/60 px-3 py-1 text-[11px] font-medium text-muted-foreground">
          <Icon className="h-3 w-3" />
          {label}
          <span className="font-normal opacity-70">
            · {format(new Date(event.created_at), "MMM d, HH:mm")}
          </span>
        </span>
        <div className="h-px flex-1 bg-border" />
      </div>
    );
  }

  const closed = event_type === "closed";
  const legacy = event.metadata?.legacy === "1";
  const Icon = closed ? Lock : RotateCcw;

  const title = closed
    ? actorName
      ? t("closedBy", { name: actorName })
      : legacy
        ? t("closed")
        : t("closedByAutomation")
    : actorName
      ? t("reopenedBy", { name: actorName })
      : event.metadata?.reason === "customer_message"
        ? t("reopenedByCustomer")
        : t("reopened");

  return (
    <div className="my-1 flex flex-col items-center gap-1" role="separator">
      <div className="flex w-full items-center gap-3">
        <div className="h-px flex-1 bg-amber-500/30" />
        <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1 text-[11px] font-medium text-amber-700 dark:text-amber-300">
          <Icon className="h-3 w-3" />
          {title}
          <span className="font-normal opacity-80">
            · {format(new Date(event.created_at), "MMM d, HH:mm")}
          </span>
        </span>
        <div className="h-px flex-1 bg-amber-500/30" />
      </div>
      {event.note && (
        <p className="max-w-[80%] whitespace-pre-wrap text-center text-xs text-muted-foreground">
          <span className="font-medium">{t(closed ? "note" : "reopenNote")}:</span> {event.note}
        </p>
      )}
      <p className="text-[10px] text-muted-foreground/70">{t("teamOnly")}</p>
    </div>
  );
}
