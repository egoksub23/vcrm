import { describe, expect, it } from "vitest";

import {
  SECTION_META,
  SETTINGS_SECTIONS,
  canSeeSection,
  resolveSection,
  resolveSlaView,
  resolveTeamView,
  visibleSections,
} from "./settings-sections";

const holds = (...caps: string[]) => (c: string) => caps.includes(c);

describe("settings sections and capabilities", () => {
  it("shows Backups to platform operators only, whatever a workspace role holds", () => {
    expect(resolveSection("backups")).toBe("backups");
    const everything = () => true;
    expect(canSeeSection("backups", everything)).toBe(false);
    expect(canSeeSection("backups", holds(), true)).toBe(true);
    expect(visibleSections(everything)).not.toContain("backups");
    expect(visibleSections(everything, true)).toContain("backups");
  });

  it("registers Roles & permissions in the workspace group after Team", () => {
    expect(SECTION_META.roles.group).toBe("workspace");
    expect(SECTION_META.roles.label).toBe("Roles & permissions");
    const order = [...SETTINGS_SECTIONS];
    expect(order.indexOf("roles")).toBeGreaterThan(order.indexOf("team"));
  });

  it("resolves ?tab=roles to the roles section", () => {
    expect(resolveSection("roles")).toBe("roles");
  });

  it("registers the Audit log in the workspace group behind audit.view", () => {
    expect(SECTION_META.audit.group).toBe("workspace");
    expect(SECTION_META.audit.capability).toBe("audit.view");
    expect(resolveSection("audit")).toBe("audit");
    expect(canSeeSection("audit", holds())).toBe(false);
    expect(canSeeSection("audit", holds("audit.view"))).toBe(true);
  });

  it("registers Approvals in the workspace group behind approvals.review", () => {
    expect(SECTION_META.approvals.group).toBe("workspace");
    expect(SECTION_META.approvals.capability).toBe("approvals.review");
    expect(resolveSection("approvals")).toBe("approvals");
    expect(canSeeSection("approvals", holds())).toBe(false);
    expect(canSeeSection("approvals", holds("approvals.review"))).toBe(true);
    const order = [...SETTINGS_SECTIONS];
    expect(order.indexOf("approvals")).toBeGreaterThan(order.indexOf("roles"));
  });

  it("registers Integrations in the workspace group behind jira.connect", () => {
    expect(SECTION_META.integrations.group).toBe("workspace");
    expect(SECTION_META.integrations.capability).toBe("jira.connect");
    expect(resolveSection("integrations")).toBe("integrations");
    expect(canSeeSection("integrations", holds())).toBe(false);
    expect(canSeeSection("integrations", holds("jira.connect"))).toBe(true);
    // Agents hold jira.link but not jira.connect, so they never see the section.
    expect(canSeeSection("integrations", holds("jira.link"))).toBe(false);
  });

  it("registers SLA & business hours in the workspace group behind sla.configure", () => {
    expect(SECTION_META.sla.group).toBe("workspace");
    expect(SECTION_META.sla.capability).toBe("sla.configure");
    expect(resolveSection("sla")).toBe("sla");
    expect(canSeeSection("sla", holds())).toBe(false);
    expect(canSeeSection("sla", holds("sla.configure"))).toBe(true);
    // Response time is a tab of this section now: old links open it there.
    expect(resolveSection("response-time")).toBe("sla");
    expect(resolveSlaView("response-time", null)).toBe("response-time");
  });

  it("registers Incidents in the workspace group behind incidents.manage", () => {
    expect(SECTION_META.incidents.group).toBe("workspace");
    expect(SECTION_META.incidents.capability).toBe("incidents.manage");
    expect(resolveSection("incidents")).toBe("incidents");
    expect(canSeeSection("incidents", holds())).toBe(false);
    expect(canSeeSection("incidents", holds("incidents.manage"))).toBe(true);
  });

  it("hides roles without roles.manage and api without api.manage", () => {
    expect(canSeeSection("roles", holds())).toBe(false);
    expect(canSeeSection("api", holds())).toBe(false);
    expect(canSeeSection("roles", holds("roles.manage"))).toBe(true);
    expect(canSeeSection("api", holds("api.manage"))).toBe(true);
  });

  it("hides Halo AI without ai.configure", () => {
    expect(canSeeSection("ai", holds())).toBe(false);
    expect(canSeeSection("ai", holds("ai.use"))).toBe(false);
    expect(canSeeSection("ai", holds("ai.configure"))).toBe(true);
  });

  it("keeps every other section visible to anyone who can open Settings", () => {
    const rest = SETTINGS_SECTIONS.filter(
      (s) =>
        s !== "roles" &&
        s !== "api" &&
        s !== "audit" &&
        s !== "approvals" &&
        s !== "integrations" &&
        s !== "sla" &&
        s !== "incidents" &&
        s !== "sign" &&
        s !== "compliance" &&
        s !== "workspace" &&
        s !== "ai" &&
        s !== "backups",
    );
    for (const s of rest) expect(canSeeSection(s, holds())).toBe(true);
    expect(visibleSections(holds())).toEqual(rest);
  });

  it("shows everything to a platform operator who holds all the gating capabilities", () => {
    expect(
      visibleSections(
        holds("roles.manage", "api.manage", "audit.view", "approvals.review", "jira.connect", "sla.configure", "incidents.manage", "sign.settings", "compliance.manage", "settings.workspace", "ai.configure"),
        true,
      ),
    ).toEqual([
      ...SETTINGS_SECTIONS,
    ]);
  });
});

