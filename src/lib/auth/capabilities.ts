// ============================================================
// Capability catalogue and resolution — pure, unit-testable, no I/O.
//
// A capability is one named thing a person may do or see. Each role
// has a set of them: the built-in default below, plus whatever an
// Owner/Admin has switched on or off for that role (stored as sparse
// overrides in `role_capabilities`, migration 079).
//
// The catalogue is mirrored in SQL by migration 079 (+ `audit.view` in 082,
// + the approvals capabilities in 084, + the Jira ones in 085, + `sla.configure`
// in 086; migration 088 flips the tier and lowers the grant floor of every
// capability that guards a table)
// (`capability_catalogue` + `role_capability_defaults`); a test
// (`capabilities-sql.test.ts`) fails if the two disagree, and
// `capability-parity.test.ts` proves the defaults equal the role
// floor every converted route/policy enforced before this feature.
//
// Keys are stable identifiers, never rename one. Every key needs an
// i18n label + description under `Permissions.cap.<i18nId>` (see
// `capabilityI18nId`).
//
// Enforcement tiers (be honest, the screen shows them):
//   - 'database': the rule also lives in Postgres (an RLS policy or a
//     SECURITY DEFINER RPC calls `has_capability()` /
//     `capability_account_ids()`), so it cannot be bypassed by calling the
//     database with the user's own login. Since migration 088 this is every
//     capability that guards data in a table.
//   - 'app': enforced by API routes (`requireCapability`) and by the
//     screens only, because there is no table for the database to guard:
//     menus and `reports.view` (they show or hide pages; the data behind them
//     is protected by the action capabilities and the read policies),
//     `ai.use` (the action is a call to the AI provider, made by the server),
//     `contacts.merge` (a service-role function, no client path) and the
//     `jira.*` capabilities (server-side only, the Jira tables have no client
//     write policy).
//
// `minGrantRole` is the lowest role that can technically be given the
// capability: a viewer never holds a write capability, and below the
// database's own rank checks (member and role changes need the admin rank
// inside the RPC) a switch would appear to work while the database still
// refused it. Since 088 the write capabilities guarding tables are
// grantable down to Agent (the policies test the capability, not a role
// floor). The database function `set_role_capabilities` enforces the same
// value (column `capability_catalogue.min_grant_role`).
// ============================================================

import { ACCOUNT_ROLES, roleRank, type AccountRole } from "./roles";

export type CapabilityGroup =
  | "menus"
  | "inbox"
  | "contacts"
  | "automation"
  | "tickets"
  | "tags"
  | "knowledge"
  | "sembang"
  | "incidents"
  | "sign"
  | "kyc"
  | "compliance"
  | "ai"
  | "channels"
  | "workspace"
  | "people";

/** Display order of groups on the Roles & permissions screen. */
export const CAPABILITY_GROUPS: readonly CapabilityGroup[] = [
  "menus",
  "inbox",
  "contacts",
  "automation",
  "tickets",
  "tags",
  "knowledge",
  "sembang",
  "incidents",
  "sign",
  "kyc",
  "compliance",
  "ai",
  "channels",
  "workspace",
  "people",
] as const;

export type EnforcedBy = "database" | "app";

export interface CapabilityDef {
  /** Stable dotted key, e.g. `tags.manage`. Also the DB primary key. */
  key: string;
  group: CapabilityGroup;
  /** Roles that have it out of the box. Owner is always included. */
  defaultRoles: readonly AccountRole[];
  enforcedBy: EnforcedBy;
  /** Lowest role that can be granted this capability (see header). */
  minGrantRole: AccountRole;
  /** True when the capability only shows/hides UI or reads data. */
  readOnly?: boolean;
}

/** Roles at or above `min`, lowest first. */
function from(min: AccountRole): readonly AccountRole[] {
  return ACCOUNT_ROLES.filter((r) => roleRank(r) >= roleRank(min));
}

