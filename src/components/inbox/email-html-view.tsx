"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";

interface EmailHtmlViewProps {
  html: string;
  /** Bring the start of this email into view once it has its real height. */
  reveal?: boolean;
}

const MIN_HEIGHT_PX = 60;

// Never add `allow-scripts`: together with `allow-same-origin` it lets the email out of the box.
export const EMAIL_SANDBOX = "allow-same-origin allow-popups allow-popups-to-escape-sandbox";

// Emails often set html/body to 100% height, which would make the content as tall as the frame instead of the other way round.
const FIT_STYLE = "<style>html,body{height:auto!important;min-height:0!important}</style>";

/**
 * Renders an inbound email's original HTML body inside a sandboxed
 * iframe — the real security boundary here, not the sanitize call
 * below. `sandbox` deliberately omits `allow-scripts`, so nothing in
 * the iframe can execute script no matter what markup slips through.
 * `allow-same-origin` only lets this component reach in, to size the
 * frame to the email and to point its links at a new tab: without it the
 * height cannot be read and the email shows as a few unreadable lines.
 * `allow-popups(-to-escape-sandbox)` lets those links (e.g. "View Order")
 * open a real new tab.
 *
 * DOMPurify is defense-in-depth on top of that, not the primary
 * guard — mainly to drop `<script>`/`<meta>`/`<link>`/`<base>` outright
 * rather than relying solely on the sandbox to neutralize them.
 */
export function EmailHtmlView({ html, reveal = false }: EmailHtmlViewProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const revealed = useRef(false);
  const [height, setHeight] = useState(MIN_HEIGHT_PX);

  const sanitized = useMemo(
    () =>
      DOMPurify.sanitize(html, {
        WHOLE_DOCUMENT: true,
        FORBID_TAGS: ["script", "meta", "link", "base"],
      }).replace(/<\/body>/i, `${FIT_STYLE}</body>`),
    [html],
  );

  // The frame is as tall as the whole email, so the thread is the only thing that scrolls up and down.
  const fit = useCallback(() => {
    const doc = iframeRef.current?.contentDocument;
    if (!doc?.body) return;
    const root = doc.documentElement;
    // Not root.scrollHeight: that is never less than the frame itself.
    let next = Math.ceil(Math.max(root.getBoundingClientRect().height, doc.body.scrollHeight)) + 2;
    if (root.scrollWidth > root.clientWidth) next += 20; // room for the sideways scrollbar of a wide email
    setHeight(Math.max(next, MIN_HEIGHT_PX));
  }, []);

  function onLoad() {
    const doc = iframeRef.current?.contentDocument;
    if (!doc) return;
    for (const link of doc.querySelectorAll("a[href]")) {
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    }
    doc.addEventListener("load", fit, true); // images that arrive late
    fit();
  }

  // A narrower or wider pane rewraps the text. Only the width is watched: watching the height would chase our own changes.
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe || typeof ResizeObserver === "undefined") return;
    let width = iframe.clientWidth;
    const observer = new ResizeObserver(() => {
      if (iframe.clientWidth === width) return;
      width = iframe.clientWidth;
      fit();
    });
    observer.observe(iframe);
    return () => observer.disconnect();
  }, [fit]);

  // Opening a thread lands at its bottom while the frame is still small. "nearest" then shows a long email from its first line, and does
  // nothing when a short one is already in view.
  useEffect(() => {
    if (!reveal || revealed.current || height === MIN_HEIGHT_PX) return;
    revealed.current = true;
    const iframe = iframeRef.current;
    (iframe?.closest("[data-email-card]") ?? iframe)?.scrollIntoView({ block: "nearest" });
  }, [reveal, height]);

  return (
    <iframe
      ref={iframeRef}
      srcDoc={sanitized}
      onLoad={onLoad}
      sandbox={EMAIL_SANDBOX}
      title="Email content"
      className="w-full rounded-lg border border-border/60 bg-white"
      style={{ height }}
    />
  );
}
