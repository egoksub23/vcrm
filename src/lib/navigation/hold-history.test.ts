import { describe, expect, it, vi } from "vitest";

import { leavingTo, listenBeforeRouter, watchHistory } from "./hold-history";

const HERE = "https://halo.test/settings?tab=ticket-form";

describe("leavingTo", () => {
  it("names another page, and another Settings section", () => {
    expect(leavingTo("/tickets", HERE)).toBe("/tickets");
    expect(leavingTo("/settings", HERE)).toBe("/settings");
    expect(leavingTo("/settings?tab=team#top", HERE)).toBe("/settings?tab=team#top");
  });

  it("lets through the page you are on, and other sites", () => {
    expect(leavingTo("/settings?tab=ticket-form", HERE)).toBeNull();
    expect(leavingTo("#fields", HERE)).toBeNull();
    expect(leavingTo("https://example.test/tickets", HERE)).toBeNull();
    expect(leavingTo("mailto:a@example.test", HERE)).toBeNull();
  });
});

/** A tab's history: `go` moves and tells the page, as a browser does. */
function fakeTab(urls: string[], start: number, hasNavigation = true) {
  let at = start;
  const entries = urls.map((url, index) => ({ key: `k${index}`, index, url }));
  const events = new EventTarget();
  return {
    get at() { return at; },
    location: { get href() { return entries[at].url; } },
    navigation: hasNavigation ? { get currentEntry() { return entries[at]; }, entries: () => entries } : undefined,
    history: {
      go: vi.fn((steps: number) => {
        at += steps;
        events.dispatchEvent(new Event("popstate"));
      }),
    },
    addEventListener: events.addEventListener.bind(events),
  };
}

describe("watchHistory", () => {
  const PAGES = ["https://halo.test/dashboard", "https://halo.test/inbox", HERE, "https://halo.test/tickets"];

  function setUp(urls = PAGES, hasNavigation = true) {
    const tab = fakeTab(urls, 2, hasNavigation);
    // As in the app: the router is listening long before there is anything to lose.
    listenBeforeRouter(tab);
    const router = vi.fn();
    tab.addEventListener("popstate", router);
    const onLeave = vi.fn();
    const stop = watchHistory(tab, onLeave);
    return { tab, onLeave, stop, router };
  }

  it.each([
    ["Back", -1],
    ["Back two pages", -2],
    ["Forward", 1],
  ])("holds %s, returns to the page and says how far it was going", (_name, steps) => {
    const { tab, onLeave, router } = setUp();
    tab.history.go(steps);
    expect(tab.at).toBe(2);
    expect(onLeave.mock.calls).toEqual([[steps]]);
    expect(router).not.toHaveBeenCalled();
  });

  it("holds Back every time, not only the first", () => {
    const { tab, onLeave } = setUp();
    tab.history.go(-1);
    tab.history.go(-1);
    expect(tab.at).toBe(2);
    expect(onLeave).toHaveBeenCalledTimes(2);
  });

  it("lets Back through once it stops watching", () => {
    const { tab, onLeave, stop, router } = setUp();
    stop();
    tab.history.go(-1);
    expect(tab.at).toBe(1);
    expect(onLeave).not.toHaveBeenCalled();
    expect(router).toHaveBeenCalledTimes(1);
  });

  it("lets Back through when it stays on the same page", () => {
    const { tab, onLeave, router } = setUp([PAGES[0], HERE, `${HERE}#fields`]);
    tab.history.go(-1);
    expect(tab.at).toBe(1);
    expect(onLeave).not.toHaveBeenCalled();
    expect(router).toHaveBeenCalledTimes(1);
  });

  it("leaves Back alone in a browser that cannot say where it is", () => {
    const { tab, onLeave } = setUp(PAGES, false);
    tab.history.go(-1);
    expect(tab.at).toBe(1);
    expect(onLeave).not.toHaveBeenCalled();
  });
});