const ALL = from("viewer");
const AGENT_UP = from("agent");
const ADMIN_UP = from("admin");

const def = (
  key: string,
  group: CapabilityGroup,
  defaultRoles: readonly AccountRole[],
  minGrantRole: AccountRole,
  enforcedBy: EnforcedBy = "app",
  readOnly = false,
): CapabilityDef => ({ key, group, defaultRoles, enforcedBy, minGrantRole, readOnly });

const menu = (name: string): CapabilityDef =>
  def(`menu.${name}`, "menus", ALL, "viewer", "app", true);

export const MENU_CAPABILITIES = [
  "menu.dashboard",
  "menu.inbox",
  "menu.notifications",
  "menu.contacts",
  "menu.pipelines",
  "menu.broadcasts",
  "menu.tickets",
  "menu.automations",
  "menu.flows",
  "menu.knowledge",
  "menu.agents",
  "menu.reports",
  "menu.settings",
  // Incident Reporting lives next to Sembang, below Settings — internal
  // and specific to incident reporting, open to every role (anyone can
  // raise an incident); visibility of individual incidents is enforced
  // separately by incidents.raise/incidents.manage (database tier).
  "menu.incidents",
  // Doc Sign (electronic signing). Like Sembang it is a real database-tier gate, not plain
  // nav access: contracts are not for every role, so the policies of every sign_* table read
  // it through has_capability() (migration 157). Default Owner, Admin and Agent.
  "menu.sign",
  // KYC review (migration 182): the staff screen over the ID verification back end. Like menu.sembang
  // and menu.sign it is not plain nav access: the people it shows are children, so it is Owner and Admin
  // only until an admin grants it. App tier: the data is behind a server route, not a table the browser reads.
  "menu.kyc",
  // Compliance requests (migration 183): customer instructions that carry identity and bank details and a regulatory clock (account closure, withdrawal,
  // phone change). Owner and Admin only until an admin grants it (the owner defines Head of Compliance / Compliance Officer as custom roles). App tier:
  // the data is behind server routes; the table policies read it through has_capability(), but no browser writes.
  "menu.compliance",
  // Secure Share (migration 198): see the Shares page and send trackable share links. App tier: the share_links table is already guarded by share.send.
  "menu.share",
  // Not a real "menu" in the sense every other entry here is (see the
  // special-cased def() for it below, not the menu() helper) — it stays
  // in this array only so the CapabilityKey union and the PAGE_ACCESS
  // parity test pick it up the same way every menu item's page route
  // does. Sembang is deliberately account-membership-is-not-enough, so
  // its capability has to be a real 'database' tier gate, unlike every
  // other menu capability (see the comment above the CAPABILITIES array).
  "menu.sembang",
] as const;

/**
 * The catalogue. Order is display order within a group.
 *
 * Notes on the split / merge decisions made while mapping the real
 * routes and policies:
 *   - `contacts.edit` also covers deleting contacts and contact notes
 *     (RLS: agent) and applying tags to a contact (route: agent).
 *   - `conversations.manage` also covers personal inbox views (route:
 *     agent) and internal notes; shared views are `inbox.shared-views`.
 *   - `knowledge.draft` also covers importing, gap handling and the
 *     translate/mark-current routes on the caller's own drafts.
 *   - `channels.manage` covers every channel config + message templates
 *     and the sample-comment tool.
 *   - `ai.use` covers the Translate job; `ai.configure` its routing.
 */
