import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

import {
  CAPABILITIES,
  DEFAULT_CAPABILITIES,
  LEGACY_CAN_ACTIONS,
  isCapabilityKey,
} from "./capabilities";
import { ACCOUNT_ROLES, hasMinRole, type AccountRole } from "./roles";
import { readMigration } from "@/lib/testing/read-migration";

// ============================================================
// THE PARITY FIXTURE
//
// Editable role capabilities (migration 079) must not change what
// anybody can do until an Owner/Admin edits the matrix. So for every
// route, RLS policy and legacy `useCan` action that was mapped onto a
// capability, this file records the role floor it enforced BEFORE the
// feature (`floor`) and the capability it enforces now, and asserts
// that for each of the four roles the capability's DEFAULT grant equals
// `hasMinRole(role, floor)`.
//
// A future edit that changes a default in capabilities.ts, or maps a
// route onto a different capability, fails here. That is the point:
// change the default on purpose, then change this table in the same
// commit and say why.
//
// `capability` is one key, or several meaning "any one of them"
// (knowledge routes accept a drafter or a publisher at the door).
// ============================================================

type Floor = AccountRole;

interface Row {
  /** Route dir under src/app/api, RLS table(s) or legacy action. */
  where: string;
  /** HTTP method, RLS operation(s) or "legacy". */
  method: string;
  /** The minimum role that was required before the feature. */
  floor: Floor;
  /** The capability now required (any one of, when an array). */
  capability: string | readonly string[];
  note?: string;
}

const row = (
  where: string,
  method: string,
  floor: Floor,
  capability: string | readonly string[],
  note?: string,
): Row => ({ where, method, floor, capability, note });

const DRAFT_OR_PUBLISH = ["knowledge.draft", "knowledge.publish"] as const;

// ------------------------------------------------------------
// 1. API routes (src/app/api/**, excluding /api/v1 which uses API-key
//    scopes, cron/webhook routes which use secrets/signatures, and the
//    new roles/capabilities routes which have no legacy floor).
// ------------------------------------------------------------
const CHANNELS_ADMIN: [string, string[]][] = [
  ["account/channels/email/oauth/start", ["GET"]],
  ["account/urls", ["GET"]],
  ["account/channels/email", ["DELETE"]],
  ["account/channels/gmail/oauth/start", ["GET"]],
  ["account/channels/gmail", ["DELETE"]],
  ["account/channels/instagram/comments", ["POST"]],
  ["account/channels/instagram/oauth/finalize", ["POST"]],
  ["account/channels/instagram/oauth/pages", ["GET"]],
  ["account/channels/instagram/oauth/start", ["GET"]],
  ["account/channels/instagram", ["PUT", "DELETE"]],
  ["account/channels/messenger/comments", ["POST"]],
  ["account/channels/messenger/oauth/finalize", ["POST"]],
  ["account/channels/messenger/oauth/pages", ["GET"]],
  ["account/channels/messenger/oauth/start", ["GET"]],
  ["account/channels/messenger", ["PUT", "DELETE"]],
  ["account/channels/tiktok/oauth/start", ["GET"]],
  ["account/channels/tiktok", ["DELETE"]],
  ["account/channels/tiktok/webhook", ["POST"]],
  ["account/channels/web-widget", ["PUT"]],
  // Web Widget v2: the in-app identity secret and the admin-only test token.
  ["account/channels/web-widget/identity-secret", ["POST", "DELETE"]],
  ["account/channels/web-widget/identity-token", ["POST"]],
  // Vircle Chat (migration 147): the connection, its two secrets and the health check.
  ["account/channels/vircle-chat", ["GET", "PUT", "PATCH", "DELETE"]],
  ["account/channels/vircle-chat/secret", ["POST"]],
  ["account/channels/vircle-chat/token", ["POST"]],
  ["account/channels/vircle-chat/test", ["POST"]],
  ["account/channels/vircle-chat/simulator", ["POST"]],
  ["comments/test", ["POST", "DELETE"]],
  ["whatsapp/templates/submit", ["POST"]],
  ["whatsapp/templates/sync", ["POST"]],
];

