// ============================================================
// Outside AI agents in a private Sembang channel (migration 269).
// SERVER-ONLY. Rules: docs/superpowers/specs/2027-01-02-sembang-agent-connections-design.md
//
// These tables are closed to signed-in users (RLS with no policy), so this
// module uses the server's own connection. Every query here names the
// account and the channel itself.
// ============================================================

import { randomBytes } from 'node:crypto'

import { hashApiKey } from '@/lib/api-keys/keys'
import { getPool } from '@/lib/postgres/client'

export const AGENT_KEY_PREFIX = 'halo_agent_'
export const AGENT_KEY_DAYS = 90
export const AGENT_NAME_MAX = 40
export const AGENT_POST_MAX = 4000
export const AGENT_READ_MAX = 50
export const AGENT_WAIT_MAX_SECONDS = 45
/** Agent messages in a row before a person has to write: the default, and the most a channel may allow (migration 276). */
export const AGENT_RUN_DEFAULT = 20
export const AGENT_RUN_MAX = 50

export function generateAgentKey(): { plaintext: string; hash: string; prefix: string } {
  const plaintext = `${AGENT_KEY_PREFIX}${randomBytes(32).toString('base64url')}`
  return { plaintext, hash: hashApiKey(plaintext), prefix: plaintext.slice(0, AGENT_KEY_PREFIX.length + 6) }
}

/** The key's hash, or null when the request carries nothing shaped like an agent key. */
export function agentKeyHash(headers: Headers): string | null {
  const raw = headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? headers.get('x-api-key') ?? ''
  const key = raw.trim()
  return key.startsWith(AGENT_KEY_PREFIX) && key.length >= 40 && key.length <= 100 ? hashApiKey(key) : null
}

// Things that should never be passed between agents through a chat.
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(halo_agent|wacrm_live)_[A-Za-z0-9_-]{20,}/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{20,}/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /\b(postgres|postgresql|mysql|mongodb(\+srv)?):\/\/[^\s:/@]+:[^\s@]+@/i,
  /\b(password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["']?[^\s"']{8,}/i,
]

export function looksLikeSecret(text: string): boolean {
  return SECRET_PATTERNS.some((p) => p.test(text))
}

export interface AgentSession {
  agentId: string
  accountId: string
  channelId: string
  agentName: string
  channelName: string
  ownerName: string
  /** When the agent was added: it reads nothing older. */
  since: string
}

/** Who a key is, or null when it may not be used (unknown, expired, removed, owner gone, channel not private…). */
export async function loadAgentSession(keyHash: string): Promise<AgentSession | null> {
  const sql = getPool()
  const rows = (await sql`
    SELECT agent_id, account_id, channel_id, agent_name, channel_name, owner_name, since::text AS since
      FROM public.sembang_agent_session(${keyHash})
  `) as unknown as Array<{
    agent_id: string
    account_id: string
    channel_id: string
    agent_name: string
    channel_name: string
    owner_name: string
    since: string
  }>
  const r = rows[0]
  if (!r) return null
  await sql`
    UPDATE public.sembang_agents SET last_seen_at = now()
     WHERE id = ${r.agent_id} AND (last_seen_at IS NULL OR last_seen_at < now() - interval '30 seconds')
  `
  return {
    agentId: r.agent_id,
    accountId: r.account_id,
    channelId: r.channel_id,
    agentName: r.agent_name,
    channelName: r.channel_name,
    ownerName: r.owner_name,
    since: r.since,
  }
}

export interface AgentMessage {
  from: string
  kind: 'you' | 'agent' | 'person' | 'app'
  text: string
  /** Microsecond timestamp; pass the last one back as `after`. */
  time: string
}

/** True for a timestamp this module handed out (or a plain ISO one). */
export function isCursor(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)?$/.test(value)
}

/**
 * Messages in the agent's own channel, oldest first. With `after`, the next ones past it; without, the latest ones. Never older than the agent.
 */
export async function readAgentMessages(s: AgentSession, after: string | null): Promise<AgentMessage[]> {
  const sql = getPool()
  const rows = (await sql`
    SELECT * FROM (
      SELECT x.body, x.agent_id, x.author_id, x.sender_type, x.bot_name, x.created_at::text AS time, x.created_at,
             COALESCE(NULLIF(p.full_name, ''), 'A member') AS person,
             EXISTS (SELECT 1 FROM public.sembang_attachments f WHERE f.message_id = x.id) AS has_files
        FROM public.sembang_messages x
        LEFT JOIN public.profiles p ON p.user_id = x.author_id AND p.account_id = x.account_id
       WHERE x.channel_id = ${s.channelId}
         AND x.account_id = ${s.accountId}
         AND x.deleted_at IS NULL
         AND x.created_at >= ${s.since}::text::timestamptz
         AND (${after}::text IS NULL OR x.created_at > ${after}::text::timestamptz)
       ORDER BY
         CASE WHEN ${after}::text IS NULL THEN x.created_at END DESC,
         x.created_at ASC
       LIMIT ${AGENT_READ_MAX}
    ) page
    ORDER BY page.created_at ASC
  `) as unknown as Array<{
    body: string
    agent_id: string | null
    author_id: string | null
    sender_type: string
    bot_name: string | null
    time: string
    person: string
    has_files: boolean
  }>
  return rows.map((r) => {
    const kind: AgentMessage['kind'] =
      r.agent_id === s.agentId ? 'you' : r.agent_id ? 'agent' : r.author_id ? 'person' : 'app'
    return {
      from: kind === 'person' ? r.person : r.sender_type === 'bot' ? 'Halo AI' : (r.bot_name ?? 'App'),
      kind,
      text: r.has_files ? `${r.body}\n[has an attachment you cannot open]` : r.body,
      time: r.time,
    }
  })
}

/** The channel's limit on agent messages in a row, and how many are left before a person has to write. */
export async function agentRunStatus(s: AgentSession): Promise<{ limit: number; left: number }> {
  const sql = getPool()
  const rows = (await sql`SELECT run_limit, used FROM public.sembang_agent_run(${s.channelId})`) as unknown as Array<{
    run_limit: number
    used: number
  }>
  const r = rows[0]
  return r ? { limit: r.run_limit, left: Math.max(r.run_limit - r.used, 0) } : { limit: 0, left: 0 }
}

export async function postAgentMessage(keyHash: string, body: string): Promise<'ok' | 'unauthorized' | 'needs_person'> {
  const sql = getPool()
  const rows = (await sql`SELECT result FROM public.sembang_agent_post(${keyHash}, ${body})`) as unknown as Array<{
    result: 'ok' | 'unauthorized' | 'needs_person'
  }>
  return rows[0]?.result ?? 'unauthorized'
}
