// The Channel Health log and its summary. The last part runs on a real
// PostgreSQL when PG_TEST_URL is set, in its own schema, which it drops:
//   PG_TEST_URL=postgres://user@127.0.0.1:5432/scratch npx vitest run src/lib/channels
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/postgres/db', async (orig) => ({
  ...(await orig<typeof import('@/lib/postgres/db')>()),
  createAdminPgDb: () => {
    if (!h.db) throw new Error('no database')
    return h.db
  },
}))
vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: async () => ({ accountId: 'acct-1' }),
  toErrorResponse: () => new Response('{}', { status: 500 }),
}))

import { GET } from '@/app/api/account/channels/health/route'
import { PgDb } from '@/lib/postgres/db'
import { getChannelHealth, recordChannelEvent, recordChannelFailure, trackInbound } from './health'

beforeEach(() => {
  h.db = null
})

describe('when the log is unavailable', () => {
  beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => undefined))

  it('recording never throws', async () => {
    await expect(recordChannelEvent('a', 'whatsapp', 'message')).resolves.toBeUndefined()
  })

  it('a refused write is reported in the server log', async () => {
    h.db = { from: () => ({ insert: async () => ({ error: { message: 'relation does not exist' } }) }) }
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    await recordChannelEvent('a', 'line', 'message')
    expect(console.error).toHaveBeenCalledWith(expect.any(String), 'line', 'event:', 'relation does not exist')
  })

  it('the page gets an error, never an empty list that reads as "no activity"', async () => {
    expect((await GET()).status).toBe(500)
  })

  it('an exception in the handler still reaches the caller', async () => {
    await expect(trackInbound('a', 'line', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
  })
})

const url = process.env.PG_TEST_URL
describe.skipIf(!url)('on a real database', () => {
  const schema = 'channel_health_test'
  const A = '00000000-0000-0000-0000-00000000000a'
  const B = '00000000-0000-0000-0000-00000000000b'
  const sql = url ? postgres(url, { max: 2, onnotice: () => undefined, connection: { search_path: schema } }) : null!

  beforeAll(async () => {
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE; CREATE SCHEMA ${schema};
      CREATE TABLE ${schema}.channel_webhook_events (
        id uuid DEFAULT gen_random_uuid() PRIMARY KEY, account_id uuid NOT NULL, channel text NOT NULL,
        event_type text NOT NULL, status text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'error')),
        error_code text, error_msg text, created_at timestamptz NOT NULL DEFAULT now())`)
  })
  beforeEach(async () => {
    h.db = new PgDb(sql, schema)
    await sql`TRUNCATE channel_webhook_events`
  })
  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await sql.end()
  })

  it('counts the last 24 hours per channel, for one workspace only', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    await recordChannelEvent(A, 'whatsapp', 'message')
    await recordChannelEvent(A, 'whatsapp', 'status')
    await recordChannelFailure(A, 'whatsapp', '131026', { message: 'x'.repeat(1000) }, 'status')
    await recordChannelEvent(A, 'web_widget', 'message')
    await recordChannelEvent(B, 'line', 'message')
    await sql`INSERT INTO channel_webhook_events (account_id, channel, event_type, created_at)
              VALUES (${A}, 'email', 'message', now() - interval '25 hours')`

    const rows = await getChannelHealth(A)
    expect(rows.map(({ channel, total_24h, errors_24h }) => ({ channel, total_24h, errors_24h }))).toEqual([
      { channel: 'web_widget', total_24h: 1, errors_24h: 0 },
      { channel: 'whatsapp', total_24h: 3, errors_24h: 1 },
    ])
    expect(Date.now() - Date.parse(rows[0].last_event_at!)).toBeLessThan(60_000)
    const [{ error_msg }] = await sql`SELECT error_msg FROM channel_webhook_events WHERE status = 'error'`
    expect(error_msg).toHaveLength(300)
  })

  it('tidies up only this channel’s events older than a week', async () => {
    await sql`INSERT INTO channel_webhook_events (account_id, channel, event_type, created_at) VALUES
      (${A}, 'line', 'message', now() - interval '8 days'),
      (${A}, 'line', 'message', now() - interval '6 days'),
      (${B}, 'line', 'message', now() - interval '8 days')`
    vi.spyOn(Math, 'random').mockReturnValue(0)
    await recordChannelEvent(A, 'line', 'message')
    const left = await sql`SELECT account_id, count(*)::int AS n FROM channel_webhook_events GROUP BY 1 ORDER BY 1`
    expect(left.map((r) => r.n)).toEqual([2, 1])
  })
})
