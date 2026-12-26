// What customers send on LINE and Telegram besides text. The webhook routes and
// the copy into storage run for real; the database, the providers' servers and
// the work after a message is stored are replaced.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>

const h = vi.hoisted(() => ({
  pending: [] as (() => unknown)[],
  messages: [] as Record<string, unknown>[],
  events: [] as Record<string, unknown>[],
  rpc: vi.fn(),
  flows: vi.fn(),
  automations: vi.fn(),
  ai: vi.fn(),
  hook: vi.fn(),
  push: vi.fn(),
  decrypt: vi.fn(),
  pinned: vi.fn(),
}))

vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (fn: () => unknown) => void h.pending.push(fn),
}))

vi.mock('@/lib/postgres/db', () => {
  const config = {
    id: 'cfg', account_id: 'acct-1', connected_by_user_id: 'owner', enabled: true,
    channel_secret_enc: 'secret', channel_access_token_enc: 'LINE-TOKEN', webhook_secret_enc: 'secret', bot_token_enc: '123:BOT-TOKEN',
  }
  const from = (table: string) => {
    const where: Row = {}
    let written: Row | null = null
    let single = false
    const result = () => {
      if (table === 'channel_webhook_events') return { data: null, error: null }
      if (table === 'contacts') return { data: { id: 'contact-1', name: 'Ada', phone: '' }, error: null }
      if (table !== 'messages') return { data: [config], error: null }
      if (written) {
        const repeat = h.messages.some((m) => m.message_id === written!.message_id)
        if (!repeat) h.messages.push(written)
        return { data: repeat ? [] : [{ id: 'm' }], error: null }
      }
      const rows = h.messages.filter((m) => Object.entries(where).every(([k, v]) => m[k] === v))
      return { data: single ? (rows[0] ?? null) : rows, count: rows.length, error: null }
    }
    const chain: unknown = new Proxy({}, {
      get: (_t, prop) => {
        if (prop === 'then') return (resolve: (v: unknown) => void) => resolve(result())
        return (...args: unknown[]) => {
          if (prop === 'eq') where[args[0] as string] = args[1]
          if (prop === 'maybeSingle') single = true
          if (prop === 'upsert') written = args[0] as Row
          if (prop === 'insert' && table === 'channel_webhook_events') h.events.push(args[0] as Row)
          return chain
        }
      },
    })
    return chain
  }
  return { createAdminPgDb: () => ({ from, rpc: h.rpc }) }
})
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: h.decrypt }))
vi.mock('@/lib/line/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/line/api')>()),
  verifyLineSignature: () => true,
}))
vi.mock('@/lib/net/safe-fetch', () => ({ pinnedFetch: h.pinned }))
vi.mock('@/lib/conversations/find-or-create', () => ({
  findOrCreateConversation: async () => ({ conversation: { id: 'conv-1' }, created: false }),
}))
vi.mock('@/lib/conversations/reopen', () => ({ reopenClosedConversation: async () => undefined }))
vi.mock('@/lib/automations/engine', () => ({ runAutomationsForTrigger: h.automations }))
vi.mock('@/lib/flows/engine', () => ({ dispatchInboundToFlows: h.flows }))
vi.mock('@/lib/ai/auto-reply', () => ({ dispatchInboundToAiReply: h.ai }))
vi.mock('@/lib/webhooks/deliver', () => ({ dispatchWebhookEvent: h.hook }))
vi.mock('@/lib/inbox/push-notify', () => ({ sendInboxPushNotifications: h.push }))

import { POST as linePost } from '@/app/api/account/channels/line/webhook/route'
import { POST as telegramPost } from '@/app/api/account/channels/telegram/webhook/route'
import { MEDIA_MAX_BYTES } from '@/lib/storage/upload-media'
import { telegramMediaId } from '@/lib/telegram/inbound'
import { resolveMime } from './inbound-content'

// Looked up on each use: the storage double puts a fresh map there before every test.
const files = () => (globalThis as unknown as { __mockStorageFiles__: Map<string, Uint8Array> }).__mockStorageFiles__
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
let logs: string[] = []

