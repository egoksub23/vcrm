"use client";

import { useTranslations } from "next-intl";
import { Clock, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useOutboxOwner, useQueuedMessages } from "@/hooks/use-sembang-outbox";
import { discardQueued, flushOutbox, retryQueued } from "@/lib/sembang/outbox";
import { cn } from "@/lib/utils";

// Messages written offline that the server does not have yet, shown above the composer.
export function OutboxList({ channelId, parentMessageId }: { channelId: string; parentMessageId?: string }) {
  const t = useTranslations("Sembang.thread");
  const owner = useOutboxOwner();
  const items = useQueuedMessages(channelId, parentMessageId);
  if (!owner || items.length === 0) return null;

  return (
    <ul aria-live="polite" className="max-h-40 shrink-0 overflow-y-auto border-t border-border bg-muted/30">
      {items.map((item) => {
        const stopped = !!item.error || !!item.held;
        const Icon = stopped ? TriangleAlert : Clock;
        return (
          <li key={item.id} className="flex items-start gap-2 px-4 py-1.5 text-xs">
            <Icon
              className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", stopped ? "text-destructive" : "text-muted-foreground")}
              aria-hidden
            />
            <div className="min-w-0 flex-1">
              <p className="line-clamp-2 break-words text-foreground">
                {item.payload.body || item.payload.attachments?.map((a) => a.filename).join(", ")}
              </p>
              <p className={stopped ? "text-destructive" : "text-muted-foreground"}>
                {!stopped ? t("outboxWaiting") : item.error ? `${t("outboxNotSent")}: ${item.error}` : t("outboxNotSent")}
              </p>
            </div>
            {stopped && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  retryQueued(item.id);
                  void flushOutbox(owner);
                }}
              >
                {t("outboxSendNow")}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => discardQueued(item.id)}>
              {t("outboxDiscard")}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
