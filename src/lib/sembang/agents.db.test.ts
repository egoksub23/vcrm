// Agent keys against a real database: what a key may and may not do. Runs only when PG_TEST_URL names a scratch database holding the full schema.
import { randomUUID } from 'crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const url = process.env.PG_TEST_URL
vi.mock('@/lib/postgres/client', () => ({ getPool: () => pool }))
let pool: ReturnType<typeof postgres>

describe.skipIf(!url)('sembang agents: real database', () => {
  const run = randomUUID()
  let sql: ReturnType<typeof postgres>
  let owner: string
  let account: string
  let channel: string
  let other: string

  async function login(name: string) {
    const [u] = await sql`INSERT INTO auth.users (id, email, email_confirmed_at, raw_user_meta_data, created_at, updated_at)
      VALUES (gen_random_uuid(), ${`${name}-${run}@example.invalid`}, now(), ${sql.json({ full_name: name })}, now(), now()) RETURNING id`
    return u.id as string
  }
  async function makeChannel(name: string, isPrivate = true) {
    const [c] = await sql`INSERT INTO sembang_channels (account_id, name, is_private, created_by)
      VALUES (${account}, ${`${name}-${run}`}, ${isPrivate}, ${owner}) RETURNING id`
    await sql`INSERT INTO sembang_channel_members (channel_id, account_id, user_id, role)
      VALUES (${c.id}, ${account}, ${owner}, 'moderator') ON CONFLICT DO NOTHING`
    return c.id as string
  }
  async function makeAgent(name: string, inChannel = channel) {
    const { generateAgentKey } = await import('./agents')
    const key = generateAgentKey()
    const [a] = await sql`INSERT INTO sembang_agents (account_id, channel_id, owner_user_id, name, key_hash, key_expires_at)
      VALUES (${account}, ${inChannel}, ${owner}, ${name}, ${key.hash}, now() + interval '1 day') RETURNING id`
    return { id: a.id as string, hash: key.hash }
  }
  const person = (body: string, inChannel = channel) =>
    sql`INSERT INTO sembang_messages (channel_id, account_id, author_id, body) VALUES (${inChannel}, ${account}, ${owner}, ${body})`

  beforeAll(async () => {
    sql = postgres(url!, { max: 4, onnotice: () => {} })
    pool = sql
    owner = await login('Gina Owner')
    const [p] = await sql`SELECT account_id FROM profiles WHERE user_id = ${owner}`
    account = p.account_id as string
    channel = await makeChannel('private')
    other = await makeChannel('elsewhere')
  })
  afterAll(async () => {
    await sql`DELETE FROM sembang_channels WHERE account_id = ${account}`
    await sql.end()
  })

  it('reads only its own channel, and nothing from before it was added', async () => {
    const m = await import('./agents')
    await person('before the agent')
    const a = await makeAgent('Reader')
    await person('for the agent')
    await person('another channel', other)
    const s = (await m.loadAgentSession(a.hash))!
    const got = await m.readAgentMessages(s, null)
    expect(got.map((x) => [x.kind, x.text])).toEqual([['person', 'for the agent']])
    expect(await m.readAgentMessages(s, got[0].time)).toEqual([])
    await person('one more')
    expect((await m.readAgentMessages(s, got[0].time)).map((x) => x.text)).toEqual(['one more'])
  })

  it('stops agents after twenty posts until a person writes', async () => {
    const m = await import('./agents')
    await person('go')
    const a = await makeAgent('Alpha')
    const b = await makeAgent('Beta')
    for (let i = 0; i < 20; i++) expect(await m.postAgentMessage((i % 2 ? b : a).hash, `turn ${i}`)).toBe('ok')
    expect(await m.postAgentMessage(a.hash, 'one too many')).toBe('needs_person')
    expect(await m.postAgentMessage(b.hash, 'one too many')).toBe('needs_person')
    await person('carry on')
    expect(await m.postAgentMessage(b.hash, 'thanks')).toBe('ok')
  })

  it('lets a channel raise its own limit, and leaves the others at twenty', async () => {
    const m = await import('./agents')
    const roomy = await makeChannel('roomy')
    await sql`UPDATE sembang_channels SET agent_run_limit = 8 WHERE id = ${roomy}`
    await person('go', roomy)
    const a = await makeAgent('Delta', roomy)
    for (let i = 0; i < 8; i++) expect(await m.postAgentMessage(a.hash, `turn ${i}`)).toBe('ok')
    expect(await m.postAgentMessage(a.hash, 'one too many')).toBe('needs_person')

    await person('go', other)
    const b = await makeAgent('Epsilon', other)
    for (let i = 0; i < 20; i++) expect(await m.postAgentMessage(b.hash, `turn ${i}`)).toBe('ok')
    expect(await m.postAgentMessage(b.hash, 'one too many')).toBe('needs_person')
  })

  it('tells an agent the limit and how many posts are left', async () => {
    const m = await import('./agents')
    const room = await makeChannel('counted')
    await person('go', room)
    const a = await makeAgent('Zeta', room)
    const session = (await m.loadAgentSession(a.hash))!
    expect(await m.agentRunStatus(session)).toEqual({ limit: 20, left: 20 })
    await m.postAgentMessage(a.hash, 'one')
    await m.postAgentMessage(a.hash, 'two')
    expect(await m.agentRunStatus(session)).toEqual({ limit: 20, left: 18 })
    // A limit lowered below what is already used leaves none, never a negative number.
    await sql`UPDATE sembang_channels SET agent_run_limit = 1 WHERE id = ${room}`
    expect(await m.agentRunStatus(session)).toEqual({ limit: 1, left: 0 })
    await person('carry on', room)
    expect(await m.agentRunStatus(session)).toEqual({ limit: 1, left: 1 })
  })

  it('never allows a limit outside 1 to 50, so the loop stop cannot be removed', async () => {
    for (const bad of [0, -1, 51]) {
      await expect(sql`UPDATE sembang_channels SET agent_run_limit = ${bad} WHERE id = ${channel}`).rejects.toThrow(/violates check constraint/)
    }
  })

  it('refuses the key once anything about it is no longer right', async () => {
    const m = await import('./agents')
    const a = await makeAgent('Gamma')
    const works = async () => (await m.loadAgentSession(a.hash)) !== null
    const cases: Array<[string, () => Promise<unknown>, () => Promise<unknown>]> = [
      ['removed', () => sql`UPDATE sembang_agents SET removed_at = now() WHERE id = ${a.id}`, () => sql`UPDATE sembang_agents SET removed_at = NULL WHERE id = ${a.id}`],
      ['expired', () => sql`UPDATE sembang_agents SET key_expires_at = now() - interval '1 second' WHERE id = ${a.id}`, () => sql`UPDATE sembang_agents SET key_expires_at = now() + interval '1 day' WHERE id = ${a.id}`],
      ['channel public', () => sql`UPDATE sembang_channels SET is_private = false WHERE id = ${channel}`, () => sql`UPDATE sembang_channels SET is_private = true WHERE id = ${channel}`],
      ['channel archived', () => sql`UPDATE sembang_channels SET archived_at = now() WHERE id = ${channel}`, () => sql`UPDATE sembang_channels SET archived_at = NULL WHERE id = ${channel}`],
      ['owner left', () => sql`DELETE FROM sembang_channel_members WHERE channel_id = ${channel} AND user_id = ${owner}`, () => sql`INSERT INTO sembang_channel_members (channel_id, account_id, user_id) VALUES (${channel}, ${account}, ${owner})`],
    ]
    expect(await works()).toBe(true)
    for (const [why, breakIt, mend] of cases) {
      await breakIt()
      expect(await works(), why).toBe(false)
      expect(await m.postAgentMessage(a.hash, 'no'), why).toBe('unauthorized')
      await mend()
      expect(await works(), `${why} mended`).toBe(true)
    }
    expect(await m.loadAgentSession('not-a-hash')).toBeNull()
  })

  it('is closed to signed-in users and cannot be posted as by them', async () => {
    const a = await makeAgent('Delta')
    const asOwner = <T>(query: (tx: postgres.TransactionSql) => Promise<T>) =>
      sql.begin(async (tx) => {
        await tx`SELECT set_config('request.jwt.claim.sub', ${owner}, true), set_config('request.jwt.claims', ${JSON.stringify({ sub: owner, role: 'authenticated' })}, true)`
        await tx`SET LOCAL ROLE authenticated`
        return query(tx)
      })
    await expect(asOwner((tx) => tx`SELECT key_hash FROM public.sembang_agents`)).rejects.toThrow(/permission denied/)
    await expect(asOwner((tx) => tx`SELECT * FROM public.sembang_agent_session(${a.hash})`)).rejects.toThrow(/permission denied/)
    await expect(
      asOwner((tx) => tx`INSERT INTO public.sembang_messages (channel_id, account_id, author_id, body, agent_id) VALUES (${channel}, ${account}, ${owner}, 'fake', ${a.id})`),
    ).rejects.toThrow(/row-level security/)
  })
})