export const CAPABILITIES: readonly CapabilityDef[] = [
  // Migration 088 (phase 5): every capability below that guards data is
  // 'database' tier and grantable down to Agent; the parity table in
  // capability-parity.test.ts pins each table's floor against the default.
  // ---- Menus (show/hide a sidebar item and block its page) ----
  ...MENU_CAPABILITIES.filter((k) => k !== "menu.sembang" && k !== "menu.sign" && k !== "menu.kyc" && k !== "menu.compliance" && k !== "menu.share" && k !== "menu.agents").map((k) =>
    menu(k.slice("menu.".length)),
  ),
  // AI Agents: admin-only tool, not for general agents or viewers.
  def("menu.agents", "menus", ADMIN_UP, "agent"),
  // Sembang (internal team chat) is the one "menu" capability that is
  // ALSO a real database-tier gate: the requirement is "admin + whoever
  // an admin has explicitly given access to", and plain account
  // membership (what every other menu.* capability relies on for its
  // RLS, since the data behind it has its own action capability) is not
  // enough on its own — a Sembang channel's own membership table only
  // decides which CHANNELS a person with access can see, not whether
  // they have Sembang access at all. So this key is checked via
  // has_capability() directly inside every sembang_* table's RLS
  // (migration 098), not just at the app/route layer. Default grant is
  // owner+admin; an admin can grant it down to Agent from the existing
  // Permissions screen — that IS the "given access" mechanism, no new
  // per-user grant table needed.
  def("menu.sembang", "menus", ADMIN_UP, "agent", "database"),
  // Doc Sign: see the section and read its documents, templates and audit trail (migration 157).
  def("menu.sign", "menus", AGENT_UP, "agent", "database"),
  // KYC review: see the menu item and the screen (migration 182). Owner and Admin by default, grantable down to Agent.
  def("menu.kyc", "menus", ADMIN_UP, "agent"),
  // Compliance requests: see the menu item and the area (migration 183). Owner and Admin by default, grantable down to Agent.
  def("menu.compliance", "menus", ADMIN_UP, "agent"),
  // Secure Share: see the Shares page. App tier (share_links is behind share.send, not menu.share). Default Agent and above.
  def("menu.share", "menus", AGENT_UP, "agent"),

  // ---- Inbox ----
  def("messages.send", "inbox", AGENT_UP, "agent", "database"),
  def("conversations.manage", "inbox", AGENT_UP, "agent", "database"),
  def("comments.moderate", "inbox", AGENT_UP, "agent", "database"),
  def("comments.delete", "inbox", ADMIN_UP, "agent", "database"),
  def("inbox.shared-views", "inbox", ADMIN_UP, "agent", "database"),

  // ---- Contacts and sales ----
  def("contacts.edit", "contacts", AGENT_UP, "agent", "database"),
  def("contacts.merge", "contacts", AGENT_UP, "agent"),
  def("deals.manage", "contacts", AGENT_UP, "agent", "database"),
  def("pipelines.configure", "contacts", ADMIN_UP, "agent", "database"),
  def("broadcasts.send", "contacts", AGENT_UP, "agent", "database"),

  // ---- Automation ----
  def("automations.manage", "automation", AGENT_UP, "agent", "database"),
  def("flows.manage", "automation", AGENT_UP, "agent", "database"),

  // ---- Tickets ----
  def("tickets.work", "tickets", AGENT_UP, "agent", "database"),
  def("tickets.delete", "tickets", ADMIN_UP, "agent", "database"),
  def("tickets.configure-form", "tickets", ADMIN_UP, "agent", "database"),
  // Migration 086: business-hour schedules and SLA policies. The three config
  // tables' write policies call has_capability(), the routes call
  // requireCapability. Reading the SLA state on a ticket is for every member.
  def("sla.configure", "tickets", ADMIN_UP, "agent", "database"),

  // ---- Tags, labels, snippets ----
  // Migration 084: the write policies of `tags` and `quick_replies` call
  // has_capability(), so a review step cannot be bypassed from the browser.
  def("tags.manage", "tags", ADMIN_UP, "agent", "database"),
  def("snippets.manage", "tags", AGENT_UP, "agent", "database"),
  // Propose and approve (migration 084). Without the direct `manage`
  // capability a change is recorded as pending; without either it is denied.
  def("tags.propose", "tags", AGENT_UP, "agent", "database"),
  def("snippets.propose", "tags", AGENT_UP, "agent", "database"),

  // ---- Knowledge ----
  def("knowledge.draft", "knowledge", AGENT_UP, "agent", "database"),
  def("knowledge.publish", "knowledge", ADMIN_UP, "agent", "database"),
  def("knowledge.manage", "knowledge", ADMIN_UP, "agent", "database"),

  // ---- Sembang ----
  // menu.sembang (above, in Menus) is plain access. This is the
  // separate "acts like an admin inside Sembang" capability: see into
  // and moderate every channel account-wide, including private ones,
  // without being a full CRM Admin. Migration 111.
  def("sembang.manage", "sembang", ADMIN_UP, "agent", "database"),

  // ---- Incidents (Security Incident Reporting System) ----
  // menu.incidents (above, in Menus) is plain nav access — open to every
  // role, since anyone can raise an incident. These two decide what
  // happens once inside: raise is open to everyone too (RLS enforces
  // reporter_id = auth.uid() on insert); manage (classify, assign,
  // escalate, close, log external notifications) defaults to Admin/Owner
  // and is grantable down to Agent — the Compliance Officer custom role
  // is built by granting this to an agent-tier custom role. Migration 116.
  def("incidents.raise", "incidents", ALL, "viewer", "database"),
  def("incidents.manage", "incidents", ADMIN_UP, "agent", "database"),

  // Incident platform (migration 208). configure = the one-time setup: roles and who holds them, notification rules, the form, compliance packs, the coach-portal key.
  // Database tier: it guards the incident_roles / incident_contacts / incident_rules tables. medical = clearances and the medical parts of a report (server routes).
  // export = registers and evidence packs (server routes). All three default to Owner and Admin and can be granted down to Agent.
  def("incidents.configure", "incidents", ADMIN_UP, "agent", "database"),
  def("incidents.medical", "incidents", ADMIN_UP, "agent"),
  def("incidents.export", "incidents", ADMIN_UP, "agent"),

  // ---- Doc Sign (electronic signing, migration 157) ----
  // menu.sign (above, in Menus) is the reading gate. send, templates and settings guard writes to
  // tables through RLS. void and sign act through server routes only: a sent document's status and
  // its signers are written by the service role, so there is no table for the database to guard.
  def("sign.send", "sign", AGENT_UP, "agent", "database"),
  def("sign.void", "sign", ADMIN_UP, "agent"),
  def("sign.templates", "sign", ADMIN_UP, "agent", "database"),
  def("sign.settings", "sign", ADMIN_UP, "agent", "database"),
  def("sign.sign", "sign", ADMIN_UP, "agent"),
  // Migration 176: "Reveal" on a sensitive answer (an ID number, a bank account) of a document. It used to need sign.send; now it is its own
  // switch, so a person can send documents without being able to read the numbers people entered. Server route only (the answers are read by
  // the service role), so app tier. Default: Owner and Admin. What the sealed PDF, the zip and the uploads show is a separate decision (F8).
  def("sign.reveal-sensitive", "sign", ADMIN_UP, "agent"),

  // ---- Secure Share (migration 198) ----
  // share.send: create and manage share links. Database tier: RLS on share_links checks has_capability(). Default: Agent and above.
  def("share.send", "sign", AGENT_UP, "agent", "database"),

  // ---- KYC review (migration 182) ----
  // menu.kyc (above, in Menus) opens the screen and may look a person up. These two decide what a reviewer can do with what the ID verification
  // back end holds about a child. All server routes (the back end is reached with a key that never leaves the server), so app tier.
  // view: open the stored ID image. reveal: read the masked values (ID number, date of birth, address ...) in full. Default: Owner and Admin.
  def("kyc.view", "kyc", ADMIN_UP, "agent"),
  def("kyc.reveal", "kyc", ADMIN_UP, "agent"),
  // Migration 188: approve or reject an ID check (the ID verification back end records it, and emails the parent on a rejection). Its own switch,
  // so a person can read and look without being able to decide. Server route only, so app tier. Default: Owner and Admin.
  def("kyc.decide", "kyc", ADMIN_UP, "agent"),

  // ---- Compliance requests (migration 183) ----
  // menu.compliance (above, in Menus) opens the area and lists the cases; each route then checks its own capability. All server routes (the service role
  // writes; the database re-checks the actor's capability inside its functions), so app tier. Default: Owner and Admin, nobody else.
  //   review   do the identity check and the review, add notes, recommend, assign, edit, close
  //   approve  the final sign-off (Head of Compliance), send back, pause the clock
  //   reveal   read the bank details and other sensitive answers in full
  //   execute  tick the operations checklist and complete the work
  //   manage   the request type definitions and their settings
  def("compliance.review", "compliance", ADMIN_UP, "agent"),
  def("compliance.approve", "compliance", ADMIN_UP, "agent"),
  def("compliance.reveal", "compliance", ADMIN_UP, "agent"),
  def("compliance.execute", "compliance", ADMIN_UP, "agent"),
  def("compliance.manage", "compliance", ADMIN_UP, "agent"),
  // Migration 184. Raise a request from an Inbox conversation or a ticket. It does NOT need menu.compliance: a person who only raises sees a status chip
  // and a short list of what they raised (reference, type, status), never the customer's data. Default: Owner and Admin; grantable down to Agent.
  def("compliance.raise", "compliance", ADMIN_UP, "agent"),

  // ---- AI ----
  def("ai.use", "ai", AGENT_UP, "agent"),
  def("ai.configure", "ai", ADMIN_UP, "agent", "database"),

  // ---- Channels and integrations ----
  def("channels.manage", "channels", ADMIN_UP, "agent", "database"),
  // Migrations 266 and 267. See every channel in Settings and the Inbox. Off: WhatsApp only; the other channels' routes refuse and the database hides their
  // conversations, messages and comments. Made for an outside reviewer.
  def("channels.view-all", "channels", ALL, "viewer", "app", true),
  def("api.manage", "channels", ADMIN_UP, "agent", "database"),
  // Migration 085 (Jira link). App-enforced: every /api/integrations/jira route
  // calls requireCapability. connect = connect / disconnect / settings;
  // link = create, link, unlink, transition, sync now; share-comments = "Share
  // with Jira" on a note. A Viewer can never hold them.
  def("jira.connect", "channels", ADMIN_UP, "admin"),
  def("jira.link", "channels", AGENT_UP, "agent"),
  def("jira.share-comments", "channels", AGENT_UP, "agent"),

  // ---- Workspace ----
  def("settings.workspace", "workspace", ADMIN_UP, "agent", "database"),
  def("reports.view", "workspace", ALL, "viewer", "app", true),
  // Migration 082: the audit log's RLS policy and its SECURITY DEFINER
  // readers call has_capability(..., 'audit.view').
  def("audit.view", "workspace", ADMIN_UP, "agent", "database", true),
  // Migration 084: the approvals RPCs (approvals_list, decide_proposal ...)
  // and the queue's routes check it.
  def("approvals.review", "workspace", ADMIN_UP, "agent", "database"),

  // ---- People ----
  // Migration 266. See the other people in the workspace. Off: the server returns only the caller's own record, so no colleague's name or email is sent.
  def("members.view", "people", ALL, "viewer", "app", true),
  def("members.invite", "people", ADMIN_UP, "agent", "database"),
  def("members.change-role", "people", ADMIN_UP, "admin", "database"),
  def("members.remove", "people", ADMIN_UP, "admin", "database"),
  def("teams.manage", "people", ADMIN_UP, "agent", "database"),
  def("roles.manage", "people", ADMIN_UP, "admin", "database"),
];

