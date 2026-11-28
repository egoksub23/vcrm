"use client";

// Data room public viewer — shows a grid of documents.
// Clicking a document navigates to /v/[token] for that share.
// Sends a view ping on mount and before unload.

import { useCallback, useEffect } from "react";
import { Download, FileText, FolderOpen } from "lucide-react";

import type { RoomInfo } from "@/app/rooms/[token]/load";

interface RoomViewerProps {
  token: string;
  room: RoomInfo;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function mimeLabel(contentType: string): string {
  if (contentType.includes("pdf")) return "PDF";
  if (contentType.includes("presentation")) return "PPTX";
  if (contentType.includes("html")) return "HTML";
  return "DOC";
}

export function RoomViewer({ token, room }: RoomViewerProps) {
  const openedRef = { current: new Set<string>() };

  const ping = useCallback(async (durationMs: number) => {
    try {
      await fetch(`/api/rooms/public/${token}/view`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          durationMs,
          itemsOpened: Array.from(openedRef.current),
        }),
        keepalive: true,
      });
    } catch { /* best effort */ }
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const startTime = Date.now();
    // Ping on unload
    const handleUnload = () => {
      void ping(Date.now() - startTime);
    };
    window.addEventListener("beforeunload", handleUnload);
    return () => window.removeEventListener("beforeunload", handleUnload);
  }, [ping]);

  function handleItemClick(itemToken: string, shareId: string) {
    openedRef.current.add(shareId);
    window.open(`/v/${itemToken}`, "_blank", "noopener,noreferrer");
  }

  return (
    <div className="min-h-screen bg-muted/30 flex flex-col">
      <header className="sticky top-0 z-10 bg-background border-b border-border px-4 py-3 flex items-center gap-3">
        {room.branding.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={room.branding.logoUrl} alt={room.branding.name} className="h-6 w-auto max-w-[80px] object-contain shrink-0" />
        ) : (
          <FolderOpen className="size-5 text-primary shrink-0" />
        )}
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-foreground truncate">{room.title}</p>
          {room.description && (
            <p className="text-xs text-muted-foreground truncate">{room.description}</p>
          )}
        </div>
        <span className="text-xs text-muted-foreground shrink-0">
          {room.items.length} {room.items.length === 1 ? "document" : "documents"}
        </span>
      </header>

      <main className="flex-1 px-4 py-6 max-w-4xl mx-auto w-full">
        {room.items.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 gap-3 text-muted-foreground">
            <FolderOpen className="size-10 opacity-40" />
            <p className="text-sm">This room has no documents yet.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {room.items.map((item) => (
              <button
                key={item.id}
                onClick={() => handleItemClick(item.token, item.shareId)}
                className="group text-left rounded-xl border border-border bg-background hover:border-primary/60 hover:shadow-sm transition-all p-4 flex flex-col gap-3"
              >
                {/* Icon + badge row */}
                <div className="flex items-start justify-between gap-2">
                  <div className="flex size-10 items-center justify-center rounded-lg bg-primary/10 shrink-0">
                    <FileText className="size-5 text-primary" />
                  </div>
                  <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground bg-muted rounded px-1.5 py-0.5 shrink-0">
                    {mimeLabel(item.contentType)}
                  </span>
                </div>

                {/* Title */}
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-foreground line-clamp-2 group-hover:text-primary transition-colors">
                    {item.title}
                  </p>
                  {item.fileName && item.fileName !== item.title && (
                    <p className="text-xs text-muted-foreground truncate mt-0.5">{item.fileName}</p>
                  )}
                </div>

                {/* Footer row */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">
                    {formatBytes(item.fileSize)}
                  </span>
                  <div className="flex items-center gap-1.5 text-xs text-primary opacity-0 group-hover:opacity-100 transition-opacity">
                    {item.downloadEnabled && room.downloadEnabled && (
                      <span className="flex items-center gap-1">
                        <Download className="size-3" />
                        Download
                      </span>
                    )}
                    <span className="font-medium">Open →</span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </main>

      <footer className="py-3 text-center text-xs text-muted-foreground border-t border-border">
        Shared via {room.branding.name}
      </footer>
    </div>
  );
}
