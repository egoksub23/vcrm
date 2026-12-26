import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ data: null as unknown }))
vi.mock('@/lib/auth/account', () => ({
  requireCapability: async () => ({ supabase: { rpc: async () => ({ data: h.data, error: null }) } }),
  toErrorResponse: () => new Response('{}', { status: 500 }),
}))

import { GET } from './route'

describe('GET /api/contacts/deleted', () => {
  // PgDb.rpc() returns null for no rows, an object for one, a list for more.
  it.each([
    [null, []],
    [{ id: 'a' }, [{ id: 'a' }]],
    [[{ id: 'a' }, { id: 'b' }], [{ id: 'a' }, { id: 'b' }]],
  ])('always answers with a list (%j)', async (data, contacts) => {
    h.data = data
    expect(await (await GET()).json()).toEqual({ contacts })
  })
})