export type CapabilityKey = (typeof MENU_CAPABILITIES)[number] | (
  | "messages.send"
  | "conversations.manage"
  | "comments.moderate"
  | "comments.delete"
  | "inbox.shared-views"
  | "contacts.edit"
  | "contacts.merge"
  | "deals.manage"
  | "pipelines.configure"
  | "broadcasts.send"
  | "automations.manage"
  | "flows.manage"
  | "tickets.work"
  | "tickets.delete"
  | "tickets.configure-form"
  | "sla.configure"
  | "tags.manage"
  | "snippets.manage"
  | "tags.propose"
  | "snippets.propose"
  | "knowledge.draft"
  | "knowledge.publish"
  | "knowledge.manage"
  | "sembang.manage"
  | "incidents.raise"
  | "incidents.manage"
  | "incidents.configure"
  | "incidents.medical"
  | "incidents.export"
  | "sign.send"
  | "sign.void"
  | "sign.templates"
  | "sign.settings"
  | "sign.sign"
  | "sign.reveal-sensitive"
  | "share.send"
  | "kyc.view"
  | "kyc.reveal"
  | "kyc.decide"
  | "compliance.review"
  | "compliance.approve"
  | "compliance.reveal"
  | "compliance.execute"
  | "compliance.manage"
  | "compliance.raise"
  | "ai.use"
  | "ai.configure"
  | "channels.manage"
  | "channels.view-all"
  | "api.manage"
  | "jira.connect"
  | "jira.link"
  | "jira.share-comments"
  | "settings.workspace"
  | "reports.view"
  | "audit.view"
  | "approvals.review"
  | "members.view"
  | "members.invite"
  | "members.change-role"
  | "members.remove"
  | "teams.manage"
  | "roles.manage"
);

