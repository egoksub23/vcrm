import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Meta's address check: the server's own token, or any connected number's.
const saved = vi.hoisted(() => ({ rows: [] as { id: string; verify_token: string | null }[] }))
vi.mock('@/lib/postgres/db', () => ({
  createAdminPgDb: () => ({ from: () => ({ select: async () => ({ data: saved.rows, error: null }) }) }),
}))
vi.mock('@/lib/whatsapp/encryption', async (original) => ({
  ...(await original<typeof import('@/lib/whatsapp/encryption')>()),
  decrypt: (v: string) => v,
  isLegacyFormat: () => false,
}))

import { GET } from './route'

const ask = (token: string) =>
  GET(new Request(`http://localhost/api/whatsapp/webhook?hub.mode=subscribe&hub.challenge=42&hub.verify_token=${token}`))

describe('webhook address check', () => {
  beforeEach(() => {
    saved.rows = []
  })
  afterEach(() => vi.unstubAllEnvs())

  it('accepts the server token with no number connected', async () => {
    vi.stubEnv('META_WEBHOOK_VERIFY_TOKEN', 'server-token')
    const res = await ask('server-token')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('42')
  })

  it('still accepts the token saved on a number', async () => {
    vi.stubEnv('META_WEBHOOK_VERIFY_TOKEN', 'server-token')
    saved.rows = [{ id: 'n1', verify_token: 'number-token' }]
    expect((await ask('number-token')).status).toBe(200)
  })

  it('refuses anything else, set or not', async () => {
    expect((await ask('undefined')).status).toBe(403)
    vi.stubEnv('META_WEBHOOK_VERIFY_TOKEN', 'server-token')
    expect((await ask('wrong')).status).toBe(403)
  })
})
