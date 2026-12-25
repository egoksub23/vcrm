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

export interface ChannelHealthRow {
  channel: ChannelType
  total_24h: number
  errors_24h: number
  last_event_at: string | null
}

/**
 * Record one webhook delivery event (ok or error) for a channel.
 * Always called inside `after()` — never on the hot path.
 */
export async function recordChannelEvent(
  accountId: string,
  channel: ChannelType,
  eventType: 'message' | 'status' | 'error' | 'other',
  status: 'ok' | 'error' = 'ok',
  errorCode?: string,
  errorMsg?: string,
): Promise<void> {
  try {
    const admin = createAdminPgDb()
    await admin.from('channel_webhook_events').insert({
      account_id: accountId,
      channel,
      event_type: eventType,
      status,
      error_code: errorCode ?? null,
      error_msg: errorMsg ?? null,
    })
  } catch (err) {
    // Health recording is best-effort — never let it throw.
    console.error('[channels/health] recordChannelEvent failed:', err)
  }
}

/**
 * Fetch 24-hour health summary for every channel that has had at least
 * one event for this account.
 */
export async function getChannelHealth(accountId: string): Promise<ChannelHealthRow[]> {
  const admin = createAdminPgDb()
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()

  const { data, error } = await admin
    .from('channel_webhook_events')
    .select('channel, status, created_at')
    .eq('account_id', accountId)
    .gte('created_at', since)
    .order('created_at', { ascending: false })

  if (error || !data) {
    console.error('[channels/health] getChannelHealth error:', error)
    return []
  }

  const map = new Map<string, ChannelHealthRow>()
  for (const row of data) {
    if (!map.has(row.channel)) {
      map.set(row.channel, {
        channel: row.channel as ChannelType,
        total_24h: 0,
        errors_24h: 0,
        last_event_at: row.created_at,
      })
    }
    const entry = map.get(row.channel)!
    entry.total_24h++
    if (row.status === 'error') entry.errors_24h++
    // events are DESC so the first one for each channel is the latest
    if (!entry.last_event_at || row.created_at > entry.last_event_at) {
      entry.last_event_at = row.created_at
    }
  }

  return Array.from(map.values())
}
