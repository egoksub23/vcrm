// Client sign-up, run through the real save route with Meta's API faked at fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeDb } from '@/lib/sign/service/fake-db'

const h = vi.hoisted(() => ({ db: null as unknown, allowed: true }))
vi.mock('@/lib/auth/account', () => {
  const ctx = async () => {
    if (!h.allowed) throw new Error('forbidden')
    return { accountId: 'acc', userId: 'u1', supabase: (h.db as FakeDb).client() }
  }
  return { requireCapability: ctx, getCurrentAccount: ctx, toErrorResponse: () => Response.json({}, { status: 403 }), UnauthorizedError: class extends Error {} }
})
vi.mock('@/lib/postgres/db', () => ({ createAdminPgDb: () => (h.db as FakeDb).client() }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s.slice(4), encrypt: (s: string) => `enc:${s}`, isLegacyFormat: () => false }))

import { GET, POST } from './route'

let db: FakeDb
let calls: { method: string; url: URL; auth: string | null; body: string | null }[]
let meta: Record<string, { status?: number; json: unknown }>

const good = { code: 'one-time', waba_id: '10', phone_number_id: '20', pin: '123456' }
const post = async (body: unknown) => {
  const res = await POST(new Request('http://localhost/api/x', { method: 'POST', body: JSON.stringify(body) }))
  return { status: res.status, json: await res.json() }
}
const called = (part: string) => calls.filter((c) => c.url.pathname.endsWith(part))

beforeEach(() => {
  h.allowed = true
  h.db = db = new FakeDb().seed('whatsapp_config', [])
  calls = []
  meta = {
    '/oauth/access_token': { json: { access_token: 'business-token', token_type: 'bearer' } },
    '/10/phone_numbers': { json: { data: [{ id: '20' }] } },
    '/20/register': { json: { success: true } },
    '/10/subscribed_apps': { json: { success: true } },
    '/20': { json: { id: '20', display_phone_number: '+60 12', verified_name: 'Client' } },
  }
  vi.stubEnv('META_APP_ID', 'app')
  vi.stubEnv('META_APP_SECRET', 'first,second')
  vi.stubEnv('META_WHATSAPP_SIGNUP_CONFIG_ID', 'cfg')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input)
    calls.push({ method: init.method ?? 'GET', url, auth: new Headers(init.headers).get('authorization'), body: (init.body as string) ?? null })
    const hit = Object.entries(meta).find(([path]) => url.pathname.endsWith(path))
    if (!hit) throw new Error(`unexpected call: ${input}`)
    return Response.json(hit[1].json, { status: hit[1].status ?? 200 })
  })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('client sign-up', () => {
  it('swaps the code for a business token, registers the number and saves it', async () => {
    const { status, json } = await post(good)
    expect(status).toBe(200)
    expect(json).toMatchObject({ success: true, registered: true, token_expires_in_days: null })
    expect(JSON.stringify(json)).not.toContain('business-token')

    const exchange = called('/oauth/access_token')[0].url.searchParams
    expect(Object.fromEntries(exchange)).toEqual({ client_id: 'app', client_secret: 'first', code: 'one-time' })
    expect(JSON.parse(called('/register')[0].body!)).toEqual({ messaging_product: 'whatsapp', pin: '123456' })
    expect(called('/subscribed_apps')[0]).toMatchObject({ method: 'POST', auth: 'Bearer business-token' })
    expect(db.rows('whatsapp_config')).toMatchObject([
      { account_id: 'acc', phone_number_id: '20', waba_id: '10', access_token: 'enc:business-token', status: 'connected', is_primary: true, phone_number: '+60 12' },
    ])
  })

  it('refuses a number another workspace holds, before touching it at Meta', async () => {
    db.seed('whatsapp_config', [{ id: 'X', account_id: 'other', phone_number_id: '20' }])
    expect((await post(good)).status).toBe(409)
    expect(called('/register')).toEqual([])
    expect(db.rows('whatsapp_config')).toHaveLength(1)
  })

  it('keeps the number and says why when Meta will not register it', async () => {
    meta['/20/register'] = { status: 400, json: { error: { message: 'PIN mismatch', code: 133005 } } }
    const { json } = await post(good)
    expect(json).toMatchObject({ success: false, saved: true, registered: false })
    expect(json.registration_error).toBeTruthy()
    expect(db.rows('whatsapp_config')).toMatchObject([{ status: 'disconnected' }])
  })

  it('does not register a number that runs in the WhatsApp Business app', async () => {
    expect((await post({ ...good, pin: '', on_business_app: true })).status).toBe(200)
    expect(called('/register')).toEqual([])
  })

  it('saves nothing when Meta rejects the code', async () => {
    meta['/oauth/access_token'] = { status: 400, json: { error: { message: 'expired', code: 100 } } }
    expect((await post(good)).status).toBe(502)
    expect(db.rows('whatsapp_config')).toEqual([])
  })

  it('warns when the token will run out', async () => {
    meta['/oauth/access_token'] = { json: { access_token: 'business-token', expires_in: 60 * 86400 } }
    expect((await post(good)).json.token_expires_in_days).toBe(60)
  })

  it('checks the request before spending the code', async () => {
    for (const bad of [null, { ...good, code: '' }, { ...good, pin: '12' }, { ...good, waba_id: 'x' }, { ...good, phone_number_id: undefined }]) {
      expect((await post(bad)).status).toBe(400)
    }
    h.allowed = false
    expect((await post(good)).status).toBe(403)
    expect(calls).toEqual([])
  })
})

describe('sign-up settings', () => {
  it('are given only when complete, and never include the secret', async () => {
    expect(await (await GET()).json()).toEqual({ configured: true, app_id: 'app', config_id: 'cfg' })
    vi.stubEnv('META_WHATSAPP_SIGNUP_CONFIG_ID', '')
    expect(await (await GET()).json()).toEqual({ configured: false })
  })
})
