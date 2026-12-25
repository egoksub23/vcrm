// A workspace with several WhatsApp numbers (migrations 247 + 248): which one each action uses.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FakeDb } from '@/lib/sign/service/fake-db'

const h = vi.hoisted(() => ({
  db: null as unknown,
  sent: [] as { fn: string; phoneNumberId: string; accessToken: string }[],
}))

vi.mock('@/lib/postgres/db', () => ({ createAdminPgDb: () => (h.db as FakeDb).client() }))
vi.mock('@/lib/platform/usage', () => ({
  assertCanSendMessage: async () => undefined,
  UsageLimitError: class extends Error {},
}))
vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (s: string) => s.replace('enc:', ''),
  encrypt: (s: string) => `enc:${s}`,
  isLegacyFormat: () => false,
}))
vi.mock('@/lib/whatsapp/meta-api', async (original) => {
  const track = (fn: string) => async (a: { phoneNumberId: string; accessToken: string }) => {
    h.sent.push({ fn, phoneNumberId: a.phoneNumberId, accessToken: a.accessToken })
    return { messageId: `wamid.${h.sent.length}` }
  }
  return {
    ...(await original<typeof import('@/lib/whatsapp/meta-api')>()),
    sendTextMessage: track('text'),
    sendTemplateMessage: track('template'),
    sendInteractiveButtons: track('buttons'),
  }
})

import { engineSendTemplate } from '@/lib/automations/meta-send'
import { engineSendInteractiveButtons, engineSendText } from '@/lib/flows/meta-send'
import {
  loadNumberForConversation,
  loadPrimaryNumber,
  numberForWaba,
  removeNumber,
  withAnyNumberToken,
} from './numbers'
import { sendMessageToConversation } from './send-message'

const number = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  account_id: 'acc',
  user_id: 'u1',
  phone_number_id: `pn-${id}`,
  waba_id: `waba-${id}`,
  access_token: `enc:tok-${id}`,
  is_primary: false,
  enabled: true,
  connected_at: '2026-01-01',
  ...over,
})
const contact = { id: 'ct', account_id: 'acc', name: 'Siti', phone: '60123456881' }
const conversation = (whatsapp_phone_number_id: string | null) => ({
  id: 'cv',
  account_id: 'acc',
  contact_id: 'ct',
  contact,
  last_channel_type: 'whatsapp',
  whatsapp_phone_number_id,
})

let db: FakeDb
function setup(numbers: Record<string, unknown>[], conv: string | null) {
  db = new FakeDb()
  db.seed('whatsapp_config', numbers)
  db.seed('conversations', [conversation(conv)])
  db.seed('contacts', [contact])
  db.seed('messages', [])
  db.seed('message_templates', [])
  h.db = db
}
const reply = () =>
  sendMessageToConversation(db.client(), 'acc', {
    conversationId: 'cv',
    messageType: 'text',
    contentText: 'Hello',
  } as Parameters<typeof sendMessageToConversation>[2])

beforeEach(() => {
  h.sent = []
  // B is listed first on purpose: row order must not decide.
  setup([number('B', { connected_at: '2026-02-01' }), number('A', { is_primary: true })], 'pn-B')
})

describe('replies', () => {
  it('leave from the number the customer wrote to, with its own token', async () => {
    await reply()
    expect(h.sent).toEqual([{ fn: 'text', phoneNumberId: 'pn-B', accessToken: 'tok-B' }])
  })

  it('use the primary when the conversation has no number, then stay on it', async () => {
    setup([number('B'), number('A', { is_primary: true })], null)
    await reply()
    expect(h.sent[0].phoneNumberId).toBe('pn-A')
    expect(db.rows('conversations')[0].whatsapp_phone_number_id).toBe('pn-A')
  })

  it('are refused, not sent from another number, while the number is paused', async () => {
    setup([number('A', { is_primary: true }), number('B', { enabled: false })], 'pn-B')
    await expect(reply()).rejects.toMatchObject({ code: 'channel_disabled' })
    expect(h.sent).toEqual([])
  })

  it('use the primary once the number is no longer connected', async () => {
    setup([number('A', { is_primary: true })], 'pn-B')
    await reply()
    expect(h.sent[0].phoneNumberId).toBe('pn-A')
  })
})

describe('flows and automations', () => {
  it('answer from the conversation number', async () => {
    const args = { accountId: 'acc', userId: 'u1', conversationId: 'cv', contactId: 'ct' }
    await engineSendText({ ...args, text: 'Hi' })
    await engineSendInteractiveButtons({ ...args, bodyText: 'Pick', buttons: [{ id: '1', title: 'One' }] })
    await engineSendTemplate({ ...args, templateName: 'promo', language: 'en' })
    expect(h.sent.map((s) => [s.fn, s.phoneNumberId])).toEqual([
      ['text', 'pn-B'],
      ['buttons', 'pn-B'],
      ['template', 'pn-B'],
    ])
  })
})

describe('lookups', () => {
  it('never return another workspace number', async () => {
    setup([number('A', { is_primary: true }), number('X', { account_id: 'other' })], 'pn-X')
    expect((await loadNumberForConversation(db.client(), 'acc', 'cv')).data?.id).toBe('A')
  })

  it('fall back to the oldest number when none is primary', async () => {
    setup([number('B', { connected_at: '2026-02-01' }), number('A')], null)
    expect((await loadPrimaryNumber(db.client(), 'acc')).data?.id).toBe('A')
  })

  it('pick the number whose business account owns the template', async () => {
    const primary = (await loadPrimaryNumber(db.client(), 'acc')).data!
    expect((await numberForWaba(db.client(), 'acc', primary, 'waba-B')).waba_id).toBe('waba-B')
    expect(await numberForWaba(db.client(), 'acc', primary, null)).toBe(primary)
    expect(await numberForWaba(db.client(), 'acc', primary, 'gone')).toBe(primary)
  })

  it('try the next number when one cannot read a media file', async () => {
    const run = vi.fn(async (token: string) => {
      if (token !== 'tok-B') throw new Error('not yours')
      return 'file'
    })
    expect(await withAnyNumberToken(db.client(), 'acc', run)).toBe('file')
    expect(run.mock.calls).toEqual([['tok-A'], ['tok-B']])
  })
})

describe('removeNumber', () => {
  it('removes only that number and promotes the next one', async () => {
    expect(await removeNumber(db.client(), 'acc', 'A')).toBe(true)
    expect(db.rows('whatsapp_config').map((r) => [r.id, r.is_primary])).toEqual([['B', true]])
  })

  it('refuses a number of another workspace', async () => {
    expect(await removeNumber(db.client(), 'other', 'A')).toBe(false)
    expect(db.rows('whatsapp_config')).toHaveLength(2)
  })
})