async function deliver(route: (r: Request) => Promise<Response>, headers: Record<string, string>, body: unknown) {
  await route(new Request('https://halo.test/webhook', { method: 'POST', headers, body: JSON.stringify(body) }))
  for (const fn of h.pending.splice(0)) await fn()
}
const line = (...messages: Row[]) =>
  deliver(linePost, { 'x-line-signature': 'sig' }, {
    events: messages.map((message) => ({ type: 'message', source: { type: 'user', userId: 'U1' }, timestamp: 1790000000123, message })),
  })
const telegram = (message: Row) =>
  deliver(telegramPost, { 'x-telegram-bot-api-secret-token': 'secret' }, {
    update_id: 1,
    message: { message_id: 7, from: { id: 555, first_name: 'Ada' }, chat: { id: 555, type: 'private' }, date: 1790000000, ...message },
  })

const bytes = new Uint8Array([1, 2, 3])
const LINE_FILE = 'https://api-data.line.me/v2/bot/message/468789577898262530/content'
const LINE_ID = '468789577898262530'
const TG_MEDIA_ID = '15550000000007'
const inbound = 'account-acct-1/inbound'

/** LINE answers with the file and its type. */
const lineServes = (type: string) =>
  fetchMock.mockImplementation(async () => new Response(bytes, { headers: { 'content-type': type } }))
/** Telegram answers getFile with a path, and serves every file as a generic download. */
const telegramServes = (path: string) =>
  fetchMock.mockImplementation(async (url) =>
    url.endsWith('/getFile')
      ? Response.json({ ok: true, result: { file_id: 'F', file_path: path } })
      : new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } }),
  )
const outcomes = () => h.events.map((e) => [e.channel, e.status, e.error_code])

beforeEach(() => {
  logs = []
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void logs.push(args.map((a) => (a instanceof Error ? `${a.stack}` : JSON.stringify(a))).join(' ')))
  }
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  h.pending = []
  h.messages = []
  h.events = []
  h.rpc.mockResolvedValue({ data: null, error: null })
  h.flows.mockResolvedValue({ consumed: false })
  h.automations.mockResolvedValue(undefined)
  h.push.mockResolvedValue(undefined)
  h.decrypt.mockImplementation((v: string) => v)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  // Whatever happened, no token reached the database, a subscriber or the log.
  const seen = JSON.stringify([h.messages, h.events, h.hook.mock.calls, h.push.mock.calls, h.rpc.mock.calls, logs])
  expect(seen).not.toMatch(/BOT-TOKEN|LINE-TOKEN|api\.telegram\.org|api-data\.line\.me/)
})

