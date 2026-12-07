"use client";

import { useEffect, useState } from "react";

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export type InstallState =
  | "installed"   // already running as a PWA
  | "android"     // beforeinstallprompt available → can trigger natively
  | "ios"         // iOS Safari → show manual instructions
  | "unsupported" // desktop or already installed browser — nothing to show

export function useInstallPrompt() {
  const [state, setState] = useState<InstallState>("unsupported");
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    // Already installed as a PWA (standalone display mode)
    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (navigator as any).standalone === true;

    if (isStandalone) {
      setState("installed");
      return;
    }

    // iOS Safari — no beforeinstallprompt, show manual guide
    const isIos =
      /iphone|ipad|ipod/i.test(navigator.userAgent) &&
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      !(window as any).MSStream;
    if (isIos) {
      setState("ios");
      return;
    }

    // Android / Chrome — capture the deferred prompt
    const handler = (e: Event) => {
      e.preventDefault();
      setPromptEvent(e as BeforeInstallPromptEvent);
      setState("android");
    };
    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  async function triggerInstall() {
    if (!promptEvent) return;
    await promptEvent.prompt();
    const { outcome } = await promptEvent.userChoice;
    if (outcome === "accepted") {
      setState("installed");
      setPromptEvent(null);
    }
  }

  return { state, triggerInstall };
}
