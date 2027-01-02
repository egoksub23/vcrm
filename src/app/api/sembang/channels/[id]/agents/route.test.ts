// Who may change a channel's limit on agent messages in a row, and to what.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const access = vi.hoisted(() => vi.fn())
const queries: Array<{ text: string; values: unknown[] }> = []
vi.mock('@/lib/sembang/agent-access', () => ({ agentChannelAccess: access }))
vi.mock('@/lib/auth/account', () => ({
  toErrorResponse: (e: unknown) => {
    throw e
  },
}))
vi.mock('@/lib/postgres/client', () => ({
  getPool: () => (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join('?')
    queries.push({ text, values })
    return Promise.resolve(/SELECT agent_run_limit/.test(text) ? [{ agent_run_limit: null }] : [])
  },
}))

import { GET, PATCH } from './route'

const params = { params: Promise.resolve({ id: 'ch' }) }
const manager = { accountId: 'acc', userId: 'u', channelId: 'ch', isPrivate: true, canManage: true }
const patch = (body: unknown) => PATCH(new Request('http://localhost/x', { method: 'PATCH', body: JSON.stringify(body) }), params)

beforeEach(() => {
  queries.length = 0
  access.mockResolvedValue(manager)
})

describe('the agent limit of a channel', () => {
  it('is twenty until someone changes it', async () => {
    const body = await (await GET(new Request('http://localhost/x'), params)).json()
    expect(body.runLimit).toBe(20)
  })

  it('lets a moderator set it, only for this channel in this account', async () => {
    const res = await patch({ runLimit: 30 })
    expect(res.status).toBe(200)
    const update = queries.find((q) => q.text.includes('UPDATE public.sembang_channels'))!
    expect(update.values).toEqual([30, 'ch', 'acc'])
  })

  it('refuses a member who does not manage the channel', async () => {
    access.mockResolvedValue({ ...manager, canManage: false })
    expect((await patch({ runLimit: 30 })).status).toBe(403)
    expect(queries).toEqual([])
  })

  it('refuses anything but a whole number from 1 to 50', async () => {
    for (const runLimit of [0, 51, 6.5, '30', null, undefined]) {
      expect((await patch({ runLimit })).status).toBe(400)
    }
    expect(queries).toEqual([])
  })

  it('hides a channel the caller is not in', async () => {
    access.mockResolvedValue(null)
    expect((await patch({ runLimit: 30 })).status).toBe(404)
  })
})
