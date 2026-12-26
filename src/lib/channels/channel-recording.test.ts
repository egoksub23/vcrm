// Channel Health: every channel's webhook leaves one row for what became of a
// message. The routes run for real; only the database, the providers and the
// work after a message is stored are replaced.
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>

const h = vi.hoisted(() => ({
  pending: [] as (() => unknown)[],
  /** What a SELECT on a table returns. */
  tables: {} as Record<string, Record<string, unknown>[]>,
  /** Error for a write to a table. */
  writeErrors: {} as Record<string, { message: string; code?: string }>,
  duplicate: false,
  events: [] as Record<string, unknown>[],
  contact: vi.fn(),
  conversation: vi.fn(),
  flows: vi.fn(),
  mediaUrl: vi.fn(),
  decrypt: vi.fn(),
  gmailToken: vi.fn(),
  gmailHistory: vi.fn(),
  gmailMessage: vi.fn(),
  ms365Token: vi.fn(),
  ms365Message: vi.fn(),
  ingest: vi.fn(),
  receipt: vi.fn(),
  widgetInsert: vi.fn(),
}))

vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => unknown) => void h.pending.push(fn),
}))

vi.mock('@/lib/postgres/db', () => {
  const from = (table: string) => {
    let op = 'select'
    let single = false
    const result = () => {
      if (op === 'select') {
        const rows = h.tables[table] ?? []
        return { data: single ? (rows[0] ?? null) : rows, error: null, count: rows.length }
      }
      const error = h.writeErrors[table] ?? null
      if (error) return { data: null, error }
      const rows = h.duplicate && table === 'messages' ? [] : [{ id: `${table}-1` }]
      return { data: single ? (rows[0] ?? null) : rows, error: null }
    }
    const chain: unknown = new Proxy(
      {},
      {
        get: (_t, prop) => {
          if (prop === 'then') return (resolve: (v: unknown) => void) => resolve(result())
          return (...args: unknown[]) => {
            if (prop === 'insert' || prop === 'upsert' || prop === 'update' || prop === 'delete') op = prop
            if (prop === 'single' || prop === 'maybeSingle') single = true
            if (prop === 'insert' && table === 'channel_webhook_events') h.events.push(args[0] as Row)
            return chain
          }
        },
      },
    )
    return chain
  }
  return { createAdminPgDb: () => ({ from, rpc: async () => ({ data: null, error: null }) }) }
})

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (v: string) => h.decrypt(v),
  encrypt: (v: string) => v,
  isLegacyFormat: () => false,
}))
vi.mock('@/lib/whatsapp/webhook-signature', () => ({
  verifyMetaWebhookSignature: () => true,
  verifyWhatsAppWebhook: async () => true,
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({ getMediaUrl: h.mediaUrl, downloadMedia: vi.fn() }))
vi.mock('@/lib/contacts/dedupe', async (orig) => ({
  ...(await orig<typeof import('@/lib/contacts/dedupe')>()),
  findExistingContact: async () => ({ id: 'contact-1', name: 'Ada', phone: '60123456789' }),
}))
vi.mock('@/lib/whatsapp/mirror-inbound-media', () => ({ mirrorInboundMedia: async () => null }))
vi.mock('@/lib/meta/contact-identity', () => ({ findOrCreateContactByExternalId: h.contact }))
vi.mock('@/lib/conversations/find-or-create', () => ({ findOrCreateConversation: h.conversation }))
vi.mock('@/lib/conversations/reopen', () => ({ reopenClosedConversation: async () => undefined }))
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: async () => undefined }))
vi.mock('@/lib/flows/engine', () => ({ dispatchInboundToFlows: h.flows }))
vi.mock('@/lib/ai/auto-reply', () => ({ dispatchInboundToAiReply: async () => undefined }))
vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent: async () => undefined }))
vi.mock('@/lib/inbox/push-notify', () => ({ sendInboxPushNotifications: async () => undefined }))
vi.mock('@/lib/messenger/meta-api', () => ({ getMessengerUserProfile: async () => null }))
vi.mock('@/lib/line/api', () => ({ verifyLineSignature: () => true }))
vi.mock('@/lib/gmail/token', () => ({ getValidAccessToken: h.gmailToken }))
vi.mock('@/lib/gmail/gmail-api', () => ({
  getMessage: h.gmailMessage,
  listHistory: h.gmailHistory,
  getCurrentHistoryId: async () => '200',
  downloadAttachmentBytes: async () => null,
}))
vi.mock('@/lib/ms365/token', () => ({ getValidAccessToken: h.ms365Token }))
vi.mock('@/lib/ms365/mail-api', () => ({
  getMessage: h.ms365Message,
  listAttachments: async () => [],
  downloadAttachmentBytes: async () => null,
}))
vi.mock('@/lib/vircle-chat/config', () => ({
  findConfigByKey: async () => ({ id: 'cfg', account_id: 'acct-1', enabled: true }),
  openConfig: () => ({ signingSecret: 's', apiToken: 't' }),
}))
vi.mock('@/lib/vircle-chat/feature', () => ({ vircleChatEnabled: async () => true }))
vi.mock('@/lib/vircle-chat/signing', () => ({ verifySignature: () => 'ok', SIGNATURE_HEADER: 'x-s', TIMESTAMP_HEADER: 'x-t' }))
vi.mock('@/lib/vircle-chat/events', () => ({ ingestInbound: h.ingest, applyReceipt: h.receipt }))
vi.mock('@/lib/vircle-chat/typing', () => ({ broadcastUserTyping: async () => undefined }))
vi.mock('@/lib/rate-limit-shared', () => ({ checkSharedRateLimit: async () => ({ success: true, reset: 0 }) }))
vi.mock('@/lib/widget/visitor-auth', () => ({
  authenticateVisitorRequest: async () => ({
    ok: true,
    ctx: { admin: {}, corsOrigin: null, accountId: 'acct-1', contactId: 'contact-1', visitorId: 'v1' },
  }),
  loadOwnedConversation: async () => ({ id: 'conv-1' }),
  widgetError: (status: number) => new Response('{}', { status }),
}))
vi.mock('@/lib/widget/inbound', () => ({
  isFirstCustomerMessage: async () => false,
  insertWidgetCustomerMessage: h.widgetInsert,
  runWidgetInboundFanout: async () => undefined,
}))
vi.mock('@/lib/api/v1/contacts', () => ({ resolveAuditUserId: async () => 'owner', ContactError: class extends Error {} }))

