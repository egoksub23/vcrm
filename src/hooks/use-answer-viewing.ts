"use client";

import { useEffect } from "react";

/** The service worker asks before alerting (public/sw.js): nothing pops up for the channel on screen. */
export function useAnswerViewing(channelId: string | null | undefined): void {
  useEffect(() => {
    if (!channelId || !("serviceWorker" in navigator)) return;
    const answer = (event: MessageEvent) => {
      if (event.data?.type !== "sembang:viewing?") return;
      event.ports[0]?.postMessage(event.data.channelId === channelId && document.visibilityState === "visible");
    };
    navigator.serviceWorker.addEventListener("message", answer);
    navigator.serviceWorker.startMessages();
    return () => navigator.serviceWorker.removeEventListener("message", answer);
  }, [channelId]);
}
