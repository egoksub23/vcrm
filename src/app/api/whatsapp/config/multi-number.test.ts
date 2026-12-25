// The settings controls act on one number; the workspace's others are left alone. And the webhook records which number was written to.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeDb } from '@/lib/sign/service/fake-db'

const h = vi.hoisted(() => ({ db: null as unknown, after: [] as (() => Promise<void>)[], flowSaw: null as unknown }))

vi.mock('next/server', async (original) => ({
  ...(await original<typeof import('next/server')>()),
  after: (cb: () => Promise<void>) => void h.after.push(cb),
}))
vi.mock('@/lib/auth/account', () => {
  const ctx = async () => ({ accountId: 'acc', userId: 'u1', supabase: (h.db as FakeDb).client() })
  return { requireCapability: ctx, getCurrentAccount: ctx, toErrorResponse: () => Response.json({}, { status: 403 }), UnauthorizedError: class extends Error {} }
})
vi.mock('@/lib/postgres/db', () => ({ createAdminPgDb: () => (h.db as FakeDb).client() }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: (s: string) => s, encrypt: (s: string) => s, isLegacyFormat: () => false }))
vi.mock('@/lib/whatsapp/webhook-signature', async (original) => ({
  ...(await original<typeof import('@/lib/whatsapp/webhook-signature')>()),
  verifyWhatsAppWebhook: async () => true,
}))
vi.mock('@/lib/whatsapp/meta-api', async (original) => ({
  ...(await original<typeof import('@/lib/whatsapp/meta-api')>()),
  verifyPhoneNumber: async () => ({ verified_name: 'New', display_phone_number: '+60 1' }),
  subscribeWabaToApp: async () => undefined,
}))
vi.mock('@/lib/flows/engine', () => ({
  dispatchInboundToFlows: async () => {
    h.flowSaw = (h.db as FakeDb).rows('conversations')[0].whatsapp_phone_number_id
    return { consumed: true }
  },
}))
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: async () => undefined }))
vi.mock('@/lib/ai/auto-reply', () => ({ dispatchInboundToAiReply: async () => undefined }))
vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent: async () => undefined }))

import { DELETE, PATCH, POST } from './route'
import { PATCH as PATCH_SETTINGS } from './settings/route'
import { PATCH as SET_PRIMARY } from '../numbers/route'
import { POST as WEBHOOK } from '../webhook/route'

const row = (id: string, is_primary: boolean) => ({
  id, account_id: 'acc', user_id: 'u1', phone_number_id: id === 'A' ? '111' : '222', waba_id: null,
  access_token: 'tok', verify_token: null, is_primary, enabled: true, mirror_inbound_media: true,
  connected_at: is_primary ? '2026-01-01' : '2026-02-01',
})
const req = (method: string, query = '', body?: unknown) =>
  new Request(`http://localhost/api/whatsapp/config${query}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })
const column = (name: string) => Object.fromEntries(db.rows('whatsapp_config').map((r) => [r.id, r[name]]))

let db: FakeDb
beforeEach(() => {
  db = new FakeDb().seed('whatsapp_config', [row('A', true), row('B', false)])
  h.db = db
  h.after = []
  h.flowSaw = null
})

describe('settings controls', () => {
  it('pause only the chosen number, or the primary', async () => {
    await PATCH(req('PATCH', '?id=B', { enabled: false }))
    expect(column('enabled')).toEqual({ A: true, B: false })
    await PATCH(req('PATCH', '', { enabled: false }))
    expect(column('enabled')).toEqual({ A: false, B: false })
  })

  it('reset only the chosen number', async () => {
    await DELETE(req('DELETE', '?id=B'))
    expect(column('is_primary')).toEqual({ A: true })
  })

  it('answer 404 for an unknown number and change nothing', async () => {
    expect((await DELETE(req('DELETE', '?id=nope'))).status).toBe(404)
    expect((await PATCH(req('PATCH', '?id=nope', { enabled: false }))).status).toBe(404)
    expect((await POST(req('POST', '', { config_id: 'nope', phone_number_id: '333', access_token: 't' }))).status).toBe(404)
    expect(column('enabled')).toEqual({ A: true, B: true })
  })

  it('change media storage for one number', async () => {
    await PATCH_SETTINGS(req('PATCH', '?id=B', { mirror_inbound_media: false }))
    expect(column('mirror_inbound_media')).toEqual({ A: true, B: false })
  })

  it('move the primary mark, leaving exactly one', async () => {
    await SET_PRIMARY(req('PATCH', '', { id: 'B' }))
    expect(column('is_primary')).toEqual({ A: false, B: true })
  })

  it('do not make an added number primary, and say which row was saved', async () => {
    const res = await POST(req('POST', '', { phone_number_id: '333', access_token: 't' }))
    const saved = db.rows('whatsapp_config').find((r) => r.phone_number_id === '333')!
    expect(saved.is_primary).toBe(false)
    expect((await res.json()).config_id).toBe(saved.id)
  })
})

describe('incoming message', () => {
  it('saves the number written to before anything answers', async () => {
    const contact = { id: 'ct', account_id: 'acc', name: 'Siti', phone: '60123456881' }
    db.seed('contacts', [contact]).seed('messages', []).seed('broadcast_recipients', [])
    db.seed('conversations', [{ id: 'cv', account_id: 'acc', contact_id: 'ct', status: 'open', whatsapp_phone_number_id: '111', created_at: '2026-01-01' }])
    db.rpcHandlers.bump_conversation_on_inbound = () => ({ data: null, error: null })
    const res = await WEBHOOK(new Request('http://localhost/api/whatsapp/webhook', {
      method: 'POST',
      body: JSON.stringify({ entry: [{ id: 'w', changes: [{ field: 'messages', value: {
        metadata: { phone_number_id: '222', display_phone_number: '1' },
        contacts: [{ wa_id: '60123456881', profile: { name: 'Siti' } }],
        messages: [{ id: 'wamid.1', from: '60123456881', timestamp: '1767225600', type: 'text', text: { body: 'Hi' } }],
      } }] }] }),
    }))
    expect(res.status).toBe(200)
    for (const cb of h.after) await cb()
    expect(db.rows('conversations')[0].whatsapp_phone_number_id).toBe('222')
    expect(db.rows('messages')[0].whatsapp_phone_number_id).toBe('222')
    expect(h.flowSaw).toBe('222')
  })
})
