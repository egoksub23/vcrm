"use client";

import { Bell, X } from "lucide-react";
import { useState } from "react";
import { usePushSubscription } from "@/hooks/use-push-subscription";

export function PushBanner() {
  const { pushState, subscribe } = usePushSubscription();
  const [dismissed, setDismissed] = useState(false);

  if (dismissed || pushState !== "prompt") return null;

  return (
    <div className="mx-3 mt-3 flex items-center gap-2 rounded-lg bg-primary/10 border border-primary/20 px-3 py-2 text-sm">
      <Bell className="h-4 w-4 text-primary flex-shrink-0" />
      <span className="flex-1 text-primary/90 text-xs">Enable Sembang notifications</span>
      <button
        onClick={() => void subscribe()}
        className="text-xs font-medium text-primary rounded px-2 py-1 hover:bg-primary/10 transition-colors"
      >
        Enable
      </button>
      <button onClick={() => setDismissed(true)} className="text-muted-foreground hover:text-foreground">
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
