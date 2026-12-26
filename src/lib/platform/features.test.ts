import { describe, expect, it } from "vitest";

import {
  DEFAULT_OFF_FEATURES,
  DEFAULT_PLATFORM,
  PLATFORM_FEATURES,
  applyFeatureFlags,
  isFeatureEnabled,
  limitFor,
  parsePlatformRow,
} from "./features";

describe("parsePlatformRow", () => {
  it("reads a full row", () => {
    expect(
      parsePlatformRow({
        status: "suspended",
        plan: "pro",
        limits: { seats: 10 },
        features: { incidents: false },
        suspended_reason: "unpaid",
        deletion_due_at: "2026-11-03T00:00:00Z",
      }),
    ).toEqual({
      status: "suspended",
      plan: "pro",
      limits: { seats: 10 },
      features: { incidents: false },
      suspendedReason: "unpaid",
      deletionDueAt: "2026-11-03T00:00:00Z",
      // null, not the default: this workspace has a row and has not finished onboarding
      onboardingCompletedAt: null,
    });
  });

  it("reads anything missing or malformed as the permissive default", () => {
    expect(parsePlatformRow(null)).toEqual(DEFAULT_PLATFORM);
    expect(parsePlatformRow(undefined)).toEqual(DEFAULT_PLATFORM);
    expect(parsePlatformRow("nope")).toEqual(DEFAULT_PLATFORM);
    const p = parsePlatformRow({
      status: "weird",
      plan: "",
      limits: { seats: "ten", other: -1, ok: 3 },
      features: { incidents: "no", flag: true },
    });
    expect(p.status).toBe("active");
    expect(p.plan).toBe("standard");
    expect(p.limits).toEqual({ ok: 3 });
    expect(p.features).toEqual({ flag: true });
  });
});

describe("isFeatureEnabled / limitFor", () => {
  it("is enabled unless explicitly false, and for a missing platform row", () => {
    expect(isFeatureEnabled(null, "incidents")).toBe(true);
    expect(isFeatureEnabled(DEFAULT_PLATFORM, "incidents")).toBe(true);
    expect(isFeatureEnabled(parsePlatformRow({ features: { incidents: true } }), "incidents")).toBe(true);
    expect(isFeatureEnabled(parsePlatformRow({ features: { incidents: false } }), "incidents")).toBe(false);
  });

  it("reports a limit only when one is set", () => {
    expect(limitFor(DEFAULT_PLATFORM, "seats")).toBeNull();
    expect(limitFor(parsePlatformRow({ limits: { seats: 5 } }), "seats")).toBe(5);
    expect(limitFor(null, "seats")).toBeNull();
  });
});

describe("applyFeatureFlags", () => {
  const caps = new Set(["menu.inbox", "menu.incidents", "incidents.raise", "incidents.manage", "tickets.delete"]);

  it("returns the same set untouched when nothing is disabled", () => {
    expect(applyFeatureFlags(caps, DEFAULT_PLATFORM)).toBe(caps);
    expect(applyFeatureFlags(caps, null)).toBe(caps);
  });

  it("removes every incidents capability and nothing else when incidents is off", () => {
    const out = applyFeatureFlags(caps, parsePlatformRow({ features: { incidents: false } }));
    expect([...out].sort()).toEqual(["menu.inbox", "tickets.delete"]);
    // the input is not mutated
    expect(caps.has("incidents.raise")).toBe(true);
  });

  it("removes every jira capability and nothing else when jira is off", () => {
    const withJira = new Set(["menu.inbox", "tickets.delete", "jira.connect", "jira.link", "jira.share-comments", "incidents.raise"]);
    const out = applyFeatureFlags(withJira, parsePlatformRow({ features: { jira: false } }));
    expect([...out].sort()).toEqual(["incidents.raise", "menu.inbox", "tickets.delete"]);
  });

  it("removes menu.sign and every sign.* capability and nothing else when sign is off", () => {
    const withSign = new Set([
      "menu.inbox", "menu.sign", "sign.send", "sign.void", "sign.templates", "sign.settings", "sign.sign", "sign.reveal-sensitive", "tickets.delete", "settings.workspace",
    ]);
    const out = applyFeatureFlags(withSign, parsePlatformRow({ features: { sign: false } }));
    expect([...out].sort()).toEqual(["menu.inbox", "settings.workspace", "tickets.delete"]);
  });

  it("keeps Secure Sign when only the Merchant Registration add-on is off (it has no capability of its own)", () => {
    const withSign = new Set(["menu.sign", "sign.send", "tickets.delete"]);
    const out = applyFeatureFlags(withSign, parsePlatformRow({ features: { sign_merchant: false } }));
    expect([...out].sort()).toEqual(["menu.sign", "sign.send", "tickets.delete"]);
  });

  it("drops both modules together when both are off", () => {
    const both = new Set(["menu.incidents", "jira.link", "tickets.delete"]);
    const out = applyFeatureFlags(both, parsePlatformRow({ features: { incidents: false, jira: false } }));
    expect([...out]).toEqual(["tickets.delete"]);
  });
});

