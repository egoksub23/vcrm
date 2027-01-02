"use client";

// One switch for browser alerts on every channel and direct message the person is in.
// Muted channels stay quiet (the server skips them).

import { BellRing } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { usePushSubscription } from "@/hooks/use-push-subscription";

export function AlertsToggle() {
  const t = useTranslations("Sembang.alerts");
  const { pushState, subscribe, unsubscribe } = usePushSubscription();

  if (pushState === "unsupported") return null;
  const on = pushState === "granted";

  async function toggle() {
    if (on) {
      await unsubscribe();
      toast.success(t("turnedOff"));
      return;
    }
    // A browser that has blocked the site will not ask again; say where to change it.
    if (pushState === "denied") {
      toast.error(t("blocked"), { duration: 8000 });
      return;
    }
    const state = await subscribe();
    if (state === "granted") toast.success(t("turnedOn"));
    else toast.error(state === "denied" ? t("blocked") : t("failed"), { duration: 8000 });
  }

  return (
    <Button
      type="button"
      variant={on ? "ghost" : "outline"}
      size="sm"
      onClick={toggle}
      disabled={pushState === "loading"}
      aria-pressed={on}
      title={on ? t("disable") : t("enable")}
    >
      <BellRing className={on ? "h-4 w-4 text-primary" : "h-4 w-4"} />
      {on ? t("on") : t("enable")}
    </Button>
  );
}