export const ROUTE_ROWS: readonly Row[] = [
  // ---- channels.manage (admin floor) ----
  ...CHANNELS_ADMIN.flatMap(([where, methods]) =>
    methods.map((m) => row(where, m, "admin", "channels.manage")),
  ),
  // Newly guarded: the routes had no check and relied on the RLS write
  // policy (admin) -- the check now runs before the Meta call.
  row("whatsapp/config", "POST", "admin", "channels.manage", "was RLS-only (admin)"),
  row("whatsapp/config", "DELETE", "admin", "channels.manage", "was RLS-only (admin)"),
  row("whatsapp/app-secret", "PUT", "admin", "channels.manage", "new (migration 136): a workspace's own Meta app secret"),
  row("whatsapp/app-secret", "DELETE", "admin", "channels.manage", "new (migration 136)"),
  row("whatsapp/templates/[id]", "PATCH", "admin", "channels.manage", "was RLS-only (admin); called Meta first"),
  row("whatsapp/templates/[id]", "DELETE", "admin", "channels.manage", "was RLS-only (admin); called Meta first"),

  // ---- api.manage (admin) ----
  row("account/api-keys", "POST", "admin", "api.manage"),
  row("account/api-keys/[id]", "DELETE", "admin", "api.manage"),

  // ---- settings.workspace / people (admin) ----
  row("account", "PATCH", "admin", "settings.workspace"),
  row("account/usage", "GET", "admin", "settings.workspace"),
  row("account/support-access", "GET", "admin", "settings.workspace"),
  row("account/onboarding", "POST", "admin", "settings.workspace"),
  row("account/invitations", "GET", "admin", "members.invite"),
  row("account/invitations", "POST", "admin", "members.invite"),
  row("account/invitations/[id]", "DELETE", "admin", "members.invite"),
  row("account/members/[userId]", "PATCH", "admin", "members.change-role"),
  row("account/members/[userId]", "DELETE", "admin", "members.remove"),
  row("account/members/[userId]/remove", "POST", "admin", "members.remove"),
  // add-on roles (migration 191): giving a member their add-on roles is changing their roles
  row("account/members/[userId]/addons", "PUT", "admin", "members.change-role"),
  row("account/members/[userId]/teams", "PUT", "admin", "teams.manage"),
  row("account/members/bulk-teams", "POST", "admin", "teams.manage"),
  row("account/teams", "POST", "admin", "teams.manage"),
  row("account/teams/[id]", "PATCH", "admin", "teams.manage"),
  row("account/teams/[id]", "DELETE", "admin", "teams.manage"),
  row("account/teams/[id]/members", "POST", "admin", "teams.manage"),
  row("account/teams/[id]/members/[userId]", "DELETE", "admin", "teams.manage"),

  // ---- ai.configure (admin) / ai.use (agent) ----
  row("ai/budget", "PUT", "admin", "ai.configure"),
  row("ai/config", "POST", "admin", "ai.configure"),
  row("ai/config", "DELETE", "admin", "ai.configure"),
  row("ai/connections", "GET", "admin", "ai.configure"),
  row("ai/connections", "POST", "admin", "ai.configure"),
  row("ai/connections/[id]", "PATCH", "admin", "ai.configure"),
  row("ai/connections/[id]", "DELETE", "admin", "ai.configure"),
  row("ai/connections/[id]/test", "POST", "admin", "ai.configure"),
  row("ai/routing", "PUT", "admin", "ai.configure"),
  row("ai/test", "POST", "admin", "ai.configure"),
  row("ai/usage", "GET", "admin", "ai.configure"),
  row("ai/autoreply/[conversationId]", "POST", "agent", ["ai.use", "conversations.manage"], "the assignment and pause flags are conversations.manage in the database (088)"),
  row("ai/closing-note", "POST", "agent", "ai.use"),
  row("ai/draft", "POST", "agent", "ai.use"),
  row("ai/playground", "POST", "agent", "ai.use"),
  row("ai/summary", "POST", "agent", "ai.use"),

  // ---- automations / flows ----
  // Doc Sign (WP13): an automation with a Send document for signing step also needs sign.send (checked in the route, only when the step is there).
  row("automations", "POST", "agent", ["automations.manage", "sign.send"], "also sign.send when the automation sends documents for signing"),
  row("automations/[id]", "PATCH", "agent", ["automations.manage", "sign.send"], "also sign.send when the automation sends documents for signing"),
  row("automations/[id]", "DELETE", "agent", "automations.manage"),
  row("automations/[id]/duplicate", "POST", "agent", "automations.manage"),
  row("automations/engine", "POST", "agent", "automations.manage"),
  // AI in automations (0.48.0). Building needs automations.manage; a test spends AI tokens, so it needs ai.use as well.
  row("automations/test-ai-step", "POST", "agent", ["automations.manage", "ai.use"], "new: a dry run of one AI step"),
  row("automations/test-ai-step/conversations", "GET", "agent", ["automations.manage", "ai.use"], "new: the Test panel's conversation picker"),
  row("automations/ai-status", "GET", "viewer", "menu.automations", "new: whether AI steps can run"),
  // Closing was a direct database call from the browser (the function checks conversations.manage); it now goes through the server so conversation_closed is dispatched once.
  row("conversations/close", "POST", "agent", "conversations.manage", "the database function still enforces it too"),
  row("flows", "POST", "agent", "flows.manage"),
  row("flows/[id]", "PUT", "agent", "flows.manage"),
  row("flows/[id]", "DELETE", "agent", "flows.manage"),
  row("flows/[id]/activate", "POST", "agent", "flows.manage"),
  // Newly guarded reads: every signed-in member could read these.
  row("automations", "GET", "viewer", "menu.automations", "was any signed-in user"),
  row("automations/[id]", "GET", "viewer", "menu.automations", "was any signed-in user"),
  row("flows", "GET", "viewer", "menu.flows", "was any signed-in user"),
  row("flows/[id]", "GET", "viewer", "menu.flows", "was any signed-in user"),
  row("flows/[id]/runs", "GET", "viewer", "menu.flows", "was any signed-in user"),
  row("flows/templates", "GET", "viewer", "menu.flows", "was any signed-in user"),

  // ---- inbox ----
  row("comments/[id]", "PATCH", "agent", "comments.moderate"),
  row("comments/sync", "POST", "agent", "comments.moderate"),
  // Bulk handled / spam / hide on a post's comments (migration 180's grouped Comments inbox); delete is not offered in bulk
  row("comments/bulk", "POST", "agent", "comments.moderate"),
  row("comments/[id]/action", "POST", "agent", "comments.moderate"),
  row("comments/[id]/action", "POST (action=delete)", "admin", "comments.delete", "was role !== admin/owner"),
  row("conversations/[id]/comments", "POST", "agent", "conversations.manage"),
  row("conversations/[id]/extract-receipt", "POST", "agent", "conversations.manage", "new: AI receipt extraction posts the result as an internal note"),
  // Ticket mentions (migration 095): a comment with @people / @teams, and Cancel / Nudge on a request.
  // (Mark as done needs only membership: the person asked closes their own request.)
  row("tickets/[id]/comments", "POST", "agent", "tickets.work"),
  row("tickets/[id]/mentions/[mentionId]", "PATCH (action=cancel|nudge)", "agent", "tickets.work"),
  row("conversations/[id]/labels", "POST", "agent", "conversations.manage"),
  row("conversations/[id]/labels", "DELETE", "agent", "conversations.manage"),
  row("inbox-views", "POST", "agent", "conversations.manage", "personal view"),
  row("inbox-views/[id]", "PATCH", "agent", "conversations.manage", "personal view"),
  row("inbox-views/[id]", "DELETE", "agent", "conversations.manage", "personal view"),
  row("inbox-views", "POST (shared)", "admin", "inbox.shared-views", "was role !== admin/owner"),
  row("inbox-views/[id]", "PATCH (shared)", "admin", "inbox.shared-views", "was role === admin/owner"),
  row("inbox-views/[id]", "DELETE (shared)", "admin", "inbox.shared-views", "was role === admin/owner"),
  // Migration 084: the same floor, or the propose capability (the route
  // then records a pending proposal instead of writing the snippet).
  row("quick-replies", "POST", "agent", ["snippets.manage", "snippets.propose"]),
  row("quick-replies/[id]", "PATCH", "agent", ["snippets.manage", "snippets.propose"]),
  row("quick-replies/[id]", "DELETE", "agent", "snippets.manage"),
  row("whatsapp/send", "POST", "agent", "messages.send"),
  row("whatsapp/react", "POST", "agent", "messages.send"),
  // Resend of a failed message: the same gate as sending it in the first place.
  row("messages/[id]/resend", "POST", "agent", "messages.send"),
  // Vircle Chat (0.73.0): what an agent's reading and typing tells the user's app. Both are part of replying.
  row("vircle-chat/read", "POST", "agent", "messages.send", "new: the 'read' ticks back to the app"),
  row("vircle-chat/typing", "POST", "agent", "messages.send", "new: the 'typing...' signal to the app"),

  // ---- contacts / broadcasts ----
  row("contacts/merge", "POST", "agent", "contacts.merge"),
  // Web Widget v2: resolving a "possible duplicate" the widget recorded.
  row("contacts/merge-suggestions/[id]", "POST", "agent", "contacts.merge"),
  row("contacts/export", "GET", "agent", "contacts.edit"),
  row("contacts/[id]/tags", "POST", "agent", "contacts.edit"),
  row("contacts/[id]/tags", "DELETE", "agent", "contacts.edit"),
  // Soft-delete (0.70.x): the "Show deleted" list and restoring one.
  row("contacts/deleted", "GET", "agent", "contacts.edit"),
  row("contacts/[id]/restore", "POST", "agent", "contacts.edit"),
  row("whatsapp/broadcast", "POST", "agent", "broadcasts.send"),
  row("whatsapp/broadcast/[id]/resume", "POST", "agent", "broadcasts.send"),

  // ---- knowledge: a drafter or a publisher gets in; publish decides ----
  row("knowledge", "POST", "agent", DRAFT_OR_PUBLISH),
  row("knowledge", "POST (publish)", "admin", "knowledge.publish", "was hasMinRole(role, admin)"),
  row("knowledge/import", "POST", "agent", DRAFT_OR_PUBLISH),
  row("knowledge/gaps/[id]", "PATCH", "agent", DRAFT_OR_PUBLISH),
  row("knowledge/[id]", "PATCH", "agent", DRAFT_OR_PUBLISH),
  row("knowledge/[id]", "PATCH (publish)", "admin", "knowledge.publish", "was hasMinRole(role, admin)"),
  row("knowledge/[id]", "DELETE", "agent", DRAFT_OR_PUBLISH),
  row("knowledge/[id]", "DELETE (publish)", "admin", "knowledge.publish", "was hasMinRole(role, admin)"),
  row("knowledge/[id]/resync", "POST", "agent", DRAFT_OR_PUBLISH),
  row("knowledge/[id]/resync", "POST (publish)", "admin", "knowledge.publish", "was hasMinRole(role, admin)"),
  row("knowledge/[id]/translate", "POST", "agent", DRAFT_OR_PUBLISH),
  row("knowledge/[id]/translate", "POST (publish)", "admin", "knowledge.publish", "was hasMinRole(role, admin)"),
  row("knowledge/[id]/mark-current", "POST", "agent", DRAFT_OR_PUBLISH),
  row("knowledge/[id]/mark-current", "POST (publish)", "admin", "knowledge.publish", "was hasMinRole(role, admin)"),
  row("knowledge/[id]/versions/[versionId]/restore", "POST", "agent", DRAFT_OR_PUBLISH),
  row("knowledge/[id]/versions/[versionId]/restore", "POST (publish)", "admin", "knowledge.publish", "was hasMinRole(role, admin)"),
  row("knowledge/collections", "POST", "admin", "knowledge.manage"),
  row("knowledge/collections/[id]", "PATCH", "admin", "knowledge.manage"),
  row("knowledge/collections/[id]", "DELETE", "admin", "knowledge.manage"),
  row("knowledge/reindex", "POST", "admin", "knowledge.manage"),

  // ---- Routes that replaced browser reads and writes against the database, or came with a feature later than 079.
  //      The floor is the one the table policy (writes) or the feature set. ----
  row("account/channels/line", "GET", "admin", "channels.manage"),
  row("account/channels/line", "PUT", "admin", "channels.manage"),
  row("account/channels/line", "PATCH", "admin", "channels.manage"),
  row("account/channels/line", "DELETE", "admin", "channels.manage"),
  row("account/channels/telegram", "GET", "admin", "channels.manage"),
  row("account/channels/telegram", "PUT", "admin", "channels.manage"),
  row("account/channels/telegram", "PATCH", "admin", "channels.manage"),
  row("account/channels/telegram", "DELETE", "admin", "channels.manage"),
  row("account/channels/whatsapp/embedded-signup", "GET", "admin", "channels.manage"),
  row("account/channels/whatsapp/embedded-signup", "POST", "admin", "channels.manage"),
  row("whatsapp/config/verify-registration", "GET", "admin", "channels.manage"),
  row("whatsapp/numbers", "GET", "admin", "channels.manage"),
  row("whatsapp/numbers", "PATCH", "admin", "channels.manage"),
  row("whatsapp/numbers", "DELETE", "admin", "channels.manage"),
  row("whatsapp/config/settings", "GET", "admin", "channels.manage"),
  row("whatsapp/config/settings", "PATCH", "admin", "channels.manage"),
  row("account/settings", "PATCH", "admin", "settings.workspace"),
  row("workspace/csat", "POST", "admin", "settings.workspace"),
  row("account/tags/propose", "POST", "agent", "tags.propose"),
  row("ai/behavior", "POST", "admin", "ai.configure"),
  row("ai/rephrase", "POST", "agent", "ai.use"),
  row("ai/triage", "POST", "agent", "ai.use"),
  row("broadcasts", "POST", "agent", "broadcasts.send"),
  row("broadcasts/[id]", "DELETE", "agent", "broadcasts.send"),
  row("contacts", "POST", "agent", "contacts.edit"),
  row("contacts", "DELETE", "agent", "contacts.edit"),
  row("contacts/import", "POST", "agent", "contacts.edit"),
  row("contacts/[id]", "PATCH", "agent", "contacts.edit"),
  row("contacts/[id]", "DELETE", "agent", "contacts.edit"),
  row("contacts/[id]/custom-values", "PUT", "agent", "contacts.edit"),
  row("contacts/[id]/notes", "POST", "agent", "contacts.edit"),
  row("contacts/[id]/notes/[noteId]", "DELETE", "agent", "contacts.edit"),
  row("conversations/bulk", "POST", "agent", "conversations.manage"),
  row("conversations/[id]", "GET", "agent", "messages.send"),
  row("conversations/[id]", "PATCH", "agent", "conversations.manage"),
  row("conversations/[id]/messages", "GET", "agent", "messages.send"),
  row("conversations/[id]/viewers", "GET", "agent", "messages.send"),
  row("conversations/[id]/viewers", "POST", "agent", "messages.send"),
  row("conversations/[id]/viewers", "DELETE", "agent", "messages.send"),
  row("macros", "GET", "agent", "messages.send"),
  row("macros", "POST", "agent", "conversations.manage"),
  row("macros/[id]", "GET", "agent", "messages.send"),
  row("macros/[id]", "PUT", "agent", "conversations.manage"),
  row("macros/[id]", "DELETE", "agent", "conversations.manage"),
  row("macros/[id]/run", "POST", "agent", "conversations.manage"),
  row("messages/pending", "GET", "agent", "messages.send"),
  row("messages/pending", "POST", "agent", "messages.send"),
  row("messages/[id]/trash", "POST", "agent", "messages.send"),
  row("vircle-chat/typing-stream", "GET", "agent", "messages.send"),
  row("pipelines", "POST", "admin", "pipelines.configure"),
  row("pipelines/[id]", "PATCH", "admin", "pipelines.configure"),
  row("pipelines/[id]", "DELETE", "admin", "pipelines.configure"),
  row("pipelines/[id]/stages", "POST", "admin", "pipelines.configure"),
  row("pipelines/[id]/stages", "PUT", "admin", "pipelines.configure"),
  row("pipelines/stages/[stageId]", "DELETE", "admin", "pipelines.configure"),
  row("tickets", "POST", "agent", "tickets.work"),
  // Secure Share and data rooms (migrations 198 and 238).
  row("share", "GET", "agent", "share.send"),
  row("share", "POST", "agent", "share.send"),
  row("share/[id]", "GET", "agent", "share.send"),
  row("share/[id]", "PATCH", "agent", "share.send"),
  row("rooms", "GET", "agent", "share.send"),
  row("rooms", "POST", "agent", "share.send"),
  row("rooms/[id]", "GET", "agent", "share.send"),
  row("rooms/[id]", "PATCH", "agent", "share.send"),
];

