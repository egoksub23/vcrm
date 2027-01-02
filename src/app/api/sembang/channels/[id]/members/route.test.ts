// Who gets email addresses with a channel's member list.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ caps: new Set<string>() }))
vi.mock('@/lib/auth/account', () => {
  const rows = (data: unknown[]) => {
    const q = { select: () => q, eq: () => q, in: () => q, order: () => q, then: (ok: (r: unknown) => unknown) => ok({ data, error: null }) }
    return q
  }
  const supabase = {
    from: (table: string) =>
      table === 'profiles'
        ? rows([
            { user_id: 'me', full_name: 'Me', avatar_url: null, email: 'me@example.invalid' },
            { user_id: 'u2', full_name: 'Two', avatar_url: null, email: 'two@example.invalid' },
          ])
        : rows([{ user_id: 'me', role: 'member' }, { user_id: 'u2', role: 'member' }]),
  }
  return {
    requireCapability: async () => ({ supabase, userId: 'me', accountId: 'a' }),
    loadCapabilities: async () => h.caps,
    toErrorResponse: () => new Response(null, { status: 500 }),
  }
})

import { GET } from './route'

const emails = async () => {
  const res = await GET(new Request('http://x'), { params: Promise.resolve({ id: 'c' }) })
  return ((await res.json()) as { members: { email: string | null }[] }).members.map((m) => m.email)
}

describe('GET channel members: email', () => {
  beforeEach(() => h.caps.clear())

  it('sends everyone’s email to people who may see the team list', async () => {
    h.caps.add('members.view')
    expect(await emails()).toEqual(['me@example.invalid', 'two@example.invalid'])
  })

  it('sends only their own to anyone else', async () => {
    expect(await emails()).toEqual(['me@example.invalid', null])
  })
})