describe('LINE', () => {
  it.each([
    ['image', {}, 'image/jpeg', 'image', 'image/jpeg', `${inbound}/${LINE_ID}-image-1790000000.jpg`],
    ['video', { duration: 5000 }, 'video/mp4', 'video', 'video/mp4', `${inbound}/${LINE_ID}-video-1790000000.mp4`],
    ['audio', { duration: 5000 }, 'audio/x-m4a', 'audio', 'audio/mp4', `${inbound}/${LINE_ID}-audio-1790000000.m4a`],
    ['file', { fileName: 'invoice.pdf', fileSize: 3 }, 'application/octet-stream', 'document', 'application/pdf', `${inbound}/${LINE_ID}-invoice.pdf`],
  ])('stores %s', async (type, extra, served, contentType, mediaType, path) => {
    lineServes(served)
    await line({ id: LINE_ID, type, ...(type === 'file' ? {} : { contentProvider: { type: 'line' } }), ...extra })

    expect(h.messages).toHaveLength(1)
    expect(h.messages[0]).toMatchObject({
      content_type: contentType,
      content_text: type === 'file' ? 'invoice.pdf' : null,
      media_url: `https://test.example/${path}`,
      media_type: mediaType,
      message_id: LINE_ID,
      channel_type: 'line',
    })
    expect([...files().get(path)!]).toEqual([...bytes])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe(LINE_FILE)
    expect(fetchMock.mock.calls[0][1]?.headers).toEqual({ Authorization: 'Bearer LINE-TOKEN' })
    expect(outcomes()).toEqual([['line', 'ok', null]])
  })

  it.each([
    ['a sticker', { type: 'sticker', packageId: '1', stickerId: '2' }, 'text', '[Sticker]'],
    ['a sticker with words', { type: 'sticker', packageId: '1', stickerId: '2', text: 'See you', keywords: ['bye'] }, 'text', '[Sticker: See you]'],
    ['a sticker with keywords', { type: 'sticker', packageId: '1', stickerId: '2', keywords: ['bye', 'wave', 'smile', 'cat'] }, 'text', '[Sticker: bye, wave, smile]'],
    ['a type LINE adds later', { type: 'hologram' }, 'text', '[Unsupported message type: hologram]'],
  ])('shows %s as a placeholder nothing reacts to', async (_name, message, contentType, text) => {
    await line({ id: LINE_ID, ...message })
    expect(h.messages[0]).toMatchObject({ content_type: contentType, content_text: text, media_url: null })
    expect(outcomes()).toEqual([['line', 'ok', null]])
    expect(h.flows.mock.calls[0][0].message.text).toBe('')
    expect(h.automations.mock.calls.every(([a]) => a.context.message_text === '')).toBe(true)
    expect(h.ai).not.toHaveBeenCalled()
    expect(h.push.mock.calls[0][0].messageText).toBe(text)
  })

  it('stores a location', async () => {
    await line({ id: LINE_ID, type: 'location', title: 'KLCC', address: 'Kuala Lumpur', latitude: 3.1579, longitude: 101.712 })
    expect(h.messages[0]).toMatchObject({ content_type: 'location', content_text: 'KLCC - Kuala Lumpur - 3.1579,101.712' })
  })

  it('waits while LINE prepares a large video', async () => {
    vi.useFakeTimers()
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 202 })).mockResolvedValueOnce(new Response(null, { status: 202 }))
    fetchMock.mockResolvedValueOnce(new Response(bytes, { headers: { 'content-type': 'video/mp4' } }))
    const done = line({ id: LINE_ID, type: 'video', contentProvider: { type: 'line' } })
    await vi.advanceTimersByTimeAsync(3_000)
    await done
    expect(h.messages[0].media_url).toMatch(/\.mp4$/)
    expect(outcomes()).toEqual([['line', 'ok', null]])
  })

  it('gives up, and says so, when the video is never ready', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(async () => new Response(null, { status: 202 }))
    const done = line({ id: LINE_ID, type: 'video', contentProvider: { type: 'line' } })
    await vi.advanceTimersByTimeAsync(30_000)
    await done
    expect(h.messages[0]).toMatchObject({ content_type: 'video', media_url: null })
    expect(outcomes()).toEqual([['line', 'error', 'attachment_not_fetched']])
  })

  it("fetches a file on someone else's server through the guarded download, without our token", async () => {
    h.pinned.mockResolvedValue(new Response(bytes, { headers: { 'content-type': 'image/png' } }))
    await line({ id: LINE_ID, type: 'image', contentProvider: { type: 'external', originalContentUrl: 'https://cdn.example/a.png' } })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(h.pinned.mock.calls[0][0]).toBe('https://cdn.example/a.png')
    expect(JSON.stringify(h.pinned.mock.calls[0][1])).not.toContain('TOKEN')
    expect(h.messages[0]).toMatchObject({ media_type: 'image/png', media_url: `https://test.example/${inbound}/${LINE_ID}-image-1790000000.png` })
  })

  it('keeps every photo of a set, and the text after it', async () => {
    lineServes('image/jpeg')
    await line(
      { id: '1000000000000000001', type: 'image', contentProvider: { type: 'line' }, imageSet: { id: 'S', index: 1, total: 2 } },
      { id: '1000000000000000002', type: 'image', contentProvider: { type: 'line' }, imageSet: { id: 'S', index: 2, total: 2 } },
      { id: '1000000000000000003', type: 'text', text: 'Is this ok?' },
    )
    expect(h.messages.map((m) => m.content_type)).toEqual(['image', 'image', 'text'])
    expect(files().size).toBe(2)
  })
})

