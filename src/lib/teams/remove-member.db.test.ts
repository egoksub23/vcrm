// What removing a member leaves behind, against a real database. Runs only when PG_TEST_URL names a scratch database holding the full schema
// (supabase/ci/replay-migrations.sh):
//   PG_TEST_URL=postgres://wacrm@127.0.0.1:5432/scratch npx vitest run src/lib/teams/remove-member
import { randomUUID } from 'crypto'
import { readFileSync } from 'fs'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const url = process.env.PG_TEST_URL

// Each test builds a workspace through real sign-ups and invitations, which is slow while the whole suite is running.
describe.skipIf(!url)('removing a member: real database', { timeout: 60_000 }, () => {
  const run = randomUUID()
  let sql: ReturnType<typeof postgres>
  let n = 0

  /** A login with its own workspace, as sign-up leaves it. */
  async function login(name: string) {
    // Sign-up is opened inside this transaction only and put back before it commits: other test files
    // share the database and switch it on and off while this one runs.
    const id = await sql.begin(async (tx) => {
      const [before] = await tx`SELECT value FROM platform_settings WHERE key = 'open_signup' FOR UPDATE`
      await tx`UPDATE platform_settings SET value = 'true'::jsonb WHERE key = 'open_signup'`
      const [u] = await tx`INSERT INTO auth.users (email, email_confirmed_at, raw_user_meta_data)
        VALUES (${`${name}-${++n}-${run}@example.invalid`}, now(), ${tx.json({ full_name: name })}) RETURNING id`
      await tx`UPDATE platform_settings SET value = ${tx.json(before.value)} WHERE key = 'open_signup'`
      return u.id as string
    })
    const [p] = await sql`SELECT account_id FROM profiles WHERE user_id = ${id}`
    return { id, home: p.account_id as string }
  }

  async function workspace() {
    const boss = await login('Olive Owner')
    const account = boss.home
    /** By invitation, which also removes the person's own empty workspace. */
    async function join(name: string, role = 'agent') {
      const u = await login(name)
      const token = randomUUID()
      await sql`INSERT INTO account_invitations (account_id, token_hash, role, created_by_user_id, expires_at, email)
        SELECT ${account}, ${token}, ${role}, ${boss.id}, now() + interval '1 day', email FROM auth.users WHERE id = ${u.id}`
      await as(u.id, (tx) => tx`SELECT redeem_invitation(${token})`)
      return u.id
    }
    /** `members` in the order they joined; the first creates the channel and so moderates it. */
    async function channel(members: string[], opts: { private?: boolean; dm?: boolean } = {}) {
      const label = `c-${++n}-${run}`
      const [c] = await sql`INSERT INTO sembang_channels (account_id, name, is_private, is_dm, dm_key, created_by)
        VALUES (${account}, ${opts.dm ? null : label}, ${opts.private ?? opts.dm ?? false}, ${opts.dm ?? false},
                ${opts.dm ? [...members].sort().join(',') : null}, ${members[0]}) RETURNING id`
      for (const [i, id] of members.entries()) {
        await sql`INSERT INTO sembang_channel_members (channel_id, account_id, user_id, role, joined_at)
          VALUES (${c.id}, ${account}, ${id}, ${i === 0 ? 'moderator' : 'member'}, now() - interval '1 day' + make_interval(mins => ${i}))
          ON CONFLICT (channel_id, user_id) DO UPDATE SET joined_at = EXCLUDED.joined_at`
      }
      return c.id as string
    }
    return { account, owner: boss.id, join, channel }
  }

  /** As the Team screen does: the signed-in person calls the function. */
  async function as(userId: string, statement: (tx: postgres.TransactionSql) => unknown) {
    return sql.begin(async (tx) => {
      await tx`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: 'authenticated' })}, true)`
      await tx`SET LOCAL ROLE authenticated`
      return statement(tx)
    })
  }
  const remove = (by: string, target: string) => as(by, (tx) => tx`SELECT remove_account_member(${target}::uuid)`)

  const membersOf = async (channel: string) =>
    Object.fromEntries(
      (await sql`SELECT user_id, role FROM sembang_channel_members WHERE channel_id = ${channel}`).map((r) => [r.user_id as string, r.role as string]),
    )

  beforeAll(() => {
    sql = postgres(url!, { max: 3, onnotice: () => {} })
  })
  afterAll(async () => {
    await sql.end()
  })

  it('takes the person out of the channels of that workspace and no other', async () => {
    const w = await workspace()
    const elsewhere = await workspace()
    const pat = await w.join('Pat')
    const open = await w.channel([w.owner, pat])
    const closed = await w.channel([w.owner, pat], { private: true })
    await sql`INSERT INTO user_account_memberships (user_id, account_id, role) VALUES (${pat}, ${w.account}, 'agent'), (${pat}, ${elsewhere.account}, 'agent')`
    const theirs = await elsewhere.channel([elsewhere.owner, pat])

    await remove(w.owner, pat)

    expect(await membersOf(open)).toEqual({ [w.owner]: 'moderator' })
    expect(await membersOf(closed)).toEqual({ [w.owner]: 'moderator' })
    expect(await membersOf(theirs)).toHaveProperty(pat)
    const kept = await sql`SELECT account_id FROM user_account_memberships WHERE user_id = ${pat}`
    expect(kept.map((r) => r.account_id)).toEqual([elsewhere.account])
  })

  it('hands a channel to its longest-standing member who can use Sembang', async () => {
    const w = await workspace()
    const pat = await w.join('Pat')
    const agent = await w.join('Aina') // joined first, but an agent has no Sembang by default
    const admin = await w.join('Ben', 'admin')
    const mixed = await w.channel([pat, agent, admin])
    const second = await w.join('Cara')
    const agentsOnly = await w.channel([pat, agent, second])

    await remove(w.owner, pat)

    expect(await membersOf(mixed)).toEqual({ [agent]: 'member', [admin]: 'moderator' })
    expect(await membersOf(agentsOnly)).toEqual({ [agent]: 'moderator', [second]: 'member' })
  })

  it('gives a channel nobody is left in to the workspace owner', async () => {
    const w = await workspace()
    const pat = await w.join('Pat')
    const alone = await w.channel([pat], { private: true })

    await remove(w.owner, pat)

    expect(await membersOf(alone)).toEqual({ [w.owner]: 'moderator' })
  })

  it('promotes nobody where another moderator stays', async () => {
    const w = await workspace()
    const pat = await w.join('Pat')
    const admin = await w.join('Ben', 'admin')
    const channel = await w.channel([pat, w.owner, admin])
    await sql`UPDATE sembang_channel_members SET role = 'moderator' WHERE channel_id = ${channel} AND user_id = ${admin}`

    await remove(w.owner, pat)

    expect(await membersOf(channel)).toEqual({ [w.owner]: 'member', [admin]: 'moderator' })
  })

  it('leaves a moderator when both moderators are removed at the same moment', async () => {
    const w = await workspace()
    const pat = await w.join('Pat')
    const sam = await w.join('Sam')
    const admin = await w.join('Ben', 'admin')
    const channel = await w.channel([pat, sam, admin])
    await sql`UPDATE sembang_channel_members SET role = 'moderator' WHERE channel_id = ${channel} AND user_id = ${sam}`

    let second: Promise<unknown> = Promise.resolve()
    await as(w.owner, async (tx) => {
      await tx`SELECT remove_account_member(${pat}::uuid)`
      second = remove(w.owner, sam) // overlaps: the first is not committed yet
      await new Promise((resolve) => setTimeout(resolve, 1000))
    })
    await second

    expect(await membersOf(channel)).toEqual({ [admin]: 'moderator' })
  })

  it('keeps a direct message readable for the other person, and tells the removed one nothing more', async () => {
    const w = await workspace()
    const pat = await w.join('Pat')
    const dm = await w.channel([pat, w.owner], { dm: true })

    await remove(w.owner, pat)
    await sql`INSERT INTO sembang_messages (channel_id, account_id, author_id, body, mentions)
      VALUES (${dm}, ${w.account}, ${w.owner}, 'after they left', '[]'::jsonb)`
    await sql`INSERT INTO sembang_messages (channel_id, account_id, author_id, body, mentions)
      VALUES (${dm}, ${w.account}, ${w.owner}, 'and a mention', ${sql.json([pat])})`

    expect(await membersOf(dm)).toEqual({ [pat]: 'moderator', [w.owner]: 'member' })
    expect(await sql`SELECT body FROM notifications WHERE user_id = ${pat} AND account_id = ${w.account} AND sembang_channel_id IS NOT NULL`).toHaveLength(0)
    const seen = await as(pat, (tx) => tx`SELECT id FROM sembang_messages WHERE channel_id = ${dm}`)
    expect(seen).toHaveLength(0)
  })

  it('still notifies people who are in the workspace', async () => {
    const w = await workspace()
    const pat = await w.join('Pat')
    const dm = await w.channel([w.owner, pat], { dm: true })
    await sql`INSERT INTO sembang_messages (channel_id, account_id, author_id, body) VALUES (${dm}, ${w.account}, ${w.owner}, 'hello')`
    expect(await sql`SELECT 1 FROM notifications WHERE user_id = ${pat} AND sembang_channel_id = ${dm}`).toHaveLength(1)
  })

  it('drops their push subscription and turns their agents off', async () => {
    const w = await workspace()
    const elsewhere = await workspace()
    const pat = await w.join('Pat')
    const channel = await w.channel([w.owner, pat], { private: true })
    await sql`INSERT INTO sembang_push_subscriptions (account_id, user_id, endpoint, p256dh, auth_key)
      VALUES (${w.account}, ${pat}, ${`https://push.invalid/a-${run}`}, 'p', 'a'), (${elsewhere.account}, ${pat}, ${`https://push.invalid/b-${run}`}, 'p', 'a')`
    await sql`INSERT INTO sembang_agents (account_id, channel_id, owner_user_id, name, key_hash, key_expires_at)
      VALUES (${w.account}, ${channel}, ${pat}, 'Scout', ${`hash-${run}`}, now() + interval '1 day')`

    await remove(w.owner, pat)

    const subs = await sql`SELECT account_id FROM sembang_push_subscriptions WHERE user_id = ${pat}`
    expect(subs.map((r) => r.account_id)).toEqual([elsewhere.account])
    const [agent] = await sql`SELECT removed_at, removed_by, key_hash FROM sembang_agents WHERE owner_user_id = ${pat}`
    expect(agent.removed_at).not.toBeNull()
    expect(agent.removed_by).toBe(w.owner)
    expect(agent.key_hash).toBeNull()
  })

  it('cannot be used by a signed-in person on its own', async () => {
    const w = await workspace()
    const pat = await w.join('Pat')
    await expect(as(pat, (tx) => tx`SELECT sembang_leave_workspace(${w.account}::uuid, ${w.owner}::uuid)`)).rejects.toMatchObject({ code: '42501' })
  })

  it('cleans up what earlier removals left behind, and leaves real memberships alone', async () => {
    const w = await workspace()
    const stays = await w.join('Aina', 'admin')
    const gone = await w.join('Pat')
    const guest = await login('Gus Guest') // a member through user_account_memberships only
    const back = await w.join('Bo') // removed, then given access again
    const moderated = await w.channel([gone, stays])
    const alone = await w.channel([gone], { private: true })
    const dm = await w.channel([gone, stays], { dm: true })
    const other = await w.channel([stays, guest.id, back])
    await sql`INSERT INTO user_account_memberships (user_id, account_id, role, created_at) VALUES
      (${gone}, ${w.account}, 'agent', now() - interval '2 days'), (${guest.id}, ${w.account}, 'agent', now())`
    // Removal as it worked before: only the profile moved.
    for (const id of [gone, back]) {
      const [home] = await sql`INSERT INTO accounts (name, owner_user_id) VALUES ('Own', ${id}) RETURNING id`
      await sql`UPDATE profiles SET account_id = ${home.id}, account_role = 'owner' WHERE user_id = ${id}`
    }
    await sql`INSERT INTO user_account_memberships (user_id, account_id, role, created_at) VALUES (${back}, ${w.account}, 'agent', now() + interval '1 second')`

    // Only the clean-up part of the migration: the rest is already applied, and other test files are using the tables.
    const [, cleanup] = readFileSync('supabase/migrations/273_remove_member_cleanup.sql', 'utf8').split('-- 4. What earlier removals left behind')
    await sql.unsafe(cleanup.slice(cleanup.indexOf('-- Secondary memberships')))

    expect(await membersOf(moderated)).toEqual({ [stays]: 'moderator' })
    expect(await membersOf(alone)).toEqual({ [w.owner]: 'moderator' })
    expect(await membersOf(dm)).toHaveProperty(gone)
    expect(Object.keys(await membersOf(other)).sort()).toEqual([stays, guest.id, back].sort())
    const access = await sql`SELECT user_id FROM user_account_memberships WHERE account_id = ${w.account}`
    expect(access.map((r) => r.user_id).sort()).toEqual([guest.id, back].sort())
  })
})
