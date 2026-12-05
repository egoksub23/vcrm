"use client";

// Bell / BellOff toggle that controls sound + browser notification prefs
// in one click. Shared by the inbox tab bar and the Sembang header.
//
// Enabling: turns sound on and requests browser notification permission
// (triggering the browser's native permission prompt if not yet decided).
// Disabling: mutes sound and turns off browser notifications (doesn't
// revoke permission — the user can re-enable without another prompt).

import { Bell, BellOff } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useSoundNotifyPref } from "@/hooks/use-sound-notifications";
import { writeSoundNotifyPref } from "@/lib/notifications/sound";
import {
  getNotificationPermission,
  writeBrowserNotifyPref,
} from "@/lib/notifications/browser-notify";
import { cn } from "@/lib/utils";

interface NotifyToggleProps {
  className?: string;
}

export function NotifyToggle({ className }: NotifyToggleProps) {
  const soundOn = useSoundNotifyPref();

  function handleToggle() {
    const nextOn = !soundOn;
    writeSoundNotifyPref(nextOn);

    if (nextOn) {
      // Request browser notification permission on first unmute.
      if (typeof Notification !== "undefined") {
        if (Notification.permission === "default") {
          void Notification.requestPermission().then((perm) => {
            if (perm === "granted") writeBrowserNotifyPref(true);
          });
        } else if (getNotificationPermission() === "granted") {
          writeBrowserNotifyPref(true);
        }
      }
    } else {
      writeBrowserNotifyPref(false);
    }
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      onClick={handleToggle}
      aria-label={soundOn ? "Mute notifications" : "Enable notifications"}
      title={soundOn ? "Mute notifications" : "Enable notifications"}
      className={cn("shrink-0 text-muted-foreground hover:text-foreground", className)}
    >
      {soundOn ? (
        <Bell className="h-4 w-4" />
      ) : (
        <BellOff className="h-4 w-4" />
      )}
    </Button>
  );
}