describe('Telegram', () => {
  const file = (extra: Row = {}) => ({ file_id: 'F', file_unique_id: 'u', file_size: 3, ...extra })

  it.each<[string, Row, string, string, string, string]>([
    ['a photo', { photo: [file({ file_id: 'small', width: 90, height: 90 }), file({ width: 1280, height: 960 })] }, 'photos/file_1.jpg', 'image', 'image/jpeg', 'image-1790000000.jpg'],
    ['a video', { video: file({ mime_type: 'video/mp4' }) }, 'videos/file_1.mp4', 'video', 'video/mp4', 'video-1790000000.mp4'],
    ['a round video', { video_note: file() }, 'video_notes/file_1.mp4', 'video', 'video/mp4', 'video-1790000000.mp4'],
    ['music', { audio: file({ mime_type: 'audio/mpeg', file_name: 'song.mp3' }) }, 'music/file_1.mp3', 'audio', 'audio/mpeg', 'song.mp3'],
    ['a voice note', { voice: file({ mime_type: 'audio/ogg' }) }, 'voice/file_1.oga', 'audio', 'audio/ogg', 'audio-1790000000.ogg'],
    ['a document', { document: file({ mime_type: 'application/pdf', file_name: 'invoice.pdf' }) }, 'documents/file_1.pdf', 'document', 'application/pdf', 'invoice.pdf'],
    ['a sticker', { sticker: file({ is_animated: false, is_video: false, emoji: '😀' }) }, 'stickers/file_1.webp', 'image', 'image/webp', 'image-1790000000.webp'],
  ])('stores %s', async (_name, message, path, contentType, mediaType, name) => {
    telegramServes(path)
    await telegram(message)
    const stored = `${inbound}/${TG_MEDIA_ID}-${name}`
    expect(h.messages).toHaveLength(1)
    expect(h.messages[0]).toMatchObject({
      content_type: contentType,
      content_text: contentType === 'document' ? 'invoice.pdf' : null,
      media_url: `https://test.example/${stored}`,
      media_type: mediaType,
      message_id: '7',
      channel_type: 'telegram',
    })
    expect([...files().get(stored)!]).toEqual([...bytes])
    // The largest photo, by its file id, then the file itself.
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string)).toEqual({ file_id: 'F' })
    expect(fetchMock.mock.calls[1][0]).toBe(`https://api.telegram.org/file/bot123:BOT-TOKEN/${path}`)
    expect(outcomes()).toEqual([['telegram', 'ok', null]])
  })

  it.each<[string, Row, string]>([
    ['photo', { photo: [file({ width: 1, height: 1 })] }, 'image'],
    ['video', { video: file({ mime_type: 'video/mp4' }) }, 'video'],
    ['voice', { voice: file() }, 'audio'],
    ['document', { document: file({ file_name: 'a.pdf' }) }, 'document'],
  ])('keeps the caption of a %s, and reacts to it like text', async (_name, message, contentType) => {
    telegramServes('x/file_1.bin')
    await telegram({ ...message, caption: 'Is this right?' })
    expect(h.messages[0]).toMatchObject({ content_type: contentType, content_text: 'Is this right?' })
    expect(h.flows.mock.calls[0][0].message).toEqual({ kind: 'text', text: 'Is this right?', meta_message_id: '7' })
    expect(h.automations.mock.calls.map(([a]) => a.triggerType)).toContain('keyword_match')
    expect(h.ai).toHaveBeenCalledTimes(1)
    expect(h.rpc.mock.calls[0][1].p_last_message_text).toBe('Is this right?')
    expect(h.hook.mock.calls[0][3]).toMatchObject({ content_type: contentType, text: 'Is this right?' })
  })

  it('announces a photo without a caption, and leaves the AI out of it', async () => {
    telegramServes('photos/file_1.jpg')
    await telegram({ photo: [file({ width: 1, height: 1 })] })
    expect(h.rpc.mock.calls[0][1].p_last_message_text).toBe('[image]')
    expect(h.push.mock.calls[0][0].messageText).toBe('[image]')
    expect(h.ai).not.toHaveBeenCalled()
  })

  it('stores a GIF once, as a looping clip', async () => {
    telegramServes('animations/file_1.mp4')
    const gif = file({ mime_type: 'video/mp4', file_name: 'cat.mp4' })
    await telegram({ animation: gif, document: gif })
    expect(h.messages).toHaveLength(1)
    expect(h.messages[0]).toMatchObject({ content_type: 'video', media_animated: true })
  })

  it.each(['is_animated', 'is_video'])('shows the still picture of a sticker that %s', async (flag) => {
    telegramServes('thumbnails/file_1.jpg')
    await telegram({ sticker: file({ [flag]: true, thumbnail: { ...file({ file_id: 'STILL' }), width: 128, height: 128 } }) })
    expect(JSON.parse(fetchMock.mock.calls[0][1]!.body as string)).toEqual({ file_id: 'STILL' })
    expect(h.messages[0]).toMatchObject({ content_type: 'image', media_type: 'image/jpeg' })
  })

  it.each<[string, Row, string, string]>([
    ['a sticker with no picture', { sticker: file({ is_animated: true, emoji: '😀' }) }, 'text', '[Sticker: 😀]'],
    ['a contact card', { contact: { phone_number: '+60123456789', first_name: 'Bo', last_name: 'Li' } }, 'text', '[Contact: Bo Li, +60123456789]'],
    ['a poll', { poll: { id: 'p' } }, 'text', '[Unsupported message type: poll]'],
    ['a location', { location: { latitude: 3.1, longitude: 101.7 } }, 'location', '3.1,101.7'],
    ['a place', { venue: { title: 'KLCC', address: 'KL', location: { latitude: 3.1, longitude: 101.7 } }, location: { latitude: 3.1, longitude: 101.7 } }, 'location', 'KLCC - KL - 3.1,101.7'],
  ])('stores %s without fetching anything', async (_name, message, contentType, text) => {
    await telegram(message)
    expect(h.messages[0]).toMatchObject({ content_type: contentType, content_text: text, media_url: null })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(outcomes()).toEqual([['telegram', 'ok', null]])
  })

  it('ignores service messages', async () => {
    await telegram({ pinned_message: { message_id: 1 } })
    await telegram({ new_chat_members: [{ id: 1 }] })
    expect(h.messages).toEqual([])
    expect(h.events).toEqual([])
  })

  it('keeps the address, which holds the bot token, out of the log when a download fails', async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url.endsWith('/getFile')) return Response.json({ ok: true, result: { file_path: 'photos/file_1.jpg' } })
      throw new Error(`cannot open ${url}`)
    })
    await telegram({ photo: [file({ width: 1, height: 1 })] })
    expect(logs.join()).toContain('Telegram file download failed') // the check for the token is in afterEach
    expect(outcomes()).toEqual([['telegram', 'error', 'attachment_not_fetched']])
  })

  it('never lets two chats share a file', () => {
    const ids = [[12, 345], [123, 45], [1, 2345], [-123, 45], [555, 7]].map(([c, m]) => telegramMediaId(c, m))
    expect(new Set(ids).size).toBe(ids.length)
  })
})