/**
 * Routes that were tightened on purpose. The old floor was lower than the
 * new default; this list exists so the change is visible and reviewed, and
 * so the default is still pinned.
 */
export const TIGHTENED_ROWS: readonly (Row & { oldFloor: Floor })[] = [
  {
    ...row(
      "whatsapp/config/verify-registration",
      "GET",
      "admin",
      "channels.manage",
      "diagnostic that calls Meta with the stored token; used only on the admin-only channel settings screen",
    ),
    oldFloor: "viewer",
  },
];

// ------------------------------------------------------------
// 2. Database tier: RLS write policies moved onto has_capability() by
//    migration 079. Old floor was is_account_member(account_id, 'admin').
//    A test below parses the migration and fails if this list and the
//    migration disagree.
// ------------------------------------------------------------
export const DB_TIER_ROWS: readonly Row[] = [
  ...[
    "whatsapp_config",
    "messenger_config",
    "instagram_config",
    "email_config",
    "gmail_config",
    "tiktok_config",
    "web_widget_config",
    "message_templates",
  ].map((t) => row(t, "insert/update/delete", "admin", "channels.manage")),
  // Migration 147 (Vircle Chat): new table, admin floor on writes and reads
  // (it holds the encrypted signing secret and API token). Not in
  // DB_TIER_WRITE_TABLES: that list pins migration 079's own VALUES list only.
  row("vircle_chat_config", "insert/update/delete", "admin", "channels.manage", "new (migration 147)"),
  ...["ai_configs", "ai_connections", "ai_task_routing"].map((t) =>
    row(t, "insert/update/delete", "admin", "ai.configure"),
  ),
  row("ai_connections", "select", "admin", "ai.configure"),
  row("ai_usage_log", "select", "admin", "ai.configure"),
  // Migration 082: new table, no legacy floor; Owner + Admin by default.
  row("audit_log", "select", "admin", "audit.view"),
  // Migration 084: the write policies of tags (contact tags and conversation
  // labels) and quick_replies (snippets) moved to has_capability so a
  // review step cannot be bypassed from the browser. Same floors as before.
  row("tags", "insert/update/delete", "admin", "tags.manage"),
  row("quick_replies", "insert/update/delete", "agent", "snippets.manage"),
  // Migration 084 RPCs (SECURITY DEFINER, they check the capability inside):
  // new, no legacy floor. Propose = the floor of the direct write (an Admin
  // who loses tags.manage falls back to proposing), review = Owner + Admin.
  row("propose_tag / propose_tag_edit", "rpc", "agent", "tags.propose"),
  row("propose_snippet / propose_snippet_edit", "rpc", "agent", "snippets.propose"),
  row("decide_proposal / approvals_list", "rpc", "admin", "approvals.review"),
  // Migration 085 (Jira link): new, no legacy floor, app-enforced. Every
  // /api/integrations/jira route calls requireCapability first (jira-routes.test.ts
  // proves it route by route): connect = Owner + Admin, link and share-comments =
  // Owner, Admin, Agent. A Viewer can never hold them (min grant role agent / admin).
  row("integrations/jira (connect, settings, sites, diagnostics)", "route", "admin", "jira.connect"),
  row("integrations/jira (create, link, unlink, transition, sync)", "route", "agent", "jira.link"),
  row("integrations/jira (share with Jira)", "route", "agent", "jira.share-comments"),
  // Migration 086 (ticket SLA): new, no legacy floor. The three config tables'
  // write policies call has_capability(); every /api/account/sla route calls
  // requireCapability (sla-routes.test.ts proves it route by route). Reading is
  // for every member. Owner + Admin by default; a Viewer can never hold it.
  ...["business_hours_schedules", "business_hours_holidays", "ticket_sla_policies"].map((t) =>
    row(t, "insert/update/delete", "admin", "sla.configure"),
  ),
  row("account/sla (schedules, policies, reorder, apply)", "route", "admin", "sla.configure"),
  ...["api_keys", "webhook_endpoints"].map((t) =>
    row(t, "insert/update/delete", "admin", "api.manage"),
  ),
];

