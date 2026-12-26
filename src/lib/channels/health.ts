import { createAdminPgDb } from '@/lib/postgres/db'

export type ChannelType =
  | 'whatsapp'
  | 'telegram'
  | 'line'
  | 'messenger'
  | 'instagram'
  | 'email'
  | 'gmail'
  | 'tiktok'
  | 'vircle_chat'
  | 'web_widget'

export interface ChannelHealthRow {
  channel: ChannelType
  total_24h: number
  errors_24h: number
  last_event_at: string | null
}

type ChannelEventType = 'message' | 'status' | 'error' | 'other'

/** The panel reads 24 hours; a week is kept so a recent problem can still be looked into. */
const KEEP_DAYS = 7
const MAX_ERROR_LENGTH = 300

function errorText(err: unknown): string | undefined {
  if (err === undefined || err === null) return undefined
  if (typeof err === 'string') return err
  const message = (err as { message?: unknown }).message
  return typeof message === 'string' ? message : String(err)
}

/**
 * Record one event (ok or error) for a channel. Best-effort: it never throws,
 * so a problem with the log can never cost a customer's message.
 */
export async function recordChannelEvent(
  accountId: string,
  channel: ChannelType,
  eventType: ChannelEventType,
  status: 'ok' | 'error' = 'ok',
  errorCode?: string,
  errorMsg?: string,
): Promise<void> {
  try {
    const admin = createAdminPgDb()
    // The query builder reports a failed write in `error`; it does not throw.
    const { error } = await admin.from('channel_webhook_events').insert({
      account_id: accountId,
      channel,
      event_type: eventType,
      status,
      error_code: errorCode ?? null,
      error_msg: errorMsg?.slice(0, MAX_ERROR_LENGTH) ?? null,
    })
    if (error) console.error('[channels/health] could not record a', channel, 'event:', error.message)

    // A small share of events tidy up the old ones, so the table stays small without a job.
    if (Math.random() < 0.01) {
      const cutoff = new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString()
      await admin
        .from('channel_webhook_events')
        .delete()
        .eq('account_id', accountId)
        .eq('channel', channel)
        .lt('created_at', cutoff)
    }
  } catch (err) {
    console.error('[channels/health] recordChannelEvent failed:', err)
  }
}

/** Record something that went wrong on a channel: `code` says where, `err` is the reason. */
export function recordChannelFailure(
  accountId: string,
  channel: ChannelType,
  code: string,
  err?: unknown,
  eventType: ChannelEventType = 'message',
): Promise<void> {
  return recordChannelEvent(accountId, channel, eventType, 'error', code, errorText(err))
}

/**
 * What became of one incoming message:
 *   'stored'  — it is in Halo;
 *   'skipped' — nothing to store (a repeat delivery, our own echo, a read receipt);
 *   { failed } — it was lost, wholly or in part, and why.
 */
export type InboundOutcome = 'stored' | 'skipped' | { failed: string; error?: unknown }

/**
 * Handle one incoming message and record exactly one event for what became of
 * it (none when it was skipped). An exception is recorded, then thrown on, so
 * callers behave as they did without the recording.
 */
export async function trackInbound(
  accountId: string,
  channel: ChannelType,
  handle: () => Promise<InboundOutcome>,
  eventType: ChannelEventType = 'message',
): Promise<void> {
  let outcome: InboundOutcome
  try {
    outcome = await handle()
  } catch (err) {
    await recordChannelFailure(accountId, channel, 'processing_failed', err, eventType)
    throw err
  }
  if (outcome === 'skipped') return
  if (outcome === 'stored') await recordChannelEvent(accountId, channel, eventType)
  else await recordChannelFailure(accountId, channel, outcome.failed, outcome.error, eventType)
}

/**
 * 24-hour summary for every channel that had at least one event for this
 * account. Counted in the database: a broadcast adds a row per recipient.
 * Throws when the log cannot be read, so the caller never mistakes that for
 * "no activity".
 */
export async function getChannelHealth(accountId: string): Promise<ChannelHealthRow[]> {
  const { sql } = createAdminPgDb()
  const rows = await sql<
    { channel: string; total_24h: number; errors_24h: number; last_event_at: Date | string }[]
  >`
    SELECT channel,
           count(*)::int AS total_24h,
           (count(*) FILTER (WHERE status = 'error'))::int AS errors_24h,
           max(created_at) AS last_event_at
      FROM channel_webhook_events
     WHERE account_id = ${accountId}
       AND created_at >= now() - interval '24 hours'
     GROUP BY channel
     ORDER BY max(created_at) DESC
  `
  return rows.map((row) => ({
    channel: row.channel as ChannelType,
    total_24h: row.total_24h,
    errors_24h: row.errors_24h,
    last_event_at: new Date(row.last_event_at).toISOString(),
  }))
}