import { applyTikTokCommentEvent } from '@/lib/comments/tiktok/connection'
import { processMetaCommentChanges } from '@/lib/comments/meta-webhook'
import { createAdminPgDb } from '@/lib/postgres/db'
import { POST as line } from '@/app/api/account/channels/line/webhook/route'
import { POST as telegram } from '@/app/api/account/channels/telegram/webhook/route'
import { POST as email } from '@/app/api/email/webhook/route'
import { POST as gmail } from '@/app/api/gmail/webhook/route'
import { POST as instagram } from '@/app/api/instagram/webhook/route'
import { POST as messenger } from '@/app/api/messenger/webhook/route'
import { POST as vircleChat } from '@/app/api/vircle-chat/webhook/route'
import { POST as whatsapp } from '@/app/api/whatsapp/webhook/route'
import { POST as widget } from '@/app/api/widget/message/route'

const post = (body: unknown, headers: Record<string, string> = {}, query = '') =>
  new Request(`https://halo.test/webhook${query}`, { method: 'POST', headers, body: JSON.stringify(body) })

async function deliver(route: (r: Request) => Promise<Response>, request: Request) {
  const res = await route(request)
  for (const fn of h.pending.splice(0)) await fn()
  return res
}

const waBody = (value: Row) => ({
  entry: [{ id: 'waba', changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'pn-1' }, ...value } }] }],
})
const waMessage = (message: Row = { type: 'text', text: { body: 'hi' } }) =>
  waBody({
    contacts: [{ wa_id: '60123456789', profile: { name: 'Ada' } }],
    messages: [{ id: 'wamid.1', from: '60123456789', timestamp: '1790000000', ...message }],
  })
