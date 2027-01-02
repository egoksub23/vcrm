// What removing a member leaves behind, against a real database. Runs only when PG_TEST_URL names a scratch database holding the full schema
// (supabase/ci/replay-migrations.sh):
//   PG_TEST_URL=postgres://wacrm@127.0.0.1:5432/scratch npx vitest run src/lib/teams/remove-member
import { readFileSync } from 'fs'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { workspaceFixtures } from './workspace.db-fixtures'

const url = process.env.PG_TEST_URL

// Each test builds a workspace through real sign-ups and invitations, which is slow while the whole suite is running.
describe.skipIf(!url)('removing a member: real database', { timeout: 60_000 }, () => {
  let sql: ReturnType<typeof postgres>
  const { run, login, as, workspace, membersOf } = workspaceFixtures(() => sql)
  const remove = (by: string, target: string) => as(by, (tx) => tx`SELECT remove_account_member(${target}::uuid)`)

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
