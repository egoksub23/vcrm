// The platform console's "delete login", through its route and against a real database. Runs only when PG_TEST_URL names a scratch
// database holding the full schema (supabase/ci/replay-migrations.sh):
//   PG_TEST_URL=postgres://wacrm@127.0.0.1:5432/scratch npx vitest run src/lib/platform/delete-login
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { workspaceFixtures } from '../teams/workspace.db-fixtures'

const h = vi.hoisted(() => ({ operator: '' }))
vi.mock('@/auth', () => ({ auth: async () => null }))
vi.mock('@/lib/platform/auth', async () => {
  const { createPgDb } = await import('@/lib/postgres/db')
  return { requirePlatformAdmin: async () => ({ userId: h.operator, supabase: createPgDb(h.operator) }) }
})

const url = process.env.PG_TEST_URL

describe.skipIf(!url)('platform delete login: real database', { timeout: 60_000 }, () => {
  let sql: ReturnType<typeof postgres>
  const { login, as, accept, workspace, membersOf } = workspaceFixtures(() => sql)
  let POST: typeof import('@/app/api/platform/accounts/[id]/users/[userId]/delete/route').POST
  const operators: string[] = []

  async function operator() {
    const { id, home } = await login('Opal Operator')
    await sql`INSERT INTO platform_admins (user_id) VALUES (${id})`
    operators.push(id)
    return { id, home }
  }

  async function deleteLogin(account: string, user: string, body: object = {}) {
    const res = await POST(new Request('http://localhost/delete', { method: 'POST', body: JSON.stringify(body) }), {
      params: Promise.resolve({ id: account, userId: user }),
    })
    return { status: res.status, error: ((await res.json()) as { error?: string }).error }
  }

  const deleted = async (user: string) => (await sql`SELECT deleted_at FROM auth.users WHERE id = ${user}`)[0].deleted_at !== null
  const profileOf = async (user: string) => (await sql`SELECT account_id, account_role FROM profiles WHERE user_id = ${user}`)[0]
  const addContact = (account: string, user: string) =>
    sql`INSERT INTO contacts (account_id, user_id, phone) VALUES (${account}, ${user}, '+60100000000') RETURNING id`

  /** A member the workspace owner has already removed: they own an empty workspace now. */
  async function removed() {
    const w = await workspace()
    const pat = await w.join('Pat')
    await as(w.owner, (tx) => tx`SELECT remove_account_member(${pat}::uuid)`)
    return { w, pat, home: (await profileOf(pat)).account_id as string }
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url
    process.env.DATABASE_SSL = 'false'
    sql = postgres(url!, { max: 3, ssl: false, onnotice: () => {} })
    ;({ POST } = await import('@/app/api/platform/accounts/[id]/users/[userId]/delete/route'))
    h.operator = (await operator()).id
  }, 60_000) // the route's first import is slow while the whole suite is running
  afterAll(async () => {
    await sql`DELETE FROM platform_admins WHERE user_id = ANY(${operators}::uuid[])`
    const { getPool } = await import('@/lib/postgres/client')
    await Promise.all([sql.end(), getPool().end()])
  })

  it('removes a current member, passes their open work on, and deletes the login', async () => {
    const w = await workspace()
    const pat = await w.join('Pat')
    const channel = await w.channel([w.owner, pat])
    const [contact] = await addContact(w.account, w.owner)
    const [chat] = await sql`INSERT INTO conversations (account_id, user_id, contact_id, assigned_agent_id, status)
      VALUES (${w.account}, ${w.owner}, ${contact.id}, ${pat}, 'open') RETURNING id`

    expect(await deleteLogin(w.account, pat, { reassignTo: w.owner })).toEqual({ status: 200 })

    expect(await deleted(pat)).toBe(true)
    const now = await profileOf(pat)
    expect(now.account_id).not.toBe(w.account)
    expect(now.account_role).toBe('owner')
    expect(await membersOf(channel)).toEqual({ [w.owner]: 'moderator' })
    const [after] = await sql`SELECT assigned_agent_id FROM conversations WHERE id = ${chat.id}`
    expect(after.assigned_agent_id).toBe(w.owner)
  })

  it('deletes the login of someone removed earlier, from the workspace they were left with', async () => {
    const { pat, home } = await removed()
    expect(await deleteLogin(home, pat)).toEqual({ status: 200 })
    expect(await deleted(pat)).toBe(true)
  })

  it('does not find them in the workspace they were removed from', async () => {
    const { w, pat } = await removed()
    expect((await deleteLogin(w.account, pat)).status).toBe(404)
    expect(await deleted(pat)).toBe(false)
  })

  it('refuses to delete a login twice', async () => {
    const { pat, home } = await removed()
    await deleteLogin(home, pat)
    expect(await deleteLogin(home, pat)).toEqual({ status: 400, error: 'This login has already been deleted' })
  })

  it('refuses the owner of a workspace other people are in', async () => {
    const w = await workspace()
    await w.join('Pat')
    const res = await deleteLogin(w.account, w.owner)
    expect(res).toEqual({ status: 400, error: 'Cannot delete the workspace owner. Transfer ownership first.' })
    expect(await deleted(w.owner)).toBe(false)
  })

  it('refuses a lone owner who was never removed from another workspace', async () => {
    const solo = await login('Sol Only')
    const res = await deleteLogin(solo.home, solo.id)
    expect(res.status).toBe(400)
    expect(res.error).toMatch(/delete the workspace instead/i)
    expect(await deleted(solo.id)).toBe(false)
  })

  it('refuses a removed person whose own workspace now holds data', async () => {
    const { pat, home } = await removed()
    await addContact(home, pat)
    const res = await deleteLogin(home, pat)
    expect(res.status).toBe(400)
    expect(res.error).toMatch(/holds data/i)
    expect(await deleted(pat)).toBe(false)
  })

  it('refuses a removed person whose own workspace now has other members', async () => {
    const { pat, home } = await removed()
    const guest = await login('Gus Guest')
    await accept(home, pat, guest.id)
    const res = await deleteLogin(home, pat)
    expect(res).toEqual({ status: 400, error: 'Cannot delete the workspace owner. Transfer ownership first.' })
    expect(await deleted(pat)).toBe(false)
  })

  it('refuses someone who can still get into another workspace, and changes nothing', async () => {
    const w = await workspace()
    const elsewhere = await workspace()
    const pat = await w.join('Pat')
    await sql`INSERT INTO user_account_memberships (user_id, account_id, role) VALUES (${pat}, ${elsewhere.account}, 'agent')`

    const res = await deleteLogin(w.account, pat)

    expect(res.status).toBe(400)
    expect(res.error).toMatch(/access to another workspace/i)
    expect((await profileOf(pat)).account_id).toBe(w.account)
    expect(await deleted(pat)).toBe(false)
  })

  it('changes nothing when the person to pass work to is not a member', async () => {
    const w = await workspace()
    const pat = await w.join('Pat')
    const outsider = await login('Otto Outsider')

    expect((await deleteLogin(w.account, pat, { reassignTo: outsider.id })).status).toBe(400)

    expect((await profileOf(pat)).account_id).toBe(w.account)
    expect(await deleted(pat)).toBe(false)
  })

  it('refuses the operator their own login, and any other operator’s', async () => {
    const other = await operator()
    const [self] = await sql`SELECT account_id FROM profiles WHERE user_id = ${h.operator}`
    expect((await deleteLogin(self.account_id, h.operator)).error).toMatch(/your own login/i)
    expect((await deleteLogin(other.home, other.id)).error).toMatch(/platform operator/i)
    expect(await deleted(h.operator)).toBe(false)
    expect(await deleted(other.id)).toBe(false)
  })

  it('is for platform administrators only', async () => {
    const w = await workspace()
    const pat = await w.join('Pat')
    const admin = h.operator
    h.operator = w.owner // a workspace owner, not a platform administrator
    try {
      expect((await deleteLogin(w.account, pat)).status).toBe(403)
    } finally {
      h.operator = admin
    }
    expect(await deleted(pat)).toBe(false)
    expect((await profileOf(pat)).account_id).toBe(w.account)
  })

  it('keeps the shared steps out of a signed-in person’s hands', async () => {
    const w = await workspace()
    const pat = await w.join('Pat')
    await expect(as(pat, (tx) => tx`SELECT remove_member_from_account(${w.account}::uuid, ${w.owner}::uuid, NULL)`)).rejects.toMatchObject({ code: '42501' })
    await expect(as(pat, (tx) => tx`SELECT account_has_data(${w.account}::uuid)`)).rejects.toMatchObject({ code: '42501' })
  })

  it('still refuses an invitation to someone whose own workspace holds data', async () => {
    const w = await workspace()
    const busy = await login('Bea Busy')
    await addContact(busy.home, busy.id)
    await expect(accept(w.account, w.owner, busy.id)).rejects.toMatchObject({ code: '23505', message: expect.stringMatching(/already contains data/) })
    expect((await profileOf(busy.id)).account_id).toBe(busy.home)
  })
})
