// Erasing a contact: the confirmation, the route, and removing the files.
// What the database erases is checked in supabase/ci/verify-250-contact-erasure.sql.
// The last part runs end to end when PG_TEST_URL names a database holding the full
// schema (all migrations). It adds its own workspace and removes it again:
//   PG_TEST_URL=postgres://user@127.0.0.1:5432/scratch npx vitest run src/lib/contacts/erase
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ db: null as unknown, role: 'admin', accountId: '', userId: 'u-1' }))
vi.mock('@/lib/postgres/db', async (orig) => ({
  ...(await orig<typeof import('@/lib/postgres/db')>()),
  createAdminPgDb: () => h.db,
}))
// Real files on disk here, not the in-memory store every other test gets (src/test/storage-mock.ts).
vi.mock('@/lib/storage/provider', (orig) => orig())
vi.mock('@/lib/auth/account', () => ({
  requireRole: async (min: string) => {
    if (min !== 'admin' || !['admin', 'owner'].includes(h.role)) throw new Error('forbidden')
    return { accountId: h.accountId, userId: h.userId }
  },
  toErrorResponse: () => new Response('{}', { status: 403 }),
}))

import { GET, POST } from '@/app/api/contacts/[id]/erase/route'
import { PgDb } from '@/lib/postgres/db'
import { finishPendingErasures } from './erase'
import { erasureConfirmed, erasureConfirmText } from './erase-confirm'

const A = '11111111-1111-4111-8111-111111111111'
const C = '22222222-2222-4222-8222-222222222222'
const params = (id: string) => ({ params: Promise.resolve({ id }) })
const post = (id: string, body: unknown) =>
  POST(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), params(id))

let dir = ''
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'erase-')).replace(/\\/g, '/')
  vi.stubEnv('STORAGE_PROVIDER', 'filesystem')
  vi.stubEnv('STORAGE_FILEPATH', dir)
})
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})
const put = (bucket: string, path: string) => {
  const full = join(dir, bucket, path)
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, 'x')
  return full
}

beforeEach(() => {
  h.db = null
  h.role = 'admin'
  h.accountId = A
})

describe('what is typed to confirm', () => {
  it('is the number, else the name, else ERASE', () => {
    expect(erasureConfirmText({ phone: '+60 12', name: 'Ann' })).toBe('+60 12')
    expect(erasureConfirmText({ phone: ' ', name: 'Ann' })).toBe('Ann')
    expect(erasureConfirmText({ phone: null, name: null })).toBe('ERASE')
  })

  it('ignores how a number is written, not which number it is', () => {
    const c = { phone: '+60123456789', name: 'Ann' }
    expect(erasureConfirmed('6012-345 6789', c)).toBe(true)
    for (const wrong of ['60123456780', '', '+', 'Ann', undefined, 60123456789]) expect(erasureConfirmed(wrong, c)).toBe(false)
    expect(erasureConfirmed(' ann ', { name: 'Ann' })).toBe(true)
    expect(erasureConfirmed('', { name: null })).toBe(false)
  })

  it('does not trip over punctuation in a saved name', () => {
    const c = { phone: null, name: 'Danish -' }
    expect(erasureConfirmText(c)).toBe('Danish')
    for (const ok of ['Danish', 'danish -', ' Danish  ']) expect(erasureConfirmed(ok, c)).toBe(true)
    for (const wrong of ['Danis', 'Danish K', '-', '']) expect(erasureConfirmed(wrong, c)).toBe(false)
    expect(erasureConfirmed("siti nur aini", { name: 'Siti  Nur-Aini' })).toBe(true)
    expect(erasureConfirmed('陈伟', { name: '陈伟 -' })).toBe(true)
    // nothing readable to type: fall back to the word, never to an empty match
    expect(erasureConfirmText({ phone: '-', name: '🙂 -' })).toBe('ERASE')
    expect(erasureConfirmed('', { name: '🙂' })).toBe(false)
  })
})

