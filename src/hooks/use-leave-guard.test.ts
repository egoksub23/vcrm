import { describe, expect, it } from "vitest";

import { leavingTo } from "./use-leave-guard";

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
