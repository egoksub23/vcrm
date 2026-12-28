// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  adoptLegacy,
  flushOutbox,
  OUTBOX_SENT,
  parseOutbox,
  queueMessage,
  readOutboxRaw,
  retryQueued,
} from './outbox'

const ME = { userId: 'u1', accountId: 'a1' }
const items = () => parseOutbox(readOutboxRaw())
const queue = (channel: string, body: string, owner = ME) =>
  queueMessage(owner, channel, { body, mentions: [] })

const fetchMock = vi.fn()
const answer = (status: number, body: unknown = {}) => Promise.resolve(new Response(JSON.stringify(body), { status }))
const sentBodies = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body as string).body)

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('navigator', { onLine: true })
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

describe('flushOutbox', () => {
  it('removes a message only once the server has saved it', async () => {
    queue('c1', 'one')
    fetchMock.mockReturnValue(answer(201))
    const sent = vi.fn()
    window.addEventListener(OUTBOX_SENT, sent)
    await flushOutbox(ME)
    window.removeEventListener(OUTBOX_SENT, sent)
    expect(items()).toEqual([])
    expect(sent).toHaveBeenCalledTimes(1)
  })

  it.each([200, 401, 429, 500, 502])('keeps it after a %i and sends it later', async (status) => {
    queue('c1', 'one')
    fetchMock.mockReturnValueOnce(answer(status))
    await flushOutbox(ME)
    expect(items()).toHaveLength(1)
    expect(items()[0]!.error).toBeUndefined()
    fetchMock.mockReturnValueOnce(answer(201))
    await flushOutbox(ME)
    expect(items()).toEqual([])
  })

  it('holds back the rest of a channel after a temporary failure, but not other channels', async () => {
    queue('c1', 'first')
    queue('c1', 'second')
    queue('c2', 'other')
    fetchMock.mockReturnValueOnce(answer(502)).mockReturnValueOnce(answer(201))
    await flushOutbox(ME)
    expect(sentBodies()).toEqual(['first', 'other'])
    expect(items().map((i) => i.payload.body)).toEqual(['first', 'second'])
  })

  it('stops at a network failure and loses nothing', async () => {
    queue('c1', 'one')
    queue('c2', 'two')
    fetchMock.mockRejectedValue(new TypeError('offline'))
    await flushOutbox(ME)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(items()).toHaveLength(2)
  })

  it('marks a refused message and waits for a retry', async () => {
    queue('c1', 'one')
    fetchMock.mockReturnValueOnce(answer(403, { error: 'Not a member' }))
    await flushOutbox(ME)
    expect(items()[0]!.error).toBe('Not a member')
    await flushOutbox(ME)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    retryQueued(items()[0]!.id)
    fetchMock.mockReturnValueOnce(answer(201))
    await flushOutbox(ME)
    expect(items()).toEqual([])
  })

  it("never sends another person's or another workspace's messages", async () => {
    queue('c1', 'theirs', { userId: 'u2', accountId: 'a1' })
    queue('c1', 'elsewhere', { userId: 'u1', accountId: 'a2' })
    await flushOutbox(ME)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(items()).toHaveLength(2)
  })

  it('does not send twice when two flushes overlap', async () => {
    queue('c1', 'one')
    fetchMock.mockReturnValue(answer(201))
    await Promise.all([flushOutbox(ME), flushOutbox(ME)])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('holds messages left by the old queue until the person chooses to send them', async () => {
    localStorage.setItem('sembang_outbox', JSON.stringify([{ channelId: 'c1', payload: { body: 'old', mentions: [] }, queuedAt: 1 }]))
    adoptLegacy(ME)
    await flushOutbox(ME)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(items()[0]).toMatchObject({ held: true, payload: { body: 'old' } })
    expect(localStorage.getItem('sembang_outbox')).toBeNull()
  })
})