export const CAPABILITY_KEYS: readonly CapabilityKey[] = CAPABILITIES.map(
  (c) => c.key as CapabilityKey,
);

const BY_KEY: ReadonlyMap<string, CapabilityDef> = new Map(
  CAPABILITIES.map((c) => [c.key, c]),
);

export function getCapability(key: string): CapabilityDef | undefined {
  return BY_KEY.get(key);
}

export function isCapabilityKey(key: unknown): key is CapabilityKey {
  return typeof key === "string" && BY_KEY.has(key);
}

/**
 * i18n id for a capability: `messages.send` -> `messages_send`,
 * `tickets.configure-form` -> `tickets_configure_form`. next-intl keys
 * cannot contain dots, so labels live at `Permissions.cap.<id>.label`
 * and `.description`.
 */
export function capabilityI18nId(key: string): string {
  return key.replace(/[.-]/g, "_");
}

// ------------------------------------------------------------
// Defaults and resolution
// ------------------------------------------------------------

/** Effective default capability set per role. Owner has everything. */
export const DEFAULT_CAPABILITIES: Readonly<
  Record<AccountRole, ReadonlySet<string>>
> = Object.fromEntries(
  ACCOUNT_ROLES.map((role) => [
    role,
    new Set(
      CAPABILITIES.filter(
        (c) => role === "owner" || c.defaultRoles.includes(role),
      ).map((c) => c.key),
    ),
  ]),
) as unknown as Record<AccountRole, ReadonlySet<string>>;

