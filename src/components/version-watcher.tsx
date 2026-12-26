"use client";

import { useEffect, useState } from "react";

// BUILD_ID is baked in at build time by next.config.ts. When the server has
// been restarted with a newer build, /api/version returns a different id and
// we prompt the user to refresh instead of silently breaking.
const CLIENT_BUILD_ID = process.env.NEXT_PUBLIC_BUILD_ID ?? "unknown";

export function VersionWatcher() {
  const [stale, setStale] = useState(false);

  useEffect(() => {
    // Skip polling in dev or when build id is unknown.
    if (CLIENT_BUILD_ID === "unknown" || process.env.NODE_ENV !== "production") return;

    let mounted = true;
    const check = async () => {
      try {
        const res = await fetch("/api/version", { cache: "no-store" });
        if (!res.ok) return;
        const { buildId } = (await res.json()) as { buildId?: string };
        if (mounted && buildId && buildId !== CLIENT_BUILD_ID) setStale(true);
      } catch {
        // network error — ignore, try again next tick
      }
    };

    // Check after 30 s (server just restarted, avoid hammering), then every 60 s.
    const t = setTimeout(() => {
      check();
      const interval = setInterval(check, 60_000);
      return () => clearInterval(interval);
    }, 30_000);

    return () => { mounted = false; clearTimeout(t); };
  }, []);

  if (!stale) return null;

  return (
    <div className="fixed top-0 left-0 right-0 z-[9999] flex items-center justify-between gap-4 bg-primary px-4 py-2 text-sm text-primary-foreground shadow-lg">
      <span>A new version of Halo is available.</span>
      <button
        onClick={() => window.location.reload()}
        className="shrink-0 rounded border border-primary-foreground/40 px-3 py-1 font-medium hover:bg-primary-foreground/10"
      >
        Refresh now
      </button>
    </div>
  );
}
