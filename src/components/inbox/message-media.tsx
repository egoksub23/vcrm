"use client";

import { useCallback, useState } from "react";
import {
  Download,
  FileText,
  ImageOff,
  Loader2,
  Maximize2,
  ScanLine,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import type { Message } from "@/types";
import { downloadMediaMessage } from "@/lib/media/download";
import { useMediaBlobUrl } from "@/hooks/use-media-blob-url";
import { useSignedMediaUrl } from "@/hooks/use-signed-media-url";

/**
 * The media renderers behind `<MessageBubble>`'s image / video / audio /
 * document cases. Split out of message-bubble.tsx so that file stays a
 * thin content switch — everything here is about the two affordances
 * issue #373 asked for: open it full-size, and save it.
 *
 * Both are less trivial than they look, because the two flavours of
 * `media_url` behave differently in the browser. See
 * `@/lib/media/blob-cache` for the proxy-vs-bucket split and
 * `@/lib/media/download` for why `<a download>` alone isn't enough.
 */

type Translator = ReturnType<typeof useTranslations>;

/** Inline media size cap, shared so the four bubbles can't drift apart. */
const MEDIA_BOX = "max-h-64 max-w-60";

export function MediaUnavailable({
  label,
  t,
}: {
  label: string;
  t: Translator;
}) {
  return (
    <div className="flex items-center gap-2 rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
      <ImageOff className="h-4 w-4 shrink-0 text-muted-foreground" />
      <span>{t("unavailable", { label })}</span>
    </div>
  );
}

/**
 * Kicks off a download and reports failure as a toast. Kept as a hook so
 * each bubble owns its own in-flight state — a slow 16 MB video shouldn't
 * put a spinner on every other attachment in the thread.
 */
function useMediaDownload(message: Message, t: Translator) {
  const [downloading, setDownloading] = useState(false);

  const download = useCallback(async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      await downloadMediaMessage(message);
    } catch {
      toast.error(t("downloadFailed"));
    } finally {
      setDownloading(false);
    }
  }, [downloading, message, t]);

  return { downloading, download };
}

function MediaActionButton({
  icon: Icon,
  label,
  onClick,
  busy = false,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      aria-label={label}
      title={label}
      // Own surface rather than inheriting the bubble's, so the same button
      // reads on the muted inbound fill, the primary outbound fill, and on
      // top of an arbitrary photo.
      className="flex h-7 w-7 items-center justify-center rounded-full border border-border/60 bg-background/85 text-foreground shadow-sm backdrop-blur-sm transition-colors hover:bg-background disabled:opacity-60"
    >
      {busy ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : (
        <Icon className="h-3.5 w-3.5" />
      )}
    </button>
  );
}

function MediaPlaceholder({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-40 w-60 items-center justify-center rounded-lg bg-muted">
      {children}
    </div>
  );
}

/** Stands in for a video while its signed link is pending or failed. */
function MediaLinkPlaceholder({ status }: { status: string }) {
  return (
    <MediaPlaceholder>
      {status === "error" ? (
        <ImageOff className="h-8 w-8 text-muted-foreground" />
      ) : (
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      )}
    </MediaPlaceholder>
  );
}

function useExtractReceipt(message: Message, t: Translator) {
  const [extracting, setExtracting] = useState(false);

  const extract = useCallback(async () => {
    if (extracting) return;
    setExtracting(true);
    try {
      const res = await fetch(
        `/api/conversations/${message.conversation_id}/extract-receipt`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messageId: message.id }),
        },
      );
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as
          | { error?: string }
          | null;
        const code = data?.error ?? "";
        toast.error(
          code === "ai_not_configured"
            ? t("extractReceiptNoAi")
            : t("extractReceiptFailed"),
        );
      } else {
        toast.success(t("extractReceiptDone"));
      }
    } catch {
      toast.error(t("extractReceiptFailed"));
    } finally {
      setExtracting(false);
    }
  }, [extracting, message, t]);

  return { extracting, extract };
}