/** The same photo on both channels. */
const photo = {
  line: () => line({ id: LINE_ID, type: 'image', contentProvider: { type: 'line' } }),
  telegram: () => telegram({ caption: 'My receipt', photo: [{ file_id: 'F', width: 1, height: 1 }] }),
}
const big = (extra: Record<string, string> = {}) => new Response(new Uint8Array(MEDIA_MAX_BYTES + 1), { headers: extra })
const servesFile = (respond: () => Promise<Response>) =>
  fetchMock.mockImplementation(async (url) =>
    url.endsWith('/getFile') ? Response.json({ ok: true, result: { file_path: 'photos/file_1.jpg' } }) : respond(),
  )

describe.each(['line', 'telegram'] as const)('%s: a file that cannot be fetched', (channel) => {
  it.each<[string, () => void]>([
    ['is gone', () => servesFile(async () => new Response('gone', { status: 410 }))],
    ['cannot be reached', () => servesFile(async () => { throw new TypeError('fetch failed') })],
    ['turns out to be too large', () => servesFile(async () => big())],
    ['is declared too large', () => servesFile(async () => big({ 'content-length': String(MEDIA_MAX_BYTES + 1) }))],
    ['needs a saved token that cannot be read', () => h.decrypt.mockImplementation((v: string) => {
      if (v !== 'secret') throw new Error('bad key')
      return v
    })],
  ])('still stores the message when it %s', async (_name, arrange) => {
    arrange()
    await photo[channel]()
    expect(h.messages).toHaveLength(1)
    expect(h.messages[0]).toMatchObject({
      content_type: 'image', media_url: null, media_type: null,
      content_text: channel === 'telegram' ? 'My receipt' : null,
    })
    expect(files().size).toBe(0)
    expect(outcomes()).toEqual([[channel, 'error', 'attachment_not_fetched']])
    expect(h.push).toHaveBeenCalledTimes(1)
  })

  it('does not download a file already known to be too large', async () => {
    const size = MEDIA_MAX_BYTES + 1
    if (channel === 'line') await line({ id: LINE_ID, type: 'file', fileName: 'big.zip', fileSize: size })
    else await telegram({ document: { file_id: 'F', file_name: 'big.zip', file_size: size } })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(h.messages[0]).toMatchObject({ content_type: 'document', content_text: 'big.zip', media_url: null })
    expect(outcomes()).toEqual([[channel, 'error', 'attachment_not_fetched']])
  })
})