/** The (table, capability) pairs migration 079 switches to has_capability(). */
export const DB_TIER_WRITE_TABLES: readonly [string, string][] = [
  ["whatsapp_config", "channels.manage"],
  ["messenger_config", "channels.manage"],
  ["instagram_config", "channels.manage"],
  ["email_config", "channels.manage"],
  ["gmail_config", "channels.manage"],
  ["tiktok_config", "channels.manage"],
  ["web_widget_config", "channels.manage"],
  ["message_templates", "channels.manage"],
  ["ai_configs", "ai.configure"],
  ["ai_connections", "ai.configure"],
  ["ai_task_routing", "ai.configure"],
  ["api_keys", "api.manage"],
  ["webhook_endpoints", "api.manage"],
];

// ------------------------------------------------------------
// 3. Migration 088 (phase 5): every other table that guards data moved from
//    is_account_member(account_id, '<floor>') to the capability. Each row
//    records the OLD floor and the capability now required, so a default that
//    drifts away from the old floor fails; a test below parses 088 and fails
//    if a (table, capability) pair listed here is not what the policies use.
// ------------------------------------------------------------
export const PHASE5_ROWS: readonly Row[] = [
  ...["contacts", "contact_notes", "contact_tags", "contact_custom_values"].map((t) =>
    row(t, "insert/update/delete", "agent", "contacts.edit"),
  ),
  row("conversation_labels", "insert/update/delete", "agent", "conversations.manage"),
  row("conversations", "insert/update", "agent", ["conversations.manage", "messages.send"], "a sender creates and bumps a conversation; the guard trigger limits it to activity columns"),
  row("conversations", "delete", "agent", "conversations.manage"),
  row("messages", "insert/update/delete (replies)", "agent", "messages.send"),
  row("messages", "insert/update/delete (internal notes)", "agent", "conversations.manage"),
  row("message_reactions", "insert/update/delete", "agent", "messages.send"),
  row("comments", "update", "agent", "comments.moderate"),
  row("comments", "update (status deleted)", "admin", "comments.delete"),
  row("deals", "insert/update/delete", "agent", "deals.manage"),
  ...["pipelines", "pipeline_stages"].map((t) =>
    row(t, "insert/update/delete", "admin", "pipelines.configure"),
  ),
  ...["broadcasts", "broadcast_recipients"].map((t) =>
    row(t, "insert/update/delete", "agent", "broadcasts.send"),
  ),
  ...["automations", "automation_steps"].map((t) =>
    row(t, "insert/update/delete", "agent", "automations.manage"),
  ),
  ...["flows", "flow_nodes"].map((t) => row(t, "insert/update/delete", "agent", "flows.manage")),
  row("tickets", "insert/update", "agent", "tickets.work"),
  ...["ticket_comments", "ticket_links", "ticket_watchers", "ticket_attachments"].map((t) =>
    row(t, "insert/update/delete", "agent", "tickets.work"),
  ),
  row("tickets", "delete", "admin", "tickets.delete"),
  row("ticket_field_definitions", "insert/update/delete", "admin", "tickets.configure-form"),
  row("accounts", "update (ticket_key_prefix)", "admin", "tickets.configure-form"),
  row("accounts", "update (auto_label_ai_enabled)", "admin", "tags.manage"),
  row("auto_label_rules", "insert/update/delete", "admin", "tags.manage"),
  row("custom_fields", "insert/update/delete", "admin", "settings.workspace"),
  row("accounts", "update (name, currency, SLA target, colours)", "admin", "settings.workspace"),
  row("inbox_views", "insert (personal)", "agent", "conversations.manage"),
  row("inbox_views", "insert/update/delete (shared, owner_id null)", "admin", "inbox.shared-views"),
  row("teams", "insert/update/delete", "admin", "teams.manage"),
  row("team_members", "insert/update/delete", "admin", "teams.manage"),
  row("account_invitations", "select/insert/update/delete", "admin", "members.invite"),
  row("ai_knowledge_documents", "insert/update/delete (own drafts)", "agent", "knowledge.draft"),
  row("ai_knowledge_documents", "insert/update/delete (any, published)", "admin", "knowledge.publish"),
  row("knowledge_attachments", "insert/update/delete", "agent", ["knowledge.draft", "knowledge.publish"]),
  row("knowledge_gaps", "update", "agent", ["knowledge.draft", "knowledge.publish"]),
  row("knowledge_sources", "insert/update", "agent", ["knowledge.draft", "knowledge.publish"]),
  row("knowledge_sources", "delete", "admin", ["knowledge.publish", "knowledge.manage"]),
  row("ai_knowledge_chunks", "insert/update/delete", "admin", ["knowledge.publish", "knowledge.manage"]),
  row("knowledge_collections", "insert/update/delete", "admin", "knowledge.manage"),
  row("ai_knowledge_citations", "insert", "agent", "ai.use"),
  row("next_ticket_number()", "rpc", "agent", "tickets.work"),
  row("close_conversation_with_note() / reopen_conversation()", "rpc", "agent", "conversations.manage"),
];