export function MediaImageBubble({
  message,
  onOpen,
  t,
}: {
  message: Message;
  /** Opens the thread's lightbox on this message. Omitted ⇒ not clickable. */
  onOpen?: () => void;
  t: Translator;
}) {
  const { src, status } = useMediaBlobUrl(message.media_url);
  // The fetch can succeed and the bytes still not be a decodable image.
  const [broken, setBroken] = useState(false);
  const { downloading, download } = useMediaDownload(message, t);
  const { extracting, extract } = useExtractReceipt(message, t);

  if (status === "error" || broken) {
    return (
      <MediaPlaceholder>
        <ImageOff className="h-8 w-8 text-muted-foreground" />
      </MediaPlaceholder>
    );
  }

  if (status !== "ready" || !src) {
    return (
      <MediaPlaceholder>
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </MediaPlaceholder>
    );
  }

  const image = (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={t("imageAlt")}
      className={cn(MEDIA_BOX, "rounded-lg object-contain")}
      onError={() => setBroken(true)}
    />
  );

  return (
    <div className="group/media relative w-fit">
      {onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          aria-label={t("viewImage")}
          className="block cursor-zoom-in rounded-lg outline-none ring-offset-2 ring-offset-transparent focus-visible:ring-2 focus-visible:ring-ring"
        >
          {image}
        </button>
      ) : (
        image
      )}
      {/* Hover-only: on touch there is no hover, but tapping the image opens
          the viewer, which carries a full-size Download button. */}
      <div className="absolute bottom-2 right-2 flex gap-1 opacity-0 transition-opacity group-hover/media:opacity-100 group-focus-within/media:opacity-100">
        <MediaActionButton
          icon={ScanLine}
          label={t("extractReceipt")}
          onClick={extract}
          busy={extracting}
        />
        <MediaActionButton
          icon={Download}
          label={t("download")}
          onClick={download}
          busy={downloading}
        />
      </div>
    </div>
  );
}

export function MediaVideoBubble({
  message,
  onOpen,
  t,
}: {
  message: Message;
  onOpen?: () => void;
  t: Translator;
}) {
  const { downloading, download } = useMediaDownload(message, t);
  const { src, status } = useSignedMediaUrl(message.media_url);

  return (
    <div className="relative w-fit">
      {/* Plain URL (signed when the file is private), not a blob: the element
          should stream rather than wait for up to 16 MB to land. */}
      {status === "ready" && src && message.media_animated ? (
        // A GIF (sent as a looping MP4): a muted loop, no controls, like on WhatsApp.
        <video
          src={src}
          autoPlay
          loop
          muted
          playsInline
          preload="auto"
          aria-label="GIF"
          className={cn(MEDIA_BOX, "rounded-lg")}
        />
      ) : status === "ready" && src ? (
        <video
          src={src}
          controls
          preload="metadata"
          className={cn(MEDIA_BOX, "rounded-lg")}
        />
      ) : (
        <MediaLinkPlaceholder status={status} />
      )}
      {/* Top-right, clear of the native controls — and always visible, since
          expanding is the only way to watch a clip capped at 15rem wide and
          a touch device gets no hover. */}
      <div className="absolute right-2 top-2 flex gap-1">
        {onOpen && (
          <MediaActionButton
            icon={Maximize2}
            label={t("expandVideo")}
            onClick={onOpen}
          />
        )}
        <MediaActionButton
          icon={Download}
          label={t("download")}
          onClick={download}
          busy={downloading}
        />
      </div>
    </div>
  );
}

export function MediaAudioBubble({
  message,
  t,
}: {
  message: Message;
  t: Translator;
}) {
  const { downloading, download } = useMediaDownload(message, t);
  const { src, status } = useSignedMediaUrl(message.media_url);

  return (
    <div className="flex items-center gap-2">
      {status === "ready" && src ? (
        <audio src={src} controls className="max-w-60" />
      ) : (
        <div className="flex h-10 w-60 items-center justify-center rounded-full bg-muted">
          {status === "error" ? (
            <ImageOff className="h-4 w-4 text-muted-foreground" />
          ) : (
            <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          )}
        </div>
      )}
      <MediaActionButton
        icon={Download}
        label={t("download")}
        onClick={download}
        busy={downloading}
      />
    </div>
  );
}

export function MediaDocumentBubble({
  message,
  t,
}: {
  message: Message;
  t: Translator;
}) {
  const { downloading, download } = useMediaDownload(message, t);
  const { src, status } = useSignedMediaUrl(message.media_url);
  const rowClass =
    "flex min-w-0 flex-1 items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm";
  const label = (
    <>
      <FileText className="h-5 w-5 shrink-0 text-muted-foreground" />
      {/* May be a caption, so it is shown in full. */}
      <span className="min-w-0 whitespace-pre-wrap break-words">
        {message.content_text || t("document")}
      </span>
    </>
  );

  return (
    <div className="flex items-center gap-2">
      {status === "ready" && src ? (
        <a
          href={src}
          target="_blank"
          rel="noopener noreferrer"
          className={cn(rowClass, "hover:bg-muted")}
        >
          {label}
        </a>
      ) : (
        // No link yet (still signing, or the file could not be signed): show
        // the row without an href so it can't be followed to a dead URL.
        <span
          aria-disabled="true"
          className={cn(rowClass, "opacity-60")}
        >
          {label}
        </span>
      )}
      <MediaActionButton
        icon={Download}
        label={t("download")}
        onClick={download}
        busy={downloading}
      />
    </div>
  );
}
