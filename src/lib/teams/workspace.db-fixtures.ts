// Workspaces built the way people build them (sign-up, then invitation), for the tests that run against a real database.
import { randomUUID } from 'crypto'
import type postgres from 'postgres'

export function workspaceFixtures(db: () => postgres.Sql) {
  const run = randomUUID()
  let n = 0
  /** Unique across test files sharing one database. */
  const label = (name: string) => `${name}-${++n}-${run}`

  /** A login with its own workspace, as sign-up leaves it. */
  async function login(name: string) {
    // Sign-up is opened inside this transaction only and put back before it commits: other test files
    // share the database and switch it on and off while this one runs.
    const id = await db().begin(async (tx) => {
      const [before] = await tx`SELECT value FROM platform_settings WHERE key = 'open_signup' FOR UPDATE`
      await tx`UPDATE platform_settings SET value = 'true'::jsonb WHERE key = 'open_signup'`
      const [u] = await tx`INSERT INTO auth.users (email, email_confirmed_at, raw_user_meta_data)
        VALUES (${`${label(name).replace(/ /g, '.')}@example.invalid`}, now(), ${tx.json({ full_name: name })}) RETURNING id`
      await tx`UPDATE platform_settings SET value = ${tx.json(before.value)} WHERE key = 'open_signup'`
      return u.id as string
    })
    const [p] = await db()`SELECT account_id FROM profiles WHERE user_id = ${id}`
    return { id, home: p.account_id as string }
  }

  /** As a screen does: the signed-in person runs the statement. */
  async function as(userId: string, statement: (tx: postgres.TransactionSql) => unknown) {
    return db().begin(async (tx) => {
      await tx`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: 'authenticated' })}, true)`
      await tx`SET LOCAL ROLE authenticated`
      return statement(tx)
    })
  }

  /** The invitee accepts an invitation to `account`, which also removes their own empty workspace. */
  async function accept(account: string, by: string, invitee: string, role = 'agent') {
    const token = randomUUID()
    await db()`INSERT INTO account_invitations (account_id, token_hash, role, created_by_user_id, expires_at, email)
      SELECT ${account}, ${token}, ${role}, ${by}, now() + interval '1 day', email FROM auth.users WHERE id = ${invitee}`
    await as(invitee, (tx) => tx`SELECT redeem_invitation(${token})`)
  }

  async function workspace() {
    const boss = await login('Olive Owner')
    const account = boss.home
    async function join(name: string, role = 'agent') {
      const u = await login(name)
      await accept(account, boss.id, u.id, role)
      return u.id
    }
    /** `members` in the order they joined; the first creates the channel and so moderates it. */
    async function channel(members: string[], opts: { private?: boolean; dm?: boolean } = {}) {
      const [c] = await db()`INSERT INTO sembang_channels (account_id, name, is_private, is_dm, dm_key, created_by)
        VALUES (${account}, ${opts.dm ? null : label('c')}, ${opts.private ?? opts.dm ?? false}, ${opts.dm ?? false},
                ${opts.dm ? [...members].sort().join(',') : null}, ${members[0]}) RETURNING id`
      for (const [i, id] of members.entries()) {
        await db()`INSERT INTO sembang_channel_members (channel_id, account_id, user_id, role, joined_at)
          VALUES (${c.id}, ${account}, ${id}, ${i === 0 ? 'moderator' : 'member'}, now() - interval '1 day' + make_interval(mins => ${i}))
          ON CONFLICT (channel_id, user_id) DO UPDATE SET joined_at = EXCLUDED.joined_at`
      }
      return c.id as string
    }
    return { account, owner: boss.id, join, channel }
  }

  const membersOf = async (channel: string) =>
    Object.fromEntries(
      (await db()`SELECT user_id, role FROM sembang_channel_members WHERE channel_id = ${channel}`).map((r) => [r.user_id as string, r.role as string]),
    )

  return { run, login, as, accept, workspace, membersOf }
}
