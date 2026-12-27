// ============================================================
// Settings > Platform > Backups (migration 260).
//
// The app only reads and writes the backup tables. The work is done by
// scripts/halo-backup.sh, which the server's cron starts every minute; the app
// never runs a command and never sees the backup password.
// ============================================================

export type BackupKind = 'scheduled' | 'manual' | 'check' | 'remove' | 'keep_newest'
export type BackupStatus = 'queued' | 'running' | 'ok' | 'failed'

export interface BackupSettings {
  /** HH:MM in `timezone`. */
  run_at: string
  timezone: string
  keep_days: number
  alerts_enabled: boolean
  agent_seen_at: string | null
  store_mb: number | null
}

export interface BackupSnapshot {
  id: string
  taken_at: string
  kind: 'scheduled' | 'manual' | null
  facts: { workspaces?: number; contacts?: number; conversations?: number; messages?: number } | null
  checked_at: string | null
  check_ok: boolean | null
}

export interface BackupRequest {
  id: string
  kind: BackupKind
  snapshot_id: string | null
  keep_count: number | null
  status: BackupStatus
  message: string | null
  requested_at: string
  started_at: string | null
  finished_at: string | null
  /** The operator's email; null for the schedule and for the server's command line. */
  requested_by: string | null
}

export interface BackupWorkspace {
  id: string
  name: string
  backups: number
  newest: string | null
  oldest: string | null
}

export interface BackupOverview {
  settings: BackupSettings
  /** Newest first. */
  snapshots: BackupSnapshot[]
  /** Newest first, at most 20. */
  requests: BackupRequest[]
  workspaces: BackupWorkspace[]
  /** Whether this server can send the failure emails at all. */
  email_ready: boolean
}

/** The privacy page promises removal from backups within 45 days; the hosting provider's own copies add about two weeks to these. */
export const KEEP_DAYS_OPTIONS = [7, 14, 30] as const
export const KEEP_NEWEST_OPTIONS = [3, 7, 14] as const

const RUN_AT = /^([01]\d|2[0-3]):[0-5]\d$/
const SNAPSHOT_ID = /^[0-9a-f]{64}$/

export function parseBackupSettings(body: unknown): { run_at: string; keep_days: number; alerts_enabled: boolean } | null {
  const b = body as Record<string, unknown> | null
  if (!b || typeof b.run_at !== 'string' || !RUN_AT.test(b.run_at)) return null
  if (typeof b.keep_days !== 'number' || !Number.isInteger(b.keep_days) || b.keep_days < 7 || b.keep_days > 30) return null
  if (typeof b.alerts_enabled !== 'boolean') return null
  return { run_at: b.run_at, keep_days: b.keep_days, alerts_enabled: b.alerts_enabled }
}

export type BackupAsk =
  | { kind: 'manual' }
  | { kind: 'check' | 'remove'; snapshot_id: string }
  | { kind: 'keep_newest'; keep_count: number }

export function parseBackupAsk(body: unknown): BackupAsk | null {
  const b = body as Record<string, unknown> | null
  switch (b?.kind) {
    case 'manual':
      return { kind: 'manual' }
    case 'check':
    case 'remove':
      return typeof b.snapshot_id === 'string' && SNAPSHOT_ID.test(b.snapshot_id) ? { kind: b.kind, snapshot_id: b.snapshot_id } : null
    case 'keep_newest':
      return typeof b.keep_count === 'number' && Number.isInteger(b.keep_count) && b.keep_count >= 1 && b.keep_count <= 30
        ? { kind: 'keep_newest', keep_count: b.keep_count }
        : null
    default:
      return null
  }
}

export function isBusy(requests: Pick<BackupRequest, 'status'>[]): boolean {
  return requests.some((r) => r.status === 'queued' || r.status === 'running')
}

/** The server's helper reports every minute, except while it is working on something long. */
export function isAgentQuiet(o: Pick<BackupOverview, 'settings' | 'requests'>, now: number = Date.now()): boolean {
  const seen = o.settings.agent_seen_at ? Date.parse(o.settings.agent_seen_at) : 0
  const working = o.requests.some((r) => r.status === 'running')
  return now - seen > (working ? 60 : 5) * 60_000
}

/** The newest backup is over 26 hours old, so a night was missed. */
export function isOverdue(snapshots: Pick<BackupSnapshot, 'taken_at'>[], now: number = Date.now()): boolean {
  return snapshots.length > 0 && now - Date.parse(snapshots[0].taken_at) > 26 * 3_600_000
}

export function lastRequest(requests: BackupRequest[], kinds: BackupKind[]): BackupRequest | undefined {
  return requests.find((r) => kinds.includes(r.kind) && (r.status === 'ok' || r.status === 'failed'))
}

// ---- the emails ----

export interface BackupAlertsDue {
  failures: { id: string; kind: 'scheduled' | 'check'; message: string | null; finished_at: string }[]
  overdue: boolean
  newest: string | null
  timezone: string
  recipients: string[]
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** English, like the other emails the platform sends as itself. */
export function buildBackupAlertEmail(due: BackupAlertsDue, url: string): { subject: string; html: string; text: string } {
  const when = (iso: string) =>
    new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: due.timezone }).format(new Date(iso))
  const lines = due.failures.map((f) =>
    f.kind === 'check'
      ? `The weekly restore check failed on ${when(f.finished_at)}: ${f.message ?? 'no reason given'}.`
      : `The nightly backup failed on ${when(f.finished_at)}: ${f.message ?? 'no reason given'}.`,
  )
  if (due.overdue) {
    lines.push(
      due.newest
        ? `There has been no new backup since ${when(due.newest)}. The backup job on the server may have stopped.`
        : 'There is no backup yet. The backup job on the server may not be set up.',
    )
  }
  const last = due.newest && !due.overdue ? `The newest backup Halo has is from ${when(due.newest)}.` : ''
  const subject = due.failures.some((f) => f.kind === 'scheduled') || due.overdue ? 'Halo backup needs attention' : 'Halo backup restore check failed'
  const paragraphs = ['Hello,', ...lines, last, 'Open Backups in Halo to see what happened and to start a new one:'].filter(Boolean)
  return {
    subject,
    text: [...paragraphs, url].join('\n\n'),
    html: `<!DOCTYPE html><html lang="en"><body style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#374151;">${paragraphs
      .map((p) => `<p>${esc(p)}</p>`)
      .join('')}<p><a href="${esc(url)}">${esc(url)}</a></p></body></html>`,
  }
}
