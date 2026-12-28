"use client";

import { useState } from "react";
import { nextMediaSrc } from "@/lib/sembang/media-src";

// Attachment links are signed again on every fetch; changing `src` restarts playback.
export function StableMedia({ kind, url }: { kind: "audio" | "video"; url: string }) {
  const [held, setHeld] = useState(url);
  const src = nextMediaSrc(held, url);
  if (src !== held) setHeld(src);
  // The held link may have expired while the page sat open.
  const onError = () => {
    if (held !== url) setHeld(url);
  };

  return kind === "video" ? (
    <video
      src={src}
      onError={onError}
      controls
      playsInline
      preload="metadata"
      className="max-h-72 max-w-72 rounded-lg border border-border"
    />
  ) : (
    <audio src={src} onError={onError} controls preload="metadata" className="h-10 max-w-72" />
  );
}