const metaBody = {
  entry: [{ id: 'page-1', time: 1, messaging: [{ sender: { id: 'u1' }, recipient: { id: 'page-1' }, timestamp: 1790000000000, message: { mid: 'm1', text: 'hi' } }] }],
}
const gmailBody = { message: { data: Buffer.from(JSON.stringify({ emailAddress: 'care@halo.test', historyId: 1 })).toString('base64') } }

/** channel → the delivery of one ordinary message. */
const channels: [string, () => Promise<Response>][] = [
  ['whatsapp', () => deliver(whatsapp, post(waMessage()))],
  ['messenger', () => deliver(messenger, post(metaBody))],
  ['instagram', () => deliver(instagram, post(metaBody))],
  ['line', () =>
    deliver(line, post({ events: [{ type: 'message', source: { type: 'user', userId: 'U1' }, message: { id: 'l1', type: 'text', text: 'hi' }, timestamp: 1 }] }, { 'x-line-signature': 'sig' }))],
  ['telegram', () =>
    deliver(telegram, post({ update_id: 1, message: { message_id: 1, from: { id: 1, first_name: 'Ada' }, chat: { id: 1, type: 'private' }, text: 'hi', date: 1790000000 } }, { 'x-telegram-bot-api-secret-token': 'secret' }))],
  ['email', () =>
    deliver(email, post({ value: [{ subscriptionId: 's1', clientState: 'secret', resourceData: { id: 'g1' } }] }))],
  ['gmail', () => deliver(gmail, post(gmailBody, {}, '?token=secret'))],
]

const seen = () => h.events.map((e) => [e.account_id, e.channel, e.event_type, e.status, e.error_code])
const run = (name: string) => channels.find(([c]) => c === name)![1]()

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  h.pending = []
  h.events = []
  h.writeErrors = {}
  h.duplicate = false
  const config = {
    id: 'cfg', account_id: 'acct-1', user_id: 'owner', connected_by_user_id: 'owner', enabled: true,
    access_token: 'x', page_access_token: 'x', channel_secret_enc: 'x', webhook_secret_enc: 'x', client_state: 'x',
    mailbox_address: 'care@halo.test', email_address: 'care@halo.test', pubsub_verify_token: 'secret', history_id: '100',
    page_id: 'page-1', ig_business_account_id: 'page-1',
  }
  h.tables = {
    whatsapp_config: [config], messenger_config: [config], instagram_config: [config], line_config: [config],
    telegram_config: [config], email_config: [config], gmail_config: [config], tiktok_config: [config],
    contacts: [{ id: 'contact-1', name: 'Ada', phone: '' }],
  }
  h.decrypt.mockImplementation(() => 'secret')
  h.contact.mockResolvedValue({ contact: { id: 'contact-1' }, wasCreated: false })
  h.conversation.mockResolvedValue({ conversation: { id: 'conv-1' }, created: false })
  h.flows.mockResolvedValue({ consumed: true })
  h.mediaUrl.mockResolvedValue({ url: 'https://cdn.test/a', mimeType: 'image/jpeg' })
  h.gmailToken.mockResolvedValue('tok')
  h.gmailHistory.mockResolvedValue({ newMessageIds: ['g1'], latestHistoryId: '101', historyExpired: false })
  h.gmailMessage.mockResolvedValue({ id: 'g1', threadId: 't', subject: 'Hi', fromAddress: 'ada@example.com', fromName: 'Ada', bodyText: 'hi', bodyHtml: null, attachments: [], internalDate: '1', labelIds: ['INBOX'], haloSign: false })
  h.ms365Token.mockResolvedValue('tok')
  h.ms365Message.mockResolvedValue({ id: 'g1', subject: 'Hi', fromAddress: 'ada@example.com', fromName: 'Ada', bodyText: 'hi', bodyHtml: null, headers: [], hasAttachments: false, receivedDateTime: '2026-12-26T00:00:00Z' })
})