describe("kyc (KYC review, migration 182): off unless the operator says so", () => {
  const all = ["menu.inbox", "menu.kyc", "kyc.view", "kyc.reveal", "menu.sign", "sign.send", "tickets.delete"];

  it("is a feature the operator console offers", () => {
    expect(PLATFORM_FEATURES).toContain("kyc");
    expect(DEFAULT_OFF_FEATURES).toContain("kyc");
  });

  it("reads as OFF when the key is absent, the row is missing or the platform could not be read (unlike every other flag)", () => {
    expect(isFeatureEnabled(DEFAULT_PLATFORM, "kyc")).toBe(false);
    expect(isFeatureEnabled(null, "kyc")).toBe(false);
    expect(isFeatureEnabled(undefined, "kyc")).toBe(false);
    expect(isFeatureEnabled(parsePlatformRow({ features: {} }), "kyc")).toBe(false);
    expect(isFeatureEnabled(parsePlatformRow({ features: { kyc: false } }), "kyc")).toBe(false);
    expect(isFeatureEnabled(parsePlatformRow({ features: { kyc: "true" } }), "kyc")).toBe(false);
    expect(isFeatureEnabled(parsePlatformRow({ features: { kyc: true } }), "kyc")).toBe(true);
    // the other flags keep their permissive reading
    expect(isFeatureEnabled(null, "incidents")).toBe(true);
    expect(isFeatureEnabled(DEFAULT_PLATFORM, "sign")).toBe(true);
  });

  it("removes menu.kyc and every kyc.* capability, and nothing else, for a workspace with no kyc key", () => {
    const out = applyFeatureFlags(new Set(all), DEFAULT_PLATFORM);
    expect([...out].sort()).toEqual(["menu.inbox", "menu.sign", "sign.send", "tickets.delete"]);
    expect([...applyFeatureFlags(new Set(all), null)].sort()).toEqual(["menu.inbox", "menu.sign", "sign.send", "tickets.delete"]);
    expect([...applyFeatureFlags(new Set(all), parsePlatformRow({ features: { kyc: false } }))].sort()).toEqual(["menu.inbox", "menu.sign", "sign.send", "tickets.delete"]);
  });

  it("keeps them when the operator turned it on, and leaves the other modules alone", () => {
    const on = parsePlatformRow({ features: { kyc: true } });
    expect([...applyFeatureFlags(new Set(all), on)].sort()).toEqual([...all].sort());
    const signOff = parsePlatformRow({ features: { kyc: true, sign: false } });
    expect([...applyFeatureFlags(new Set(all), signOff)].sort()).toEqual(["kyc.reveal", "kyc.view", "menu.inbox", "menu.kyc", "tickets.delete"]);
  });

  it("returns the same set when nothing was removed", () => {
    const plain = new Set(["menu.inbox", "tickets.delete"]);
    expect(applyFeatureFlags(plain, DEFAULT_PLATFORM)).toBe(plain);
    expect(applyFeatureFlags(plain, null)).toBe(plain);
  });
});

describe("compliance (Compliance requests, migration 183): off unless the operator says so", () => {
  const all = ["menu.inbox", "menu.compliance", "compliance.review", "compliance.approve", "compliance.reveal", "compliance.execute", "compliance.manage", "menu.kyc", "kyc.view", "tickets.delete"];

  it("is a feature the operator console offers, and reads as off when the key is absent, the row is missing or the platform could not be read", () => {
    expect(PLATFORM_FEATURES).toContain("compliance");
    expect(DEFAULT_OFF_FEATURES).toContain("compliance");
    expect(isFeatureEnabled(DEFAULT_PLATFORM, "compliance")).toBe(false);
    expect(isFeatureEnabled(null, "compliance")).toBe(false);
    expect(isFeatureEnabled(undefined, "compliance")).toBe(false);
    expect(isFeatureEnabled(parsePlatformRow({ features: { compliance: false } }), "compliance")).toBe(false);
    expect(isFeatureEnabled(parsePlatformRow({ features: { compliance: "true" } }), "compliance")).toBe(false);
    expect(isFeatureEnabled(parsePlatformRow({ features: { compliance: true } }), "compliance")).toBe(true);
  });

  it("removes menu.compliance and every compliance.* capability, and nothing else, while it is off", () => {
    const kept = ["menu.inbox", "menu.kyc", "kyc.view", "tickets.delete"];
    expect([...applyFeatureFlags(new Set(all), parsePlatformRow({ features: { kyc: true } }))].sort()).toEqual([...kept].sort());
    expect([...applyFeatureFlags(new Set(all), null)].sort()).toEqual(["menu.inbox", "tickets.delete"]);
  });

  it("keeps them when the operator turned it on, independently of the other modules", () => {
    const on = parsePlatformRow({ features: { compliance: true } });
    expect([...applyFeatureFlags(new Set(all), on)].sort()).toEqual(["menu.compliance", "compliance.review", "compliance.approve", "compliance.reveal", "compliance.execute", "compliance.manage", "menu.inbox", "tickets.delete"].sort());
    const both = parsePlatformRow({ features: { compliance: true, kyc: true } });
    expect([...applyFeatureFlags(new Set(all), both)].sort()).toEqual([...all].sort());
  });
});