// ------------------------------------------------------------
// 4. Legacy `useCan` actions (src/lib/auth/roles.ts predicates).
// ------------------------------------------------------------
// ------------------------------------------------------------
// 3b. Migration 096 (ticket resolutions). No route was added: the catalogue and
//     the "require a resolution" switch are written from Settings straight to
//     the tables, under RLS, by the same capability that owns the ticket form.
//     The old floor is what the ticket form's own tables already had (admin).
// ------------------------------------------------------------
export const RESOLUTION_ROWS: readonly Row[] = [
  row("ticket_resolutions", "insert/update", "admin", "tickets.configure-form", "no delete policy: a resolution is archived"),
  row("accounts", "update (require_ticket_resolution)", "admin", "tickets.configure-form", "the accounts guard owns the column with the ticket key prefix"),
];

export const LEGACY_ROWS: readonly Row[] = [
  row("useCan", "manage-members", "admin", LEGACY_CAN_ACTIONS["manage-members"]!, "canManageMembers"),
  row("useCan", "edit-settings", "admin", LEGACY_CAN_ACTIONS["edit-settings"]!, "canEditSettings"),
  row("useCan", "send-messages", "agent", LEGACY_CAN_ACTIONS["send-messages"]!, "canSendMessages"),
];

// ------------------------------------------------------------
// Capabilities that gate only UI (or read data) and have no legacy
// route/policy floor to compare against, or are brand new with this
// feature. Anything else in the catalogue MUST appear in a table above.
// ------------------------------------------------------------
const UI_ONLY_ALLOW_LIST: ReadonlySet<string> = new Set([
  // Sidebar menus: menu.automations and menu.flows also appear above as
  // route reads; the others only show or hide a menu item and its page.
  "menu.dashboard",
  "menu.inbox",
  "menu.notifications",
  "menu.contacts",
  "menu.pipelines",
  "menu.broadcasts",
  "menu.tickets",
  "menu.knowledge",
  "menu.agents",
  "menu.reports",
  "menu.settings",
  // Reports are read-only screens (every role by default).
  "reports.view",
  // New with this feature: managing the matrix itself. Enforced by the
  // database function set_role_capabilities and the /api/account/roles
  // routes; there was no earlier floor to preserve.
  "roles.manage",
  // Migration 098: Sembang is a brand new feature, not a converted
  // pre-existing route/policy, so there is no earlier floor to preserve
  // either. It IS database-tier-enforced (has_capability() inside every
  // sembang_* table's RLS, see capabilities.ts's comment on its def()) —
  // just with no "before" state for this fixture to compare against.
  "menu.sembang",
  // Migration 111: same story — a brand new capability with no earlier
  // floor, database-enforced via has_capability() inside the sembang_*
  // policies it widens (is_sembang_manager()), not a route/table fixture
  // this test's tables model.
  "sembang.manage",
  // Migration 116: Incident Reporting is a brand new feature end to end,
  // same reasoning as menu.sembang / sembang.manage above. All three are
  // database-tier-enforced (has_capability() inside incidents / incident_*
  // RLS, see capabilities.ts's comments on their def() calls) — just with
  // no "before" state for this fixture to compare against.
  "menu.incidents",
  "incidents.raise",
  "incidents.manage",
  // Migration 208: new capabilities, no earlier floor. configure is database-tier (RLS on the role, contact and rule tables).
  "incidents.configure",
  "incidents.medical",
  "incidents.export",
  // Migration 157: Doc Sign is a brand new feature, no earlier floor to compare against. The
  // reading gate and the write guards are database-tier (has_capability() in every sign_*
  // policy); void and sign act through server routes.
  // sign.send is not here: POST /api/automations and PATCH /api/automations/[id] require it above (the Send document for signing step).
  "menu.sign",
  "sign.void",
  "sign.templates",
  "sign.settings",
  "sign.sign",
  // Migration 176: Reveal on a sensitive answer, split off sign.send. Brand new, server route only: no earlier floor to compare against.
  "sign.reveal-sensitive",
  // Migration 182: KYC review is brand new, server routes only (the ID back end is reached with a key that stays on the server): no earlier floor
  // to compare against. Owner and Admin by default, like sign.reveal-sensitive.
  "menu.kyc",
  "kyc.view",
  "kyc.reveal",
  // Migration 188: approve or reject an ID check; brand new, server route only, so no earlier floor either.
  "kyc.decide",
  // Migration 183: Compliance requests is brand new, server routes only (the database re-checks the actor inside its functions): no earlier floor.
  "menu.compliance",
  "compliance.review",
  "compliance.approve",
  "compliance.reveal",
  "compliance.execute",
  "compliance.manage",
  // Migration 184: raising a request from the Inbox or a ticket is brand new, server routes only: no earlier floor. Owner and Admin by default.
  "compliance.raise",
  // Migration 198: Secure Share is brand new; this only shows the menu item and its page (share.send, in the table above, guards the data).
  "menu.share",
  // Migration 266: what an outside reviewer may see. Every role holds both by default, as before; server routes only.
  "members.view",
  "channels.view-all",
]);

// ============================================================
// Tests
// ============================================================

const capsOf = (r: Row): readonly string[] =>
  typeof r.capability === "string" ? [r.capability] : r.capability;

