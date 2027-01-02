"use client";

import { useEffect, useRef } from "react";

/** Where a click goes inside Halo, or null when it does not leave this page. */
export function leavingTo(href: string, current: string): string | null {
  const from = new URL(current);
  const to = new URL(href, from);
  if (to.origin !== from.origin) return null;
  if (to.pathname === from.pathname && to.search === from.search) return null;
  return to.pathname + to.search + to.hash;
}

/**
 * While `active`, hold back anything that would lose unsaved changes. A reload
 * or closed tab gets the browser's own question. A link, or a button that
 * names its page in `data-href`, is stopped and handed to `onLeave`, since the
 * browser says nothing when only the page inside the app changes. The
 * browser's Back button is not covered.
 */
export function useLeaveGuard(active: boolean, onLeave: (href: string) => void) {
  const leave = useRef(onLeave);
  useEffect(() => {
    leave.current = onLeave;
  });

  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    const click = (e: MouseEvent) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      const el = e.target instanceof Element ? e.target.closest("a[href], [data-href]") : null;
      if (!el || el.hasAttribute("download")) return;
      const target = el.getAttribute("target");
      if (target && target !== "_self") return;
      const to = leavingTo(el.getAttribute("href") ?? el.getAttribute("data-href") ?? "", window.location.href);
      if (!to) return;
      e.preventDefault();
      e.stopPropagation();
      leave.current(to);
    };
    window.addEventListener("beforeunload", warn);
    // Capture, so this runs before the link's own handler.
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", click, true);
    };
  }, [active]);
}