describe("the Compliance section (migration 183)", () => {
  it("sits in the workspace group behind compliance.manage, right after Secure Sign", () => {
    expect(SECTION_META.compliance.group).toBe("workspace");
    expect(SECTION_META.compliance.capability).toBe("compliance.manage");
    expect(resolveSection("compliance")).toBe("compliance");
    expect(canSeeSection("compliance", holds())).toBe(false);
    expect(canSeeSection("compliance", holds("compliance.manage"))).toBe(true);
    // the other compliance permissions never show it
    expect(canSeeSection("compliance", holds("menu.compliance", "compliance.review", "compliance.approve"))).toBe(false);
    const order = [...SETTINGS_SECTIONS];
    expect(order.indexOf("compliance")).toBe(order.indexOf("sign") + 1);
  });
});

describe("the Workspace section (migration 133)", () => {
  it("sits in the workspace group behind settings.workspace", () => {
    expect(SECTION_META.workspace.group).toBe("workspace");
    expect(SECTION_META.workspace.capability).toBe("settings.workspace");
    expect(resolveSection("workspace")).toBe("workspace");
    expect(canSeeSection("workspace", holds())).toBe(false);
    expect(canSeeSection("workspace", holds("settings.workspace"))).toBe(true);
  });
});

describe("the merged Team section", () => {
  it("is one section in the workspace group, visible to everyone in Settings", () => {
    expect(SETTINGS_SECTIONS).toContain("team");
    expect(SETTINGS_SECTIONS).not.toContain("members");
    expect(SETTINGS_SECTIONS).not.toContain("teams");
    expect(SECTION_META.team.group).toBe("workspace");
    expect(SECTION_META.team.capability).toBeUndefined();
    expect(canSeeSection("team", holds())).toBe(true);
  });

  it("keeps the old ?tab=members and ?tab=teams links landing on it", () => {
    expect(resolveSection("team")).toBe("team");
    expect(resolveSection("members")).toBe("team");
    expect(resolveSection("teams")).toBe("team");
  });

  it("opens the view the link asked for, ?view= first", () => {
    expect(resolveTeamView("team", "teams")).toBe("teams");
    expect(resolveTeamView("team", "members")).toBe("members");
    expect(resolveTeamView("teams", null)).toBe("teams");
    expect(resolveTeamView("members", null)).toBe("members");
    expect(resolveTeamView("team", null)).toBe("members");
    expect(resolveTeamView("teams", "members")).toBe("members");
  });

  it("ignores a ?view= meant for another section", () => {
    expect(resolveTeamView("team", "templates")).toBe("members");
    expect(resolveTeamView("teams", "templates")).toBe("teams");
    expect(resolveTeamView(null, null)).toBe("members");
  });

  it("registers Secure Sign in the workspace group behind sign.settings, so the operator's switch hides it", () => {
    expect(SECTION_META.sign.group).toBe("workspace");
    expect(SECTION_META.sign.capability).toBe("sign.settings");
    expect(resolveSection("sign")).toBe("sign");
    expect(canSeeSection("sign", holds())).toBe(false);
    expect(canSeeSection("sign", holds("menu.sign"))).toBe(false);
    expect(canSeeSection("sign", holds("sign.settings"))).toBe(true);
    expect(visibleSections(holds())).not.toContain("sign");
    expect(visibleSections(holds("sign.settings"))).toContain("sign");
  });
});