const holds = (role: AccountRole, r: Row): boolean =>
  capsOf(r).some((c) => DEFAULT_CAPABILITIES[role].has(c));

function checkTable(name: string, rows: readonly Row[]) {
  describe(name, () => {
    it("has only known capability keys", () => {
      for (const r of rows) {
        for (const c of capsOf(r)) {
          expect(isCapabilityKey(c), `${r.where} ${r.method}: unknown capability ${c}`).toBe(true);
        }
      }
    });

    for (const r of rows) {
      it(`${r.where} ${r.method} needs ${capsOf(r).join(" or ")} (old floor: ${r.floor})`, () => {
        for (const role of ACCOUNT_ROLES) {
          expect(
            holds(role, r),
            `${role} on ${r.where} ${r.method}: default capability grant differs from the old '${r.floor}' floor`,
          ).toBe(hasMinRole(role, r.floor));
        }
      });
    }
  });
}

describe("capability defaults reproduce the pre-079 role floors", () => {
  checkTable("API routes", ROUTE_ROWS);
  checkTable("database tier (RLS on has_capability)", DB_TIER_ROWS);
  checkTable("migration 088 (phase 5) database tier", PHASE5_ROWS);
  checkTable("migration 096 (ticket resolutions) database tier", RESOLUTION_ROWS);
  checkTable("legacy useCan actions", LEGACY_ROWS);

  describe("deliberately tightened routes", () => {
    for (const r of TIGHTENED_ROWS) {
      it(`${r.where} ${r.method}: default is now the '${r.floor}' floor (was '${r.oldFloor}')`, () => {
        for (const role of ACCOUNT_ROLES) {
          expect(holds(role, r)).toBe(hasMinRole(role, r.floor));
        }
      });
    }
  });

  it("maps every legacy useCan action, and owner-only ones to no capability", () => {
    expect(Object.keys(LEGACY_CAN_ACTIONS).sort()).toEqual(
      ["delete-account", "edit-settings", "manage-members", "send-messages", "transfer-ownership", "view-only"],
    );
    for (const a of ["view-only", "delete-account", "transfer-ownership"]) {
      expect(LEGACY_CAN_ACTIONS[a]).toBeNull();
    }
  });
});

describe("the catalogue and the tables agree", () => {
  const covered = new Set<string>();
  for (const r of [...ROUTE_ROWS, ...TIGHTENED_ROWS, ...DB_TIER_ROWS, ...PHASE5_ROWS, ...RESOLUTION_ROWS, ...LEGACY_ROWS]) {
    for (const c of capsOf(r)) covered.add(c);
  }

  it("has every capability in a table or on the UI-only allow-list", () => {
    const missing = CAPABILITIES.map((c) => c.key).filter(
      (k) => !covered.has(k) && !UI_ONLY_ALLOW_LIST.has(k),
    );
    expect(missing).toEqual([]);
  });

  it("keeps the allow-list to real, UI-only capabilities", () => {
    for (const k of UI_ONLY_ALLOW_LIST) {
      expect(isCapabilityKey(k), k).toBe(true);
    }
    // A capability that gates a route or policy must be in a table, not
    // hidden here.
    for (const k of UI_ONLY_ALLOW_LIST) {
      expect(covered.has(k), `${k} is in a table; drop it from the allow-list`).toBe(false);
    }
  });
});

describe("migration 079 database tier", () => {
  const migration = readFileSync(
    join(process.cwd(), "supabase", "migrations", "079_role_capabilities.sql"),
    "utf8",
  );
  const start = migration.indexOf("FROM (VALUES", migration.indexOf("Database-tier RLS"));
  const end = migration.indexOf(") AS v(tbl, capability)", start);
  const sqlPairs = [...migration.slice(start, end).matchAll(/\('([a-z_]+)',\s*'([a-z.-]+)'\)/g)].map(
    (m) => [m[1], m[2]] as [string, string],
  );

  it("moves exactly the tables listed here onto has_capability()", () => {
    expect(sqlPairs.length).toBeGreaterThan(0);
    expect([...sqlPairs].sort()).toEqual([...DB_TIER_WRITE_TABLES].sort());
  });

  it("has a parity row (old floor admin) for every write table", () => {
    for (const [table, cap] of DB_TIER_WRITE_TABLES) {
      const match = DB_TIER_ROWS.find(
        (r) => r.where === table && r.method === "insert/update/delete",
      );
      expect(match, table).toBeDefined();
      expect(match!.capability).toBe(cap);
      expect(match!.floor).toBe("admin");
    }
  });
});

describe("migration 084 database tier", () => {
  const migration = readMigration("084_approvals.sql");

  it("moves the tags and quick_replies write policies onto has_capability()", () => {
    for (const [table, cap] of [
      ["tags", "tags.manage"],
      ["quick_replies", "snippets.manage"],
    ]) {
      for (const [verb, clause] of [
        ["insert", "FOR INSERT WITH CHECK"],
        ["update", "FOR UPDATE USING"],
        ["delete", "FOR DELETE USING"],
      ]) {
        const re = new RegExp(
          `CREATE POLICY ${table}_${verb} ON public\\.${table}\\s+${clause} \\(has_capability\\(account_id, '${cap}'\\)\\)`,
        );
        expect(migration, `${table}_${verb}`).toMatch(re);
      }
    }
  });

  it("has a parity row for both tables", () => {
    for (const [table, cap, floor] of [
      ["tags", "tags.manage", "admin"],
      ["quick_replies", "snippets.manage", "agent"],
    ] as const) {
      const match = DB_TIER_ROWS.find(
        (r) => r.where === table && r.method === "insert/update/delete",
      );
      expect(match, table).toBeDefined();
      expect(match!.capability).toBe(cap);
      expect(match!.floor).toBe(floor);
    }
  });
});

