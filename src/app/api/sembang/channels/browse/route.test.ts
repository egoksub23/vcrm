// An admin's Browse list carries who is in each private channel.
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ calls: [] as string[] }))
vi.mock('@/lib/auth/account', () => {
  const empty = () => {
    const q = { select: () => q, eq: () => q, in: () => q, is: () => q, order: () => q, then: (ok: (r: unknown) => unknown) => ok({ data: [], error: null }) }
    return q
  }
  const supabase = {
    from: empty,
    rpc: async (fn: string) => {
      h.calls.push(fn)
      return {
        data: [{ id: 'c1', name: 'quiet', topic: null, member_count: '2', members: [{ name: 'Cara', email: 'cara@example.invalid' }] }],
        error: null,
      }
    },
  }
  return {
    requireCapability: async () => ({ supabase, userId: 'me', accountId: 'a' }),
    toErrorResponse: () => new Response(null, { status: 500 }),
  }
})

import { GET } from './route'

describe('GET browse: private channels for admins', () => {
  it('returns each private channel with its members', async () => {
    const body = await (await GET()).json()
    expect(h.calls).toEqual(['list_sembang_private_channels_for_admin'])
    expect(body.channels).toEqual([
      { id: 'c1', name: 'quiet', topic: null, memberCount: 2, isPrivate: true, members: [{ name: 'Cara', email: 'cara@example.invalid' }] },
    ])
  })
})