describe.each(channels)('%s', (channel, send) => {
  it('records a message that was stored', async () => {
    await send()
    expect(seen()).toEqual([['acct-1', channel, 'message', 'ok', null]])
  })

  it('records a message that could not be stored, with the reason', async () => {
    h.writeErrors.messages = { message: 'disk full' }
    await send()
    expect(seen()).toEqual([['acct-1', channel, 'message', 'error', 'message_not_saved']])
    expect(h.events[0].error_msg).toBe('disk full')
  })

  it('records a message lost because its conversation could not be opened', async () => {
    h.conversation.mockResolvedValue(null)
    await send()
    expect(seen()).toEqual([['acct-1', channel, 'message', 'error', 'conversation_not_saved']])
  })

  it('records an unexpected exception once', async () => {
    h.flows.mockRejectedValue(new Error('boom'))
    await send()
    expect(seen()).toEqual([['acct-1', channel, 'message', 'error', 'processing_failed']])
  })

  it('does not count a repeat delivery', async () => {
    h.duplicate = true
    await send()
    expect(h.events).toEqual([])
  })

  it('still accepts the message when the log itself cannot be written', async () => {
    h.writeErrors.channel_webhook_events = { message: 'relation does not exist' }
    const res = await send()
    expect(res.status).toBeLessThan(300)
    expect(h.flows).toHaveBeenCalledTimes(1)
  })
})

describe('access problems', () => {
  it.each(['whatsapp', 'messenger', 'instagram'])('%s: a saved token that cannot be read', async (channel) => {
    h.decrypt.mockImplementation(() => {
      throw new Error('bad key')
    })
    await run(channel)
    expect(seen()).toEqual([['acct-1', channel, 'message', 'error', 'token_unreadable']])
  })

  it('email and gmail: an expired sign-in', async () => {
    h.ms365Token.mockRejectedValue(new Error('invalid_grant'))
    h.gmailToken.mockRejectedValue(new Error('invalid_grant'))
    await run('email')
    await run('gmail')
    expect(seen()).toEqual([
      ['acct-1', 'email', 'message', 'error', 'token_refresh_failed'],
      ['acct-1', 'gmail', 'message', 'error', 'token_refresh_failed'],
    ])
  })

  it('email and gmail: a message that cannot be fetched', async () => {
    h.ms365Message.mockRejectedValue(new Error('503'))
    h.gmailMessage.mockRejectedValue(new Error('503'))
    await run('email')
    await run('gmail')
    expect(seen().map((e) => e[4])).toEqual(['fetch_failed', 'fetch_failed'])
    expect(h.events[0].error_msg).toBe('503')
  })

  it('gmail: mail missed because the history expired', async () => {
    h.gmailHistory.mockResolvedValue({ historyExpired: true, newMessageIds: [] })
    await run('gmail')
    expect(seen().map((e) => e[4])).toEqual(['history_expired'])
  })
})

describe('whatsapp', () => {
  const status = (s: Row) =>
    deliver(whatsapp, post(waBody({ statuses: [{ id: 'wamid.out', timestamp: '1790000000', recipient_id: '60123456789', ...s }] })))

  it('records a photo that could not be fetched', async () => {
    h.mediaUrl.mockRejectedValue(new Error('expired token'))
    await deliver(whatsapp, post(waMessage({ type: 'image', image: { id: 'media-1', mime_type: 'image/jpeg' } })))
    expect(seen()).toEqual([['acct-1', 'whatsapp', 'message', 'error', 'attachment_not_fetched']])
  })

  it('records whether our messages arrived, once each', async () => {
    h.tables.messages = [{ id: 'msg-1', conversation_id: 'conv-1' }]
    await status({ status: 'sent' })
    await status({ status: 'delivered' })
    await status({ status: 'read' })
    await status({ status: 'failed', errors: [{ code: 131026, title: 'Message undeliverable' }] })
    expect(seen()).toEqual([
      ['acct-1', 'whatsapp', 'status', 'ok', null],
      ['acct-1', 'whatsapp', 'status', 'error', '131026'],
    ])
    expect(h.events[1].error_msg).toBe('Message undeliverable')
  })

  it("ignores the fate of a message that isn't Halo's", async () => {
    await status({ status: 'failed' })
    expect(h.events).toEqual([])
  })
})

describe('messenger and instagram echoes', () => {
  it.each([['messenger', messenger], ['instagram', instagram]] as const)('%s: our own message is not counted', async (_c, route) => {
    const event = metaBody.entry[0].messaging[0]
    await deliver(route, post({ entry: [{ ...metaBody.entry[0], messaging: [{ ...event, message: { ...event.message, is_echo: true } }] }] }))
    expect(h.events).toEqual([])
  })
})

