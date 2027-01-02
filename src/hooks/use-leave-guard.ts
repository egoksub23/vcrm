"use client";

import { useEffect, useRef } from "react";

import { leavingTo, watchHistory } from "@/lib/navigation/hold-history";

/**
 * While `active`, hold back anything that would lose unsaved changes. A reload
 * or closed tab gets the browser's own question. The browser says nothing when
 * only the page inside the app changes, so those are stopped and handed to
 * `onLeave`: a link, or a button that names its page in `data-href`, as its
 * address, and Back or Forward as the number of steps for `history.go`.
 */
export function useLeaveGuard(active: boolean, onLeave: (to: string | number) => void) {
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
    const unwatch = watchHistory(window, (steps) => leave.current(steps));
    return () => {
      unwatch();
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", click, true);
    };
  }, [active]);
}