describe('the route', () => {
  const contactDb = (contact: unknown) => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: 'x', code: 'P0002' } }))
    const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: contact, error: null }) }
    h.db = { from: () => q, rpc }
    return rpc
  }

  it('is for the owner and admins, to look and to erase', async () => {
    h.role = 'agent'
    const rpc = contactDb({ phone: '1', name: 'a', deleted_at: 'x' })
    expect((await post(C, { confirm: '1' })).status).toBe(403)
    expect((await GET(new Request('http://x'), params(C))).status).toBe(403)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('refuses a contact in use, a wrong confirmation and a bad id before touching anything', async () => {
    let rpc = contactDb({ phone: '+60123', name: 'Ann', deleted_at: null })
    expect((await post(C, { confirm: '+60123' })).status).toBe(404)
    expect(rpc).not.toHaveBeenCalled()
    rpc = contactDb({ phone: '+60123', name: 'Ann', deleted_at: 'x' })
    const res = await post(C, { confirm: 'Ann' })
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('confirm_mismatch')
    expect((await post('nope', { confirm: '+60123' })).status).toBe(404)
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('removing the files', () => {
  const open = (pending: unknown) => {
    const updates: Record<string, unknown>[] = []
    const q = {
      select: () => q, is: () => q, order: () => q,
      limit: async () => ({ data: [{ id: 'e1', account_id: A, pending_files: pending }], error: null }),
      update: (v: Record<string, unknown>) => (updates.push(v), { eq: async () => ({ error: null }) }),
    }
    return { db: { from: () => q } as unknown as PgDb, updates }
  }

  it('removes them, treats one already gone as done, and forgets the list', async () => {
    const one = put('chat-media', `account-${A}/a.jpg`)
    const spaced = put('chat-media', `account-${A}/my file.jpg`)
    const other = put('chat-media', `account-${A}/keep.jpg`)
    const { db, updates } = open([
      { bucket: 'chat-media', path: `account-${A}/a.jpg` },
      { bucket: 'chat-media', path: `account-${A}/my%20file.jpg` },
      { bucket: 'share-files', path: `account-${A}/gone.pdf` },
    ])
    expect(await finishPendingErasures(db)).toEqual({ finished: 1, failed: 0 })
    expect([one, spaced, other].map(existsSync)).toEqual([false, false, true])
    expect(updates).toEqual([expect.objectContaining({ pending_files: [], last_error: null, completed_at: expect.any(String) })])
  })

  it('stays open when a file cannot be removed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mkdirSync(join(dir, 'chat-media', `account-${A}/a-folder`), { recursive: true }) // unlink refuses a folder
    const { db, updates } = open([{ bucket: 'chat-media', path: `account-${A}/a-folder` }])
    expect(await finishPendingErasures(db)).toEqual({ finished: 0, failed: 1 })
    expect(updates).toEqual([{ last_error: expect.stringContaining('remove files from chat-media') }])
  })

  it.each([`account-${C}/theirs.jpg`, `account-${A}/%2e%2e/account-${C}/theirs.jpg`])(
    'never removes a file outside the workspace: %s',
    async (path) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const theirs = put('chat-media', `account-${C}/theirs.jpg`)
      expect(await finishPendingErasures(open([{ bucket: 'chat-media', path }]).db)).toEqual({ finished: 0, failed: 1 })
      expect(existsSync(theirs)).toBe(true)
    },
  )
})

const url = process.env.PG_TEST_URL
describe.skipIf(!url)('end to end on a real database', () => {
  const sql = url ? postgres(url, { max: 2, onnotice: () => undefined }) : null!
  const user = crypto.randomUUID()

  beforeAll(async () => {
    await sql`UPDATE platform_settings SET value = 'true'::jsonb WHERE key = 'open_signup'`
    await sql`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES (${user}, ${user + '@example.invalid'}, '{"full_name":"T"}')`
    h.userId = user
  })
  afterAll(async () => {
    const [{ account_id }] = await sql`SELECT account_id FROM profiles WHERE user_id = ${user}`
    await sql.begin(async (tx) => {
      await tx`SELECT set_config('vircle.hard_delete', 'on', true), set_config('vircle.purge_account', ${account_id}, true)`
      await tx`DELETE FROM audit_log WHERE account_id = ${account_id}`
      await tx`DELETE FROM contacts WHERE account_id = ${account_id}`
      await tx`DELETE FROM accounts WHERE id = ${account_id}`
      await tx`DELETE FROM auth.users WHERE id = ${user}`
    })
    await sql.end()
  })

  async function seed() {
    const [{ account_id: a }] = await sql`SELECT account_id FROM profiles WHERE user_id = ${user}`
    const phone = '+6019' + Math.floor(1e7 + Math.random() * 8e7)
    const [c] = await sql`INSERT INTO contacts (account_id, user_id, phone, name) VALUES (${a}, ${user}, ${phone}, 'Gone Person') RETURNING id`
    const [v] = await sql`INSERT INTO conversations (account_id, user_id, contact_id) VALUES (${a}, ${user}, ${c.id}) RETURNING id`
    const file = `account-${a}/${c.id}.jpg`
    await sql`INSERT INTO messages (conversation_id, account_id, sender_type, content_type, channel_type, media_url)
      VALUES (${v.id}, ${a}, 'customer', 'image', 'whatsapp', ${'https://h.example/api/fs/chat-media/' + file})`
    await sql`DELETE FROM contacts WHERE id = ${c.id}` // hides it
    h.accountId = a
    h.db = new PgDb(sql as never, 'public', null)
    return { id: c.id as string, phone, file }
  }

  it('looks, erases, removes the file and keeps an empty record', async () => {
    const { id, phone, file } = await seed()
    const full = put('chat-media', file)
    const look = await (await GET(new Request('http://x'), params(id))).json()
    expect(look.preview).toMatchObject({ contacts: 1, conversations: 1, messages: 1, tickets: 0 })

    const res = await post(id, { confirm: phone })
    expect(await res.json()).toMatchObject({ erased: true, filesPending: false })
    expect(existsSync(full)).toBe(false)
    expect(await sql`SELECT 1 FROM contacts WHERE id = ${id}`).toHaveLength(0)
    const [rec] = await sql`SELECT * FROM contact_erasures WHERE contact_id = ${id}`
    expect(rec).toMatchObject({ pending_files: [], files_removed: 1, last_error: null, erased_by: user })
    expect(rec.completed_at).not.toBeNull()
    expect((await post(id, { confirm: phone })).status).toBe(404)
  })

  it('a file that cannot be removed is finished by the next run of the hourly job', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { id, phone, file } = await seed()
    mkdirSync(join(dir, 'chat-media', file), { recursive: true })
    expect(await (await post(id, { confirm: phone })).json()).toMatchObject({ erased: true, filesPending: true })
    const [before] = await sql`SELECT pending_files, completed_at, last_error FROM contact_erasures WHERE contact_id = ${id}`
    expect(before).toMatchObject({ pending_files: [{ bucket: 'chat-media', path: file }], completed_at: null })
    expect(before.last_error).toBeTruthy()

    rmSync(join(dir, 'chat-media', file), { recursive: true })
    const full = put('chat-media', file)
    await finishPendingErasures(h.db as PgDb)
    expect(existsSync(full)).toBe(false)
    const [after] = await sql`SELECT pending_files, completed_at, last_error FROM contact_erasures WHERE contact_id = ${id}`
    expect(after).toMatchObject({ pending_files: [], last_error: null })
    expect(after.completed_at).not.toBeNull()
  })
})
