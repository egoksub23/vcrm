import { beforeEach, describe, expect, it, vi } from 'vitest'

// Settings > Channels > WhatsApp for someone who holds channels.manage and nothing else from the admin set.

const h = vi.hoisted(() => ({
  caps: new Set<string>(),
  rows: [] as Record<string, unknown>[],
}))

function client() {
  let rows = [...h.rows]
  const q = {
    select: () => q,
    order: () => q,
    limit: () => q,
    eq: (col: string, v: unknown) => { rows = rows.filter((r) => r[col] === v); return q },
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    then: (done: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(done),
  }
  return { from: () => q }
}
const ctx = () => ({ supabase: client(), userId: 'me', accountId: 'a1' })

vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: async () => ctx(),
  requireCapability: async (key: string) => {
    if (!h.caps.has(key)) throw new Error(`needs ${key}`)
    return ctx()
  },
  toErrorResponse: (e: Error) => Response.json({ error: e.message }, { status: 403 }),
}))

import { GET as SETTINGS } from './config/settings/route'
import { GET as NUMBERS } from './numbers/route'
import { GET as TEMPLATES } from './templates/route'

beforeEach(() => {
  h.caps = new Set(['channels.manage'])
  h.rows = [{
    id: 'n1', account_id: 'a1', phone_number_id: '123', access_token: 'enc-token', app_secret_enc: 'enc-secret', verify_token: 'enc-verify',
  }]
})

describe('WhatsApp settings with channels.manage', () => {
  it('lists the numbers and opens one', async () => {
    expect((await NUMBERS()).status).toBe(200)
    expect((await SETTINGS(new Request('https://halo.test/?id=n1'))).status).toBe(200)
  })

  it('is refused without it', async () => {
    h.caps = new Set(['settings.workspace'])
    expect((await NUMBERS()).status).toBe(403)
    expect((await SETTINGS(new Request('https://halo.test/?id=n1'))).status).toBe(403)
  })

  it('never sends the stored keys', async () => {
    const text = await (await SETTINGS(new Request('https://halo.test/?id=n1'))).text()
    expect(text).not.toContain('enc-')
    expect(JSON.parse(text).config).toMatchObject({ id: 'n1', phone_number_id: '123', has_verify_token: true })
  })
})

describe('message templates', () => {
  it("lists the workspace's templates whoever made them, and no other workspace's", async () => {
    h.rows = [
      { name: 'made_by_a_colleague', account_id: 'a1', user_id: 'other' },
      { name: 'someone_elses', account_id: 'a2', user_id: 'me' },
    ]
    const { templates } = await (await TEMPLATES(new Request('https://halo.test/'))).json()
    expect(templates.map((t: { name: string }) => t.name)).toEqual(['made_by_a_colleague'])
  })
})
