"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useOnQueuedSent, useOutboxOwner } from "@/hooks/use-sembang-outbox";
import { adoptLegacy, flushOutbox, OUTBOX_FAILED } from "@/lib/sembang/outbox";

const RETRY_EVERY_MS = 30_000;

// Headless, mounted once for the whole app: messages written offline go out when the app is
// next open with a connection, whichever page that is.
export function OutboxFlusher() {
  const t = useTranslations("Sembang.thread");
  const owner = useOutboxOwner();

  useOnQueuedSent((sent) => toast.success(t("offlineFlushed", { count: sent.length })));

  useEffect(() => {
    const onFailed = () => toast.error(t("outboxFailed"));
    window.addEventListener(OUTBOX_FAILED, onFailed);
    return () => window.removeEventListener(OUTBOX_FAILED, onFailed);
  }, [t]);

  useEffect(() => {
    if (!owner) return;
    adoptLegacy(owner);
    const run = () => void flushOutbox(owner);
    run();
    const timer = window.setInterval(run, RETRY_EVERY_MS);
    window.addEventListener("online", run);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", run);
    };
  }, [owner]);

  return null;
}
