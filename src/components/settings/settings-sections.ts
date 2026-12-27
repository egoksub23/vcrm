import {
  Bot,
  Building2,
  CalendarClock,
  ClipboardCheck,
  ClipboardList,
  Coins,
  ClipboardSignature,
  DatabaseBackup,
  FileSignature,
  History,
  KeyRound,
  LayoutGrid,
  MessageSquare,
  Palette,
  Plug,
  PlugZap,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SwatchBook,
  User,
  UsersRound,
  Zap,
  type LucideIcon,
} from 'lucide-react';

/**
 * Settings information architecture for the redesigned page.
 *
 * The flat tab strip became a grouped left rail with a new Overview
 * landing. The URL query param stays `?tab=` (deep-linkable, and it
 * keeps the existing links in sidebar.tsx / header.tsx working) — we
 * just map the old values onto the new sections.
 */
export const SETTINGS_SECTIONS = [
  'overview',
  'profile',
  'security',
  'appearance',
  'workspace',
  'channels',
  'chat',
  'macros',
  'ai',
  'ticket-form',
  'deals',
  'sla',
  'incidents',
  'sign',
  'compliance',
  'status-colors',
  'team',
  'roles',
  'approvals',
  'audit',
  'integrations',
  'api',
  'backups',
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

export const DEFAULT_SECTION: SettingsSection = 'overview';

/** Rail grouping. `adminOnly` items are hidden for non-admins. */
export interface SectionMeta {
  id: SettingsSection;
  label: string;
  icon: LucideIcon;
  group: 'top' | 'account' | 'workspace' | 'platform';
  /**
   * Capability needed to see this section in the rail (and to open it by
   * URL). Sections without one stay visible to everyone who can open
   * Settings at all (menu.settings guards the whole page).
   */
  capability?: string;
  /**
   * For platform operators only (migration 132): a separate population from
   * the account roles, so no role of a workspace can open it.
   */
  platformOnly?: boolean;
}

export const SECTION_META: Record<SettingsSection, SectionMeta> = {
  overview: { id: 'overview', label: 'Overview', icon: LayoutGrid, group: 'top' },
  profile: { id: 'profile', label: 'Your profile', icon: User, group: 'account' },
  security: { id: 'security', label: 'Login & security', icon: Shield, group: 'account' },
  appearance: { id: 'appearance', label: 'Appearance', icon: Palette, group: 'account' },
  workspace: { id: 'workspace', label: 'Workspace', icon: Building2, group: 'workspace', capability: 'settings.workspace' },
  channels: { id: 'channels', label: 'Channels', icon: PlugZap, group: 'workspace' },
  chat: { id: 'chat', label: 'Chat settings', icon: MessageSquare, group: 'workspace' },
  macros: { id: 'macros', label: 'Macros', icon: Zap, group: 'workspace' },
  ai: { id: 'ai', label: 'Halo AI', icon: Bot, group: 'workspace', capability: 'ai.configure' },
  'ticket-form': { id: 'ticket-form', label: 'Ticket form', icon: ClipboardList, group: 'workspace' },
  deals: { id: 'deals', label: 'Deals & currency', icon: Coins, group: 'workspace' },
  // Migration 086: Settings > SLA & business hours (sla.configure).
  sla: { id: 'sla', label: 'SLA & business hours', icon: CalendarClock, group: 'workspace', capability: 'sla.configure' },
  // Migration 122/123: Settings > Incidents (incidents.manage) — escalation
  // timers/recipients and the 24/7 incident contact.
  incidents: { id: 'incidents', label: 'Incidents', icon: ShieldAlert, group: 'workspace', capability: 'incidents.manage' },
  // Doc Sign (migration 157): Settings > Doc Sign (sign.settings). The operator's `sign` flag removes
  // every sign.* capability, so the tab is absent for a workspace that does not have Doc Sign.
  sign: { id: 'sign', label: 'Secure Sign', icon: FileSignature, group: 'workspace', capability: 'sign.settings' },
  // Compliance requests (migration 183): Settings > Compliance (compliance.manage). The operator's `compliance` flag removes every compliance.*
  // capability, so the tab is absent for a workspace that does not have it.
  compliance: { id: 'compliance', label: 'Compliance', icon: ClipboardSignature, group: 'workspace', capability: 'compliance.manage' },
  'status-colors': { id: 'status-colors', label: 'Status colors', icon: SwatchBook, group: 'workspace' },
  team: { id: 'team', label: 'Team', icon: UsersRound, group: 'workspace' },
  roles: { id: 'roles', label: 'Roles & permissions', icon: ShieldCheck, group: 'workspace', capability: 'roles.manage' },
  approvals: { id: 'approvals', label: 'Approvals', icon: ClipboardCheck, group: 'workspace', capability: 'approvals.review' },
  audit: { id: 'audit', label: 'Audit log', icon: History, group: 'workspace', capability: 'audit.view' },
  // Migration 085: Settings > Integrations > Jira (jira.connect).
  integrations: { id: 'integrations', label: 'Integrations', icon: Plug, group: 'workspace', capability: 'jira.connect' },
  api: { id: 'api', label: 'API keys', icon: KeyRound, group: 'workspace', capability: 'api.manage' },
  // Migration 260: the backups of the whole server, every workspace together.
  backups: { id: 'backups', label: 'Backups', icon: DatabaseBackup, group: 'platform', platformOnly: true },
};

export const RAIL_GROUPS: { label: string | null; group: SectionMeta['group'] }[] = [
  { label: null, group: 'top' },
  { label: 'Account', group: 'account' },
  { label: 'Workspace', group: 'workspace' },
  { label: 'Platform', group: 'platform' },
];

/** May the caller see / open `section`? (Pure: pass a capability check, and whether they are a platform operator.) */
export function canSeeSection(
  section: SettingsSection,
  has: (cap: string) => boolean,
  isPlatformAdmin = false,
): boolean {
  if (SECTION_META[section].platformOnly) return isPlatformAdmin;
  const cap = SECTION_META[section].capability;
  return !cap || has(cap);
}

/** The sections the caller may see, in rail order. */
export function visibleSections(
  has: (cap: string) => boolean,
  isPlatformAdmin = false,
): SettingsSection[] {
  return SETTINGS_SECTIONS.filter((s) => canSeeSection(s, has, isPlatformAdmin));
}

function isSection(value: string | null): value is SettingsSection {
  return !!value && (SETTINGS_SECTIONS as readonly string[]).includes(value);
}

/**
 * Resolve a raw `?tab=` value to a section. Legacy tabs from the old
 * flat layout collapse onto their new home (`custom-fields` → Custom
 * fields; `tags` is a section of its own again). Anything unknown falls
 * back to the Overview landing.
 */
export function resolveSection(raw: string | null): SettingsSection {
  // Quick replies, tags, labels, custom fields merged into Chat settings.
  if (raw === 'quick-replies' || raw === 'tags' || raw === 'labels' || raw === 'fields' || raw === 'custom-fields') return 'chat';
  // Team members and Teams merged into one Team section (two views).
  if (raw === 'members' || raw === 'teams') return 'team';
  // Response time merged into SLA & business hours (third tab).
  if (raw === 'response-time') return 'sla';
  // WhatsApp templates moved under Channels → WhatsApp → Templates.
  if (raw === 'whatsapp' || raw === 'templates') return 'channels';
  if (isSection(raw)) return raw;
  return DEFAULT_SECTION;
}

/** The tabs inside SLA & business hours, response-time being a third tab. */
export const SLA_VIEWS = ['hours', 'policies', 'response-time'] as const;
export type SlaView = (typeof SLA_VIEWS)[number];

/**
 * Which SLA tab to open. `?view=` wins; `?tab=response-time` (legacy
 * standalone section) also opens that tab.
 */
export function resolveSlaView(tab: string | null, view: string | null): SlaView {
  if (view === 'hours' || view === 'policies' || view === 'response-time') return view;
  if (tab === 'response-time') return 'response-time';
  return 'hours';
}

/** The tabs inside Chat settings, which were sections of their own. */
export const CHAT_VIEWS = ['quick-replies', 'tags', 'labels', 'fields'] as const;
export type ChatView = (typeof CHAT_VIEWS)[number];

/**
 * Which Chat settings tab to open. `?view=` wins; otherwise the legacy
 * tab that got the person here (`?tab=tags`) decides.
 */
export function resolveChatView(tab: string | null, view: string | null): ChatView {
  const wanted = [view, tab === 'custom-fields' ? 'fields' : tab];
  return CHAT_VIEWS.find((v) => v === wanted[0]) ?? CHAT_VIEWS.find((v) => v === wanted[1]) ?? 'quick-replies';
}

/** The two views of the merged Team section. */
export type TeamView = 'members' | 'teams';

/**
 * Which Team view to show. `?view=` wins; otherwise the legacy tab that
 * got the person here decides (`?tab=teams` opens Teams, `?tab=members`
 * and everything else open Members).
 */
export function resolveTeamView(
  tab: string | null,
  view: string | null,
): TeamView {
  if (view === 'teams' || view === 'members') return view;
  return tab === 'teams' ? 'teams' : 'members';
}