describe.each(['line', 'telegram'] as const)('%s: a repeat delivery', (channel) => {
  it('is not stored, fetched, announced or counted twice', async () => {
    servesFile(async () => new Response(bytes, { headers: { 'content-type': 'image/jpeg' } }))
    await photo[channel]()
    const calls = fetchMock.mock.calls.length
    await photo[channel]()
    expect(h.messages).toHaveLength(1)
    expect(files().size).toBe(1)
    expect(fetchMock).toHaveBeenCalledTimes(calls)
    expect(h.push).toHaveBeenCalledTimes(1)
    expect(h.flows).toHaveBeenCalledTimes(1)
    expect(h.events).toHaveLength(1)
  })

  it('leaves text as it was', async () => {
    const send = () => (channel === 'line' ? line({ id: LINE_ID, type: 'text', text: 'hi' }) : telegram({ text: 'hi' }))
    await send()
    await send()
    expect(h.messages).toHaveLength(1)
    expect(h.messages[0]).toMatchObject({ content_type: 'text', content_text: 'hi', media_url: null })
    expect(h.flows.mock.calls[0][0].message.text).toBe('hi')
    expect(h.ai).toHaveBeenCalledTimes(1)
    expect(h.push.mock.calls[0][0].messageText).toBe('hi')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('resolveMime', () => {
  it('prefers a type Halo knows, then the name, then what was declared', () => {
    expect(resolveMime('audio', ['audio/x-m4a'])).toBe('audio/mp4')
    expect(resolveMime('document', ['application/x-thing'], 'a.pdf')).toBe('application/pdf')
    expect(resolveMime('image', ['image/heic'])).toBe('image/heic')
    expect(resolveMime('image', [null, 'application/octet-stream'])).toBe('image/jpeg')
    expect(resolveMime('document', ['text/html'], 'page.html')).toBe('text/html')
  })
})