/** Sparse per-role overrides: capability -> granted. */
export type CapabilityOverrides = Readonly<Record<string, boolean>>;

/**
 * Turn `role_capabilities` rows for ONE role into an overrides map.
 */
export function overridesFromRows(
  rows: readonly { capability: string; granted: boolean }[] | null | undefined,
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const r of rows ?? []) out[r.capability] = r.granted;
  return out;
}

/** Can `role` ever hold `cap` as an override grant? (Mirrors the DB.) */
export function roleCanBeGranted(role: AccountRole, cap: string): boolean {
  const entry = BY_KEY.get(cap);
  if (!entry) return false;
  return roleRank(role) >= roleRank(entry.minGrantRole);
}

/**
 * Effective capability set for a role: default, then overrides.
 * Owner always has everything and ignores overrides. Unknown keys
 * are dropped (deny by default). A grant override below the
 * capability's `minGrantRole` is ignored, exactly as `has_capability()`
 * ignores it in the database.
 */
export function resolveCapabilities(
  role: AccountRole,
  overrides?: CapabilityOverrides | null,
): Set<string> {
  if (role === "owner") return new Set(DEFAULT_CAPABILITIES.owner);
  const out = new Set(DEFAULT_CAPABILITIES[role]);
  if (!overrides) return out;
  for (const [cap, granted] of Object.entries(overrides)) {
    if (!BY_KEY.has(cap)) continue;
    if (granted === true) {
      if (roleCanBeGranted(role, cap)) out.add(cap);
    } else if (granted === false) {
      out.delete(cap);
    }
  }
  return out;
}

