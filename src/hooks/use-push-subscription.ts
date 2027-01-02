"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type PushState = "unsupported" | "prompt" | "granted" | "denied" | "loading";

interface UsePushSubscriptionResult {
  pushState: PushState;
  /** Resolves to where it ended up: "granted" only if the server saved it too. */
  subscribe: () => Promise<PushState>;
  unsubscribe: () => Promise<void>;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  return Uint8Array.from(rawData, (c) => c.charCodeAt(0));
}

/**
 * Manages the browser's Web Push subscription for Sembang notifications.
 *
 * - Checks if push is already granted on mount and registers with the server.
 * - `subscribe()` triggers the browser permission prompt, then saves the
 *   subscription endpoint to /api/sembang/push/subscribe.
 * - `unsubscribe()` removes the browser subscription and deletes it server-side.
 */
export function usePushSubscription(): UsePushSubscriptionResult {
  const [pushState, setPushState] = useState<PushState>("loading");
  const registeredRef = useRef(false);

  // Check on mount whether push is already subscribed.
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window)) {
      setPushState("unsupported");
      return;
    }

    const check = async () => {
      try {
        const perm = Notification.permission;
        if (perm === "denied") { setPushState("denied"); return; }
        if (perm !== "granted") { setPushState("prompt"); return; }

        const reg = await navigator.serviceWorker.getRegistration("/sw.js");
        if (!reg) { setPushState("prompt"); return; }

        const existing = await reg.pushManager.getSubscription();
        if (existing) {
          setPushState("granted");
          // Also hands this browser over to whoever is signed in now.
          if (!registeredRef.current) {
            registeredRef.current = true;
            await ensureServerSubscription(existing);
          }
        } else {
          setPushState("prompt");
        }
      } catch {
        setPushState("prompt");
      }
    };

    void check();
  }, []);

  const subscribe = useCallback(async () => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return "unsupported";
    setPushState("loading");
    const finish = (state: PushState) => {
      setPushState(state);
      return state;
    };
    try {
      // Fetch the VAPID public key
      const keyRes = await fetch("/api/sembang/push/key");
      if (!keyRes.ok) return finish("prompt");
      const { publicKey } = (await keyRes.json()) as { publicKey?: string };
      if (!publicKey) return finish("prompt");

      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey) as unknown as ArrayBuffer,
      });

      return finish((await ensureServerSubscription(sub)) ? "granted" : "prompt");
    } catch {
      // User dismissed or push failed
      return finish(Notification.permission === "denied" ? "denied" : "prompt");
    }
  }, []);

  const unsubscribe = useCallback(async () => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
    try {
      await dropPushSubscription();
      setPushState("prompt");
      registeredRef.current = false;
    } catch { /* ignore */ }
  }, []);

  return { pushState, subscribe, unsubscribe };
}

/** Stops alerts to this browser. Also run at sign-out, so the next person never gets these. */
export async function dropPushSubscription(): Promise<void> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
  const reg = await navigator.serviceWorker.getRegistration("/sw.js");
  const sub = await reg?.pushManager?.getSubscription();
  if (!sub) return;

  await fetch("/api/sembang/push/subscribe", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint: sub.endpoint }),
  }).catch(() => {});
  await sub.unsubscribe();
}

async function ensureServerSubscription(sub: PushSubscription): Promise<boolean> {
  const json = sub.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth   = json.keys?.auth;
  if (!p256dh || !auth) return false;

  const res = await fetch("/api/sembang/push/subscribe", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint: sub.endpoint, p256dh, auth }),
  }).catch(() => null);
  return !!res?.ok;
}
