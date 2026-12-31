import { describe, expect, it } from "vitest";

import { readMigration } from "@/lib/testing/read-migration";

import { CAPABILITIES, DEFAULT_CAPABILITIES } from "./capabilities";
import { ACCOUNT_ROLES } from "./roles";

// Migration 079 seeds `capability_catalogue` and `role_capability_defaults`
// from the TypeScript catalogue; later migrations add capabilities the
// same way (082 adds `audit.view`, 084 adds the approvals capabilities and
// moves tags.manage / snippets.manage to the database tier, 085 adds the three
// Jira capabilities, 086 adds sla.configure, 088 flips 21 capabilities to the
// database tier and lowers their grant floor to agent, 098 adds
// menu.sembang, 111 adds sembang.manage). This test parses the seeds out of
// the migration text and fails if the SQL mirror and the TS source of truth
// ever disagree (someone edited one without the other). Migrations that
// add capabilities are listed in order.

const migrationFiles = [
  "079_role_capabilities.sql",
  "082_audit_trail.sql",
  "084_approvals.sql",
  "085_jira_link.sql",
  "086_ticket_sla.sql",
  "088_access_control_phase5.sql",
  "098_sembang_p0.sql",
  "111_sembang_manage_capability.sql",
  "116_incident_reporting.sql",
  "157_sign_foundation.sql",
  "176_sign_private_reveal_copy_prefix.sql",
  "182_kyc_review.sql",
  "183_compliance_requests.sql",
  "184_compliance_intake.sql",
  "188_kyc_decisions.sql",
  "198_secure_share.sql",
  "208_incident_roles_contacts.sql",
  "251_share_capability_seed.sql",
  "266_reviewer_visibility.sql",
];

const migrationTexts = migrationFiles.map((f) => readMigration(f));
const migration = migrationTexts[0];

function seedRows(insertHeader: string): string[][] {
  const rows: string[][] = [];
  for (const text of migrationTexts) {
    const start = text.indexOf(insertHeader);
    if (start < 0) continue;
    const end = text.indexOf(";", start);
    const body = text.slice(start, end);
    for (const m of body.matchAll(/\(\s*('[^']*'(?:\s*,\s*'[^']*')*)\s*\)/g)) {
      rows.push([...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1]));
    }
  }
  expect(rows.length, `seed for ${insertHeader} not found`).toBeGreaterThan(0);
  return rows;
}

describe("migrations 079 + 082 + 084 + 088 mirror the TS catalogue", () => {
  it("seeds the catalogue with the same keys, min grant role and tier", () => {
    const rows = seedRows(
      "INSERT INTO public.capability_catalogue (capability, min_grant_role, enforced_by) VALUES",
    );
    const sql = new Map(rows.map(([cap, min, tier]) => [cap, { min, tier }]));
    expect(sql.size).toBe(CAPABILITIES.length);
    for (const c of CAPABILITIES) {
      expect(sql.get(c.key), c.key).toEqual({
        min: c.minGrantRole,
        tier: c.enforcedBy,
      });
    }
  });

  it("seeds the defaults with exactly the TS default sets", () => {
    const rows = seedRows(
      "INSERT INTO public.role_capability_defaults (role, capability) VALUES",
    );
    const byRole = new Map<string, Set<string>>();
    for (const [role, cap] of rows) {
      if (!byRole.has(role)) byRole.set(role, new Set());
      byRole.get(role)!.add(cap);
    }
    // Defaults a later migration took away again (251: menu.agents from agent and viewer).
    let removed = 0;
    for (const m of migrationTexts.join("\n").matchAll(
      /DELETE FROM public\.role_capability_defaults WHERE capability = '([^']+)' AND role IN \(([^)]*)\);/g,
    )) {
      for (const r of m[2].matchAll(/'([^']+)'/g)) if (byRole.get(r[1])?.delete(m[1])) removed++;
    }
    for (const role of ACCOUNT_ROLES) {
      expect([...(byRole.get(role) ?? [])].sort(), role).toEqual(
        [...DEFAULT_CAPABILITIES[role]].sort(),
      );
    }
    expect(rows.length - removed).toBe(
      ACCOUNT_ROLES.reduce((n, r) => n + DEFAULT_CAPABILITIES[r].size, 0),
    );
  });

  it("only moves the database-tier policies to has_capability", () => {
    // Every capability marked 'database' in TS must actually be used by
    // has_capability() in the migration (RLS policy or RPC).
    const seedStart = migration.indexOf("-- Seed: catalogue + defaults");
    const seedEnd = migration.indexOf("-- RLS on the new tables");
    expect(seedStart).toBeGreaterThan(-1);
    expect(seedEnd).toBeGreaterThan(seedStart);
    const withoutSeed = migration.slice(0, seedStart) + migration.slice(seedEnd);
    // Later migrations: drop their seed INSERTs, keep policies/functions.
    const laterWithoutSeed = migrationTexts
      .slice(1)
      .join("\n")
      .replace(/INSERT INTO public\.(capability_catalogue|role_capability_defaults)[^;]*;/g, "");
    for (const c of CAPABILITIES.filter((x) => x.enforcedBy === "database")) {
      expect(
        withoutSeed.includes(`'${c.key}'`) || laterWithoutSeed.includes(`'${c.key}'`),
        `${c.key} is marked database-enforced but no migration checks it`,
      ).toBe(true);
    }
  });
});