/**
 * What an add-on role (migration 191) gives a person whose base tier is `role`: the capabilities it names that exist and that the tier is high enough
 * for (`minGrantRole`, the same floor a custom role has), so an add-on never lifts a Viewer to a write permission. Mirrors `addon_grants_capability()`.
 */
export function addonCapabilitiesFor(role: AccountRole, granted: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const cap of granted) {
    const def = BY_KEY.get(cap);
    if (def && roleRank(role) >= roleRank(def.minGrantRole)) out.add(cap);
  }
  return out;
}

/** A person's base set PLUS their add-on roles' capabilities. Add-only: nothing in `base` is ever removed. */
export function withAddonCapabilities(base: ReadonlySet<string>, role: AccountRole, granted: Iterable<string>): Set<string> {
  const out = new Set(base);
  for (const cap of addonCapabilitiesFor(role, granted)) out.add(cap);
  return out;
}

/**
 * The lowest base tier at which EVERY capability in the set applies: the highest `minGrantRole` among them ("viewer" for an empty set). Below it, some of
 * the add-on's capabilities have no effect on the person, which the screens say when it is given.
 */
export function addonMinBaseRole(granted: Iterable<string>): AccountRole {
  let best: AccountRole = "viewer";
  for (const cap of granted) {
    const def = BY_KEY.get(cap);
    if (def && roleRank(def.minGrantRole) > roleRank(best)) best = def.minGrantRole;
  }
  return best;
}

/** Convenience: does `role` (with overrides) hold `cap`? Unknown => false. */
export function roleHasCapability(
  role: AccountRole,
  overrides: CapabilityOverrides | null | undefined,
  cap: string,
): boolean {
  if (!BY_KEY.has(cap)) return false;
  return resolveCapabilities(role, overrides).has(cap);
}

// ------------------------------------------------------------
// Editing rules (mirrored inside `set_role_capabilities`)
// ------------------------------------------------------------

/**
 * Owner edits admin/agent/viewer; Admin edits agent/viewer only;
 * nobody edits owner, and nobody edits a role at or above their own.
 */
export function canEditRole(
  editorRole: AccountRole,
  targetRole: AccountRole,
): boolean {
  if (targetRole === "owner") return false;
  return roleRank(targetRole) < roleRank(editorRole);
}

/** Roles the editor may edit, highest first. */
export function editableRoles(editorRole: AccountRole): AccountRole[] {
  return ACCOUNT_ROLES.filter((r) => canEditRole(editorRole, r)).reverse();
}

type CapSet = ReadonlySet<string> | readonly string[];

function has(set: CapSet, cap: string): boolean {
  return Array.isArray(set)
    ? (set as readonly string[]).includes(cap)
    : (set as ReadonlySet<string>).has(cap);
}

/** Nobody can grant a capability they do not hold themselves. */
export function canGrant(editorCaps: CapSet, cap: string): boolean {
  return BY_KEY.has(cap) && has(editorCaps, cap);
}

export type SwitchBlockReason =
  /** The editor may not edit this role at all (owner, own role, above). */
  | "role-not-editable"
  /** The editor does not hold the capability they would be granting. */
  | "editor-lacks"
  /** The role sits below the lowest role the database can support. */
  | "below-min-role"
  /** Unknown capability. */
  | "unknown";