describe('comments', () => {
  const tiktok = () =>
    applyTikTokCommentEvent(createAdminPgDb(), {
      userOpenId: 'open-1', commentId: 'c1', videoId: 'v1', parentCommentId: null, action: 'insert', timestamp: 1790000000000, text: 'nice', uniqueIdentifier: 'u1',
    } as unknown as Parameters<typeof applyTikTokCommentEvent>[1])
  const facebook = () =>
    processMetaCommentChanges(createAdminPgDb(), 'page', {
      id: 'page-1', changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'c1', post_id: 'p1', from: { id: 'u1' }, message: 'nice' } }],
    })
  const insta = () =>
    processMetaCommentChanges(createAdminPgDb(), 'instagram', {
      id: 'page-1', changes: [{ field: 'comments', value: { id: 'c1', media: { id: 'p1' }, from: { id: 'u1' }, text: 'nice' } }],
    })

  it.each([['tiktok', tiktok], ['messenger', facebook], ['instagram', insta]] as const)('%s: stored and failed', async (channel, send) => {
    h.tables.comment_posts = [{ id: 'post-1' }]
    await send()
    h.writeErrors.comment_posts = { message: 'disk full' }
    await send()
    expect(seen()).toEqual([
      ['acct-1', channel, 'other', 'ok', null],
      ['acct-1', channel, 'other', 'error', 'comment_not_saved'],
    ])
  })
})

describe('vircle chat', () => {
  const inbound = { event: 'message.inbound', event_id: 'e1', workspace_key: 'k', user: { wallet_id: 'w1' }, message: { server_id: 'g1', type: 'text', text: 'hi' } }
  const receipt = (status: string) => ({ event: 'message.receipt', event_id: 'e2', workspace_key: 'k', server_id: 'g2', status, ...(status === 'failed' ? { error: { code: 'expired', message: 'Not delivered' } } : {}) })
  const send = (body: unknown) => deliver(vircleChat, post(body))

  it('records a stored message, and not its repeat', async () => {
    h.ingest.mockResolvedValueOnce({ status: 'stored', messageId: 'm1', fanOut: async () => undefined })
    expect((await send(inbound)).status).toBe(200)
    h.ingest.mockResolvedValueOnce({ status: 'duplicate', messageId: 'm1' })
    await send(inbound)
    expect(seen()).toEqual([['acct-1', 'vircle_chat', 'message', 'ok', null]])
  })

  it('records a message that failed, and still asks the gateway to retry', async () => {
    h.ingest.mockRejectedValue(new Error('database down'))
    expect((await send(inbound)).status).toBe(500)
    expect(seen()).toEqual([['acct-1', 'vircle_chat', 'message', 'error', 'processing_failed']])
  })

  it('records whether our messages arrived, once each', async () => {
    h.receipt.mockResolvedValue({ status: 'updated' })
    for (const s of ['delivered', 'read', 'failed']) await send(receipt(s))
    h.receipt.mockResolvedValue({ status: 'ignored' })
    await send(receipt('failed'))
    expect(seen()).toEqual([
      ['acct-1', 'vircle_chat', 'status', 'ok', null],
      ['acct-1', 'vircle_chat', 'status', 'error', 'expired'],
    ])
  })
})

describe('web widget', () => {
  const send = () => deliver(widget, post({ conversationId: 'conv-1', text: 'hi' }))

  it('records a stored message, and not its repeat', async () => {
    h.widgetInsert.mockResolvedValueOnce({ id: 'm1', created_at: 'now', status: 'sent', duplicate: false })
    expect((await send()).status).toBe(200)
    h.widgetInsert.mockResolvedValueOnce({ id: 'm1', created_at: 'now', status: 'sent', duplicate: true })
    await send()
    expect(seen()).toEqual([['acct-1', 'web_widget', 'message', 'ok', null]])
  })

  it('records a message that could not be stored', async () => {
    h.widgetInsert.mockResolvedValue(null)
    expect((await send()).status).toBe(500)
    expect(seen()).toEqual([['acct-1', 'web_widget', 'message', 'error', 'message_not_saved']])
  })
})
