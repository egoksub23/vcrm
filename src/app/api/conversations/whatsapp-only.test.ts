import { beforeEach, describe, expect, it, vi } from 'vitest'

// The Inbox for someone without channels.view-all (migration 267). The database hides the other channels from their own session; these are the places the
// routes go round that, or would act before the database could refuse.

const h = vi.hoisted(() => ({
  caps: new Set<string>(),
  messages: [] as Record<string, unknown>[],
  send: vi.fn(async () => ({ messageId: 'm', whatsappMessageId: 'w' })),
  admin: vi.fn(),
}))

function client(tables: Record<string, Record<string, unknown>[]>) {
  return {
    from: (table: string) => {
      let rows = [...(tables[table] ?? [])]
      const one = async () => ({ data: rows[0] ?? null, error: null })
      const q = {
        select: () => q,
        order: () => q,
        eq: (col: string, v: unknown) => { rows = rows.filter((r) => r[col] === v); return q },
        single: one,
        maybeSingle: one,
        then: (done: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(done),
      }
      return q
    },
  }
}

vi.mock('@/lib/auth/account', () => ({
  requireCapability: async () => ({
    // what the database lets this person see: the WhatsApp conversation only
    supabase: client({ conversations: [{ id: 'wa', account_id: 'a1' }] }),
    accountId: 'a1', userId: 'me', capabilities: h.caps,
  }),
  toErrorResponse: (e: Error) => Response.json({ error: e.message }, { status: 500 }),
}))
vi.mock('@/lib/postgres/db', () => ({ createAdminPgDb: () => { h.admin(); return client({ messages: h.messages }) } }))
vi.mock('@/lib/inbox/conversations', () => ({ CONVERSATION_SELECT: '*', normalizeConversation: (c: unknown) => c }))
vi.mock('@/lib/rate-limit', () => ({
  RATE_LIMITS: {}, rateLimitResponse: vi.fn(), checkRateLimit: () => ({ success: true }),
}))
vi.mock('@/lib/rate-limit-shared', () => ({ checkSharedRateLimit: async () => ({ success: true }) }))
vi.mock('@/lib/whatsapp/send-message', async (original) => ({ ...(await original<object>()), sendMessageToConversation: h.send }))

import { GET as MESSAGES } from './[id]/messages/route'
import { GET as ONE } from './[id]/route'
import { POST as SEND } from '../whatsapp/send/route'

const at = (id: string) => ({ params: Promise.resolve({ id }) })
const get = () => new Request('https://halo.test/')
const send = (channel_override?: string) =>
  SEND(new Request('https://halo.test/', { method: 'POST', body: JSON.stringify({ conversation_id: 'wa', message_type: 'text', content_text: 'hi', channel_override }) }))

beforeEach(() => {
  h.caps = new Set(['messages.send'])
  h.messages = [
    { id: '1', conversation_id: 'wa', channel_type: 'whatsapp' },
    { id: '2', conversation_id: 'wa', channel_type: 'email' },
  ]
  h.send.mockClear()
  h.admin.mockClear()
})

describe('the Inbox without channels.view-all', () => {
  it('leaves the emails out of a conversation that also has WhatsApp messages', async () => {
    const list = (await (await MESSAGES(get(), at('wa'))).json()) as { id: string }[]
    expect(list.map((m) => m.id)).toEqual(['1'])
  })

  it('opens a conversation with the person\'s own session, so a hidden one is not found', async () => {
    expect((await ONE(get(), at('wa'))).status).toBe(200)
    expect((await ONE(get(), at('mail'))).status).toBe(404)
    expect(h.admin).not.toHaveBeenCalled()
  })

  it('refuses to send on another channel before anything leaves Halo', async () => {
    expect((await send('email')).status).toBe(403)
    expect(h.send).not.toHaveBeenCalled()
    expect((await send('whatsapp')).status).toBe(200)
    expect((await send()).status).toBe(200)
  })
})

describe('the Inbox with channels.view-all', () => {
  it('is as it was', async () => {
    h.caps.add('channels.view-all')
    expect(await (await MESSAGES(get(), at('wa'))).json()).toHaveLength(2)
    expect((await send('email')).status).toBe(200)
  })
})
