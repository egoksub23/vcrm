import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The Incidents section keeps its pages in a column of its own (like Sembang), not under its row in the main menu.

const state = { capabilities: new Set<string>(), capabilitiesLoading: false, pathname: "/incidents" };

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ capabilities: state.capabilities, capabilitiesLoading: state.capabilitiesLoading }),
}));

vi.mock("next/navigation", () => ({ usePathname: () => state.pathname }));

import { IncidentsNav } from "./incidents-nav";

const messages = JSON.parse(readFileSync(join(process.cwd(), "messages", "en.json"), "utf8"));

const render = () =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <IncidentsNav />
    </NextIntlClientProvider>,
  );

const links = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
const current = (html: string) => [...html.matchAll(/<a[^>]*aria-current="page"[^>]*>/g)].map((m) => /href="([^"]+)"/.exec(m[0])?.[1]);

describe("the Incidents column", () => {
  beforeEach(() => {
    state.capabilities = new Set(["menu.incidents"]);
    state.capabilitiesLoading = false;
    state.pathname = "/incidents";
  });

  it("lists only the pages the person may open, with no Setup heading for someone who cannot configure", () => {
    const html = render();
    expect(links(html)).toEqual(["/incidents", "/incidents/tasks"]);
    expect(html).not.toContain(messages.Sidebar.incidentsSetup);
  });

  it("adds Reports and the Setup pages for an administrator, and marks the page they are on", () => {
    state.capabilities = new Set(["menu.incidents", "incidents.manage", "incidents.configure"]);
    state.pathname = "/incidents/setup/roles";
    const html = render();
    expect(links(html)).toContain("/incidents/reports");
    expect(links(html)).toContain("/incidents/setup/roles");
    expect(html).toContain(messages.Sidebar.incidentsSetup);
    expect(current(html)).toEqual(["/incidents/setup/roles"]);
  });

  it("lists nothing while permissions are still loading", () => {
    state.capabilitiesLoading = true;
    expect(links(render())).toEqual([]);
  });

  it("is hidden when printing an incident record", () => {
    expect(render()).toMatch(/<nav[^>]*class="[^"]*print:hidden/);
  });

  it("is no longer drawn under the Incidents row in the main menu", () => {
    const sidebar = readFileSync(join(process.cwd(), "src/components/layout/sidebar.tsx"), "utf8");
    expect(sidebar).not.toContain("NavChildren");
    expect(sidebar).not.toContain("item.children");
  });
});