describe("migration 096 database tier", () => {
  const migration = readMigration("096_ticket_resolutions.sql");
  const code = migration.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

  it("writes to the catalogue need tickets.configure-form, through the once-per-statement helper", () => {
    const policies = [...code.matchAll(/CREATE POLICY (\w+) ON public\.ticket_resolutions\b[\s\S]*?;\n/g)].map((m) => m[0]);
    expect(policies.map((p) => p.match(/CREATE POLICY (\w+)/)![1]).sort()).toEqual([
      "ticket_resolutions_insert",
      "ticket_resolutions_select",
      "ticket_resolutions_update",
    ]);
    for (const p of policies.filter((x) => !x.includes("_select"))) {
      expect(p).toContain("capability_account_ids('tickets.configure-form')");
      expect(p.slice(0, 80)).not.toMatch(/\bhas_capability\(/);
    }
  });

  it("the accounts guard hands require_ticket_resolution to tickets.configure-form, next to the key prefix", () => {
    const guard = code.slice(code.indexOf("accounts_capability_guard()"));
    expect(guard).toMatch(/v_prefix := NEW\.ticket_key_prefix IS DISTINCT FROM OLD\.ticket_key_prefix\s+OR NEW\.require_ticket_resolution IS DISTINCT FROM OLD\.require_ticket_resolution/);
    expect(guard).toContain("has_capability(OLD.id, 'settings.workspace')");
    expect(guard).toContain("has_capability(OLD.id, 'tickets.configure-form')");
    expect(guard).toContain("has_capability(OLD.id, 'tags.manage')");
  });

  it("uses only known capabilities", () => {
    const found = [...code.matchAll(/(?:capability_account_ids|has_capability)\((?:[^,()]+,\s*)?'([a-z][a-z0-9.-]*)'\)/g)];
    expect(found.length).toBeGreaterThan(3);
    for (const m of found) expect(isCapabilityKey(m[1]), m[1]).toBe(true);
  });
});

describe("migration 088 database tier", () => {
  const migration = readMigration("088_access_control_phase5.sql");

  /** The CREATE POLICY statements of one table, as text. */
  const policiesOf = (table: string): string =>
    [...migration.matchAll(new RegExp(`CREATE POLICY \\w+ ON public\\.${table}\\b[\\s\\S]*?;\\n`, "g"))]
      .map((m) => m[0])
      .join("\n");

  const TABLE_ROWS = PHASE5_ROWS.filter((r) => /^[a-z_]+$/.test(r.where));

  it("has a policy for every table listed here, using each listed capability", () => {
    for (const r of TABLE_ROWS) {
      const text = policiesOf(r.where);
      expect(text.length, `${r.where}: no policy in 088`).toBeGreaterThan(0);
      for (const c of capsOf(r)) {
        expect(text, `${r.where} ${r.method} should use ${c}`).toContain(`capability_account_ids('${c}')`);
      }
    }
  });

  it("uses only known capabilities in its policies and functions", () => {
    const code = migration.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    const found = [...code.matchAll(/(?:capability_account_ids|has_capability)\((?:[^,()]+,\s*)?'([a-z][a-z0-9.-]*)'\)/g)];
    expect(found.length).toBeGreaterThan(50);
    for (const m of found) expect(isCapabilityKey(m[1]), m[1]).toBe(true);
  });

  it("never evaluates has_capability() per row in a write policy (uses the once-per-statement helper)", () => {
    const policies = [...migration.matchAll(/CREATE POLICY[\s\S]*?;\n/g)].map((m) => m[0]);
    expect(policies.length).toBeGreaterThan(100);
    for (const p of policies) {
      if (p.includes("approval_pending_edits_select")) continue; // a low-volume SELECT
      expect(p.slice(0, 80)).not.toMatch(/\bhas_capability\(/);
    }
  });

  it("leaves a role floor only where the docs allow it", () => {
    const doc = readFileSync(join(process.cwd(), "docs", "access-control-enforcement.md"), "utf8");
    const block = doc.slice(doc.indexOf("<!-- allow-list:begin -->"), doc.indexOf("<!-- allow-list:end -->"));
    const documented = [...block.matchAll(/`([a-z_]+)\.([a-z_]+)`/g)].map((m) => `${m[1]}.${m[2]}`).sort();
    const found = new Set<string>();
    for (const m of migration.matchAll(/CREATE POLICY (\w+) ON public\.(\w+)[\s\S]*?;\n/g)) {
      if (/is_account_member\(account_id, 'admin'::account_role_enum\)/.test(m[0])) found.add(`${m[2]}.${m[1]}`);
    }
    expect(found.size).toBeGreaterThan(0);
    expect([...found].sort()).toEqual(documented);
    const verify = readFileSync(join(process.cwd(), "supabase", "ci", "verify-088-access-phase5.sql"), "utf8");
    for (const d of documented) {
      const [t, p] = d.split(".");
      expect(verify, `${d} must be in the verify allow-list`).toContain(`('${t}', '${p}')`);
    }
  });

  it("flips the tier and grant floor of exactly what the TS catalogue marks database", () => {
    const flipped = [...migration.matchAll(/\('([a-z.-]+)', 'agent', 'database'\)/g)].map((m) => m[1]);
    expect(flipped.length).toBeGreaterThan(15);
    for (const k of flipped) {
      const c = CAPABILITIES.find((x) => x.key === k)!;
      expect(c.enforcedBy, k).toBe("database");
      expect(c.minGrantRole, k).toBe("agent");
    }
  });

  it("hides pending_edit: the column is dropped and the side table has no client write", () => {
    expect(migration).toContain("DROP COLUMN IF EXISTS pending_edit");
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS public.approval_pending_edits");
    expect(migration).toMatch(/REVOKE ALL ON public\.approval_pending_edits FROM PUBLIC, anon, authenticated;\s+GRANT SELECT ON/);
    const sel = migration.slice(migration.indexOf("CREATE POLICY approval_pending_edits_select"));
    expect(sel.slice(0, 300)).toContain("approvals.review");
    expect(sel.slice(0, 300)).toContain("proposed_by = auth.uid()");
  });
});

// ------------------------------------------------------------
// The route source must match the table: no route file may go back to
// `requireRole(` (except the owner-only ones), and the capabilities a
// route file asks for must be exactly the ones the table lists for it.
// ------------------------------------------------------------
const API_DIR = join(process.cwd(), "src", "app", "api");

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      routeFiles(p, out);
    } else if (name === "route.ts") {
      out.push(p);
    }
  }
  return out;
}

const stripComments = (src: string) =>
  src
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join("\n");

const routeKey = (file: string) =>
  relative(API_DIR, file).split(sep).join("/").replace(/\/route\.ts$/, "");

const ROUTES = routeFiles(API_DIR)
  .map((file) => ({ file, key: routeKey(file), src: stripComments(readFileSync(file, "utf8")) }))
  // /api/v1 authenticates with API-key scopes and is out of scope.
  .filter((r) => !r.key.startsWith("v1/") && r.key !== "v1");

/** Owner-only routes: the one legitimate use of requireRole. */
const OWNER_ONLY_ROUTES = new Set([
  "account/transfer-ownership",
  "account/export",
  "account/deletion",
  "account/support-access",
  "account/support-access/[id]",
]);

/**
 * Admin-and-up on purpose, not a capability somebody could grant further down: erasing a contact cannot be undone,
 * so it must not follow contacts.edit (see the route's header and migration 250).
 */
const ADMIN_ONLY_ROUTES = new Set(["contacts/[id]/erase"]);

