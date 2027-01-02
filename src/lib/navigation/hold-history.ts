/** Where a click goes inside Halo, or null when it does not leave this page. */
export function leavingTo(href: string, current: string): string | null {
  const from = new URL(current);
  const to = new URL(href, from);
  if (to.origin !== from.origin) return null;
  if (to.pathname === from.pathname && to.search === from.search) return null;
  return to.pathname + to.search + to.hash;
}

interface Entry {
  key: string;
  index: number;
}

/** The parts of `window` that going back and forward needs. */
interface HistoryWindow extends Pick<EventTarget, "addEventListener"> {
  location: { href: string };
  history: { go(steps: number): void };
  navigation?: { currentEntry: Entry | null; entries(): Entry[] };
}

let hold: ((e: Event) => void) | null = null;

/**
 * Listen for Back and Forward ahead of the Next.js router. Chrome calls the
 * listeners on `window` in the order they were added, whatever `capture` says,
 * so this has to run before the router starts (`instrumentation-client.ts`);
 * any later and the router has already swapped the page.
 */
export function listenBeforeRouter(win: HistoryWindow) {
  win.addEventListener("popstate", (e) => hold?.(e));
}

/**
 * Hold Back and Forward until the returned function is called. They cannot be
 * cancelled, only undone: by the time we hear of it the address has changed,
 * so go straight back to where we were and tell `onLeave` how many steps were
 * asked for. Needs the Navigation API to know the direction; a browser without
 * it is left alone, since a wrong guess would show one page under another's
 * address.
 */
export function watchHistory(win: HistoryWindow, onLeave: (steps: number) => void): () => void {
  const home = { key: win.navigation?.currentEntry?.key, href: win.location.href };
  const mine = (e: Event) => {
    const now = win.navigation?.currentEntry;
    const at = win.navigation?.entries().find((entry) => entry.key === home.key);
    if (!now || !at) return;
    const steps = now.index - at.index;
    if (steps === 0) {
      // Our own return. The router never saw us go.
      e.stopImmediatePropagation();
      return;
    }
    if (!leavingTo(win.location.href, home.href)) {
      home.key = now.key;
      home.href = win.location.href;
      return;
    }
    e.stopImmediatePropagation();
    win.history.go(-steps);
    onLeave(steps);
  };
  hold = mine;
  return () => {
    if (hold === mine) hold = null;
  };
}