/**
 * Why a switch must be greyed for the editor, or null if it may be
 * flipped. Turning a capability OFF is always allowed for an
 * editable role; only turning ON is restricted.
 */
export function switchBlockReason(input: {
  editorRole: AccountRole;
  editorCaps: CapSet;
  targetRole: AccountRole;
  cap: string;
  /** The value the switch would take. */
  wantGranted: boolean;
}): SwitchBlockReason | null {
  const { editorRole, editorCaps, targetRole, cap, wantGranted } = input;
  if (!BY_KEY.has(cap)) return "unknown";
  if (!canEditRole(editorRole, targetRole)) return "role-not-editable";
  if (!wantGranted) return null;
  if (!roleCanBeGranted(targetRole, cap)) return "below-min-role";
  if (!canGrant(editorCaps, cap)) return "editor-lacks";
  return null;
}

// ------------------------------------------------------------
// Presets (design section 3.3)
// ------------------------------------------------------------

export interface CapabilityPreset {
  id: "support-manager" | "chat-only-agent" | "read-only-stakeholder";
  /** The role this preset is meant for (informational). */
  role: AccountRole;
  /** Capabilities switched OFF relative to the role's default. */
  revoke: readonly string[];
}

export const PRESETS: readonly CapabilityPreset[] = [
  {
    id: "support-manager",
    role: "admin",
    revoke: [
      "ai.configure",
      "channels.manage",
      "api.manage",
      "settings.workspace",
    ],
  },
  {
    id: "chat-only-agent",
    role: "agent",
    revoke: [
      "menu.broadcasts",
      "menu.automations",
      "menu.flows",
      "menu.pipelines",
      "menu.reports",
      "broadcasts.send",
      "automations.manage",
      "flows.manage",
      "deals.manage",
    ],
  },
  {
    id: "read-only-stakeholder",
    role: "viewer",
    // Menus limited to Dashboard, Inbox, Reports, Tickets.
    revoke: MENU_CAPABILITIES.filter(
      (m) =>
        m !== "menu.dashboard" &&
        m !== "menu.inbox" &&
        m !== "menu.reports" &&
        m !== "menu.tickets",
    ),
  },
];

export function getPreset(id: string): CapabilityPreset | undefined {
  return PRESETS.find((p) => p.id === id);
}

/**
 * The full desired capability set when `preset` is applied to
 * `role`: the role's defaults minus what the preset revokes.
 */
export function presetCapabilities(
  role: AccountRole,
  preset: CapabilityPreset,
): Set<string> {
  const out = new Set(DEFAULT_CAPABILITIES[role]);
  for (const cap of preset.revoke) out.delete(cap);
  return out;
}

/**
 * Convert a desired capability set for `role` into the minimal
 * `changes` object for `set_role_capabilities`: `true`/`false` for
 * each capability that differs from the CURRENT effective set. Keys
 * already matching are omitted.
 */
export function diffCapabilities(
  current: ReadonlySet<string>,
  desired: ReadonlySet<string>,
): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const c of CAPABILITIES) {
    const now = current.has(c.key);
    const want = desired.has(c.key);
    if (now !== want) out[c.key] = want;
  }
  return out;
}

// ------------------------------------------------------------
// Legacy `useCan` actions -> capabilities
// ------------------------------------------------------------

/**
 * The six legacy `useCan` action strings mapped onto capabilities so
 * nothing else breaks. `view-only`, `delete-account` and
 * `transfer-ownership` are role facts, not capabilities (owner-only
 * actions stay outside the matrix), so they map to `null`.
 */
export const LEGACY_CAN_ACTIONS: Readonly<Record<string, string | null>> = {
  "manage-members": "members.change-role",
  "edit-settings": "settings.workspace",
  "send-messages": "messages.send",
  "view-only": null,
  "delete-account": null,
  "transfer-ownership": null,
};