describe("route handlers use capabilities, not role floors", () => {
  it("finds the route files", () => {
    expect(ROUTES.length).toBeGreaterThan(50);
  });

  it("has no requireRole( left except the owner-only and admin-only routes listed above", () => {
    const offenders: string[] = [];
    for (const r of ROUTES) {
      const calls = [...r.src.matchAll(/requireRole\(\s*(['"])(\w+)\1\s*\)/g)];
      const anyCall = /requireRole\(/.test(r.src);
      if (!anyCall) continue;
      const ownerOnly =
        OWNER_ONLY_ROUTES.has(r.key) && calls.length > 0 && calls.every((c) => c[2] === "owner");
      const adminOnly =
        ADMIN_ONLY_ROUTES.has(r.key) && calls.length > 0 && calls.every((c) => c[2] === "admin");
      if (!ownerOnly && !adminOnly) offenders.push(r.key);
    }
    expect(offenders).toEqual([]);
  });

  it("asks for exactly the capabilities the parity table lists, per route", () => {
    const tableCaps = new Map<string, Set<string>>();
    for (const r of [...ROUTE_ROWS, ...TIGHTENED_ROWS]) {
      const set = tableCaps.get(r.where) ?? new Set<string>();
      for (const c of capsOf(r)) set.add(c);
      tableCaps.set(r.where, set);
    }

    const problems: string[] = [];
    for (const r of ROUTES) {
      // New with this feature, no legacy floor to compare against (the
      // audit routes, migration 082, are new as well). Sembang (migration
      // 098) is a brand new feature end to end, same reasoning as
      // menu.sembang's UI_ONLY_ALLOW_LIST entry above.
      if (
        r.key.startsWith("account/roles") ||
        r.key.startsWith("account/capabilities") ||
        // The Inbox's Back Office link (an address and a switch from the server's settings): menu.inbox is a UI-only menu
        // capability, not a route floor, so nothing to compare against.
        r.key === "account/back-office-link" ||
        // The ticket form designer (migration 270): new, and it asks for the capability its tables already need (ticket_field_definitions above).
        r.key === "account/ticket-form" ||
        r.key.startsWith("account/audit") ||
        r.key.startsWith("account/approvals") ||
        r.key.startsWith("integrations/jira") ||
        r.key.startsWith("account/sla") ||
        r.key.startsWith("sembang/") ||
        // Migration 116: Incident Reporting is a brand new feature end to
        // end, same reasoning as the entries above — no legacy floor to
        // preserve for a route that did not exist before this feature.
        // Migration 122/123 extends it with escalation-policy/-recipient
        // settings routes under account/incidents/* — same reasoning.
        r.key.startsWith("incidents") ||
        r.key.startsWith("account/incidents") ||
        // Doc Sign (migration 157): brand new, same reasoning.
        r.key.startsWith("sign/")
      ) {
        continue;
      }

      const used = new Set<string>();
      for (const m of r.src.matchAll(/require(?:Any)?Capability\(\s*(\[[^\]]*\]|'[^']*'|"[^"]*")(?:\s*,\s*(?:'[^']*'|"[^"]*"))*\s*\)/g)) {
        for (const k of m[0].matchAll(/['"]([a-z][a-z0-9.-]*)['"]/g)) used.add(k[1]);
      }
      for (const m of r.src.matchAll(/assertCapability\(\s*\w+\s*,\s*['"]([a-z][a-z0-9.-]*)['"]\s*\)/g)) {
        used.add(m[1]);
      }
      for (const m of r.src.matchAll(/capabilities\.has\(\s*['"]([a-z][a-z0-9.-]*)['"]\s*\)/g)) {
        used.add(m[1]);
      }

      // Every role holds these two by default, so they add no floor to compare (reviewer-visibility.test.ts proves where they apply).
      used.delete("members.view");
      used.delete("channels.view-all");

      const expected = tableCaps.get(r.key);
      if (used.size === 0) {
        if (expected) problems.push(`${r.key}: table lists ${[...expected]} but the route asks for no capability`);
        continue;
      }
      if (!expected) {
        problems.push(`${r.key}: asks for ${[...used]} but is not in the parity table`);
        continue;
      }
      const a = [...used].sort().join(",");
      const b = [...expected].sort().join(",");
      if (a !== b) problems.push(`${r.key}: route asks for [${a}] but the table lists [${b}]`);
    }
    expect(problems).toEqual([]);
  });
});

// ------------------------------------------------------------
// No route may use a weaker check than the table it writes with the user's
// own database session. Each entry: the route, the table it writes through
// `ctx.supabase` / `supabase` (RLS applies) and the capabilities the table's
// policy accepts for that write. The route must ask for one of them (a weaker
// route check would let a person reach a write the database then refuses).
// ------------------------------------------------------------
const ROUTE_TABLE_WRITES: readonly { route: string; table: string; needs: readonly string[] }[] = [
  { route: "account", table: "accounts", needs: ["settings.workspace"] },
  { route: "account/invitations", table: "account_invitations", needs: ["members.invite"] },
  { route: "account/invitations/[id]", table: "account_invitations", needs: ["members.invite"] },
  { route: "account/teams", table: "teams", needs: ["teams.manage"] },
  { route: "account/teams/[id]", table: "teams", needs: ["teams.manage"] },
  { route: "account/teams/[id]/members", table: "team_members", needs: ["teams.manage"] },
  { route: "account/teams/[id]/members/[userId]", table: "team_members", needs: ["teams.manage"] },
  { route: "account/api-keys", table: "api_keys", needs: ["api.manage"] },
  { route: "ai/config", table: "ai_configs", needs: ["ai.configure"] },
  { route: "ai/connections", table: "ai_connections", needs: ["ai.configure"] },
  { route: "ai/routing", table: "ai_task_routing", needs: ["ai.configure"] },
  { route: "ai/autoreply/[conversationId]", table: "conversations", needs: ["conversations.manage"] },
  { route: "comments/[id]", table: "comments", needs: ["comments.moderate"] },
  { route: "knowledge/collections", table: "knowledge_collections", needs: ["knowledge.manage"] },
  { route: "knowledge/collections/[id]", table: "knowledge_collections", needs: ["knowledge.manage"] },
  { route: "knowledge/gaps/[id]", table: "knowledge_gaps", needs: ["knowledge.draft", "knowledge.publish"] },
  { route: "knowledge", table: "ai_knowledge_documents", needs: ["knowledge.draft", "knowledge.publish"] },
  { route: "knowledge/[id]", table: "ai_knowledge_documents", needs: ["knowledge.draft", "knowledge.publish"] },
  { route: "knowledge/[id]/resync", table: "knowledge_sources", needs: ["knowledge.draft", "knowledge.publish"] },
  { route: "whatsapp/react", table: "message_reactions", needs: ["messages.send"] },
  { route: "whatsapp/send", table: "conversations", needs: ["messages.send", "conversations.manage"] },
  { route: "whatsapp/config", table: "whatsapp_config", needs: ["channels.manage"] },
  { route: "whatsapp/templates/[id]", table: "message_templates", needs: ["channels.manage"] },
  { route: "quick-replies", table: "quick_replies", needs: ["snippets.manage", "snippets.propose"] },
];

describe("routes are never weaker than the table policy behind them", () => {
  const routeCaps = (key: string): Set<string> => {
    const set = new Set<string>();
    for (const r of [...ROUTE_ROWS, ...TIGHTENED_ROWS]) {
      if (r.where === key) for (const c of capsOf(r)) set.add(c);
    }
    return set;
  };

  for (const w of ROUTE_TABLE_WRITES) {
    it(`${w.route} -> ${w.table}`, () => {
      const caps = routeCaps(w.route);
      expect(caps.size, `${w.route} is missing from the route table`).toBeGreaterThan(0);
      const ok = new Set(w.needs);
      expect(
        [...caps].some((c) => ok.has(c)),
        `${w.route} asks for ${[...caps]} but ${w.table} needs ${w.needs}`,
      ).toBe(true);
    });
  }
});
