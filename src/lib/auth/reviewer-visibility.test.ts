import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// What a person sees with members.view and channels.view-all (migration 266) switched off:
// themselves, and WhatsApp. The server must leave the rest out, not just the screens.

const h = vi.hoisted(() => ({
  caps: new Set<string>(),
  tables: {} as Record<string, Record<string, unknown>[]>,
  roster: [] as Record<string, unknown>[],
  health: [] as { channel: string }[],
}))

/** Enough of the query builder to apply eq / in / gte for real, so a missing filter shows up as leaked rows. */
function client() {
  const from = (table: string) => {
    let rows = [...(h.tables[table] ?? [])]
    const q = {
      select: () => q,
      eq: (col: string, v: unknown) => { rows = rows.filter((r) => r[col] === v); return q },
      in: (col: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[col])); return q },
      gte: () => q,
      order: () => q,
      then: (done: (v: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(done),
    }
    return q
  }
  return { from, rpc: async (fn: string) => ({ data: fn === 'list_team_members' ? h.roster : [], error: null }) }
}
const ctx = () => ({ supabase: client(), userId: 'me', accountId: 'a1', role: 'agent', capabilities: h.caps })

vi.mock('@/lib/auth/account', () => ({
  getCurrentAccount: async () => ctx(),
  requireCapability: async () => ctx(),
  loadCapabilities: async () => h.caps,
  toErrorResponse: (e: unknown) => { throw e },
}))
vi.mock('@/lib/postgres/db', () => ({ createAdminPgDb: () => client() }))
vi.mock('@/lib/channels/health', () => ({ getChannelHealth: async () => h.health }))

import { GET as MEMBERS } from '@/app/api/account/members/route'
import { GET as PROFILES } from '@/app/api/account/profiles/route'
import { GET as TEAMS } from '@/app/api/account/teams/route'
import { GET as HEALTH } from '@/app/api/account/channels/health/route'
import { GET as VIEWERS } from '@/app/api/conversations/[id]/viewers/route'

const answers = async () => {
  const viewers = await VIEWERS(new Request('https://halo.test'), { params: Promise.resolve({ id: 'c1' }) })
  return JSON.stringify([await (await MEMBERS()).json(), await (await PROFILES()).json(), await (await TEAMS()).json(), await viewers.json()])
}

beforeEach(() => {
  h.caps = new Set()
  const people = [
    { user_id: 'me', account_id: 'a1', full_name: 'Reviewer', email: 'me@example.invalid' },
    { user_id: 'other', account_id: 'a1', full_name: 'Colleague Name', email: 'colleague@example.invalid' },
  ]
  h.tables = {
    profiles: people,
    teams: [{ id: 't1', account_id: 'a1', name: 'Support' }],
    team_members: people.map((p) => ({ id: `tm-${p.user_id}`, team_id: 't1', user_id: p.user_id })),
    conversation_viewers: people.map((p) => ({ conversation_id: 'c1', account_id: 'a1', user_id: p.user_id, profiles: p })),
  }
  h.roster = people.map((p) => ({ ...p, role: 'agent', joined_at: '2026-01-01T00:00:00Z', teams: [] }))
  h.health = [{ channel: 'whatsapp' }, { channel: 'email' }, { channel: 'instagram' }]
})

describe('without members.view', () => {
  it('no colleague appears in the member list, the profiles, a team roster or the people viewing a chat', async () => {
    const text = await answers()
    expect(text).toContain('Reviewer')
    expect(text).not.toContain('Colleague Name')
    expect(text).not.toContain('colleague@example.invalid')
    expect(text).not.toContain('"other"')
  })

  it('with it, everyone is still there', async () => {
    h.caps = new Set(['members.view'])
    expect(await answers()).toContain('Colleague Name')
    expect((await (await PROFILES()).json()).profiles).toHaveLength(2)
  })
})

describe('without channels.view-all', () => {
  it('channel health is WhatsApp only; with it, every channel', async () => {
    expect((await (await HEALTH()).json()).channels).toEqual([{ channel: 'whatsapp' }])
    h.caps = new Set(['channels.view-all'])
    expect((await (await HEALTH()).json()).channels).toHaveLength(3)
  })

  it('every settings route of another channel needs it, so a new one cannot forget', () => {
    const api = path.join(process.cwd(), 'src', 'app', 'api', 'account')
    const files: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name)
        if (e.isDirectory()) walk(full)
        else if (e.name === 'route.ts') files.push(full)
      }
    }
    for (const d of ['channels', 'email-routing-rules', 'email-suppression', 'urls']) walk(path.join(api, d))
    const id = (f: string) => path.relative(api, f).split(path.sep).join('/')
    // WhatsApp's own, the filtered health list, and what a provider calls back.
    const exempt = /^channels\/(whatsapp\/|health\/)|oauth\/callback\/|^channels\/(telegram|line)\/webhook\//
    const checked = files.filter((f) => !exempt.test(id(f)))
    expect(checked.length).toBeGreaterThan(25)
    for (const f of checked) {
      const text = fs.readFileSync(f, 'utf8')
      const handlers = text.match(/export async function (GET|POST|PUT|PATCH|DELETE)\b/g)?.length ?? 0
      const guards = text.match(/await requireCapability\([^)]*channels\.view-all['"]\)/g)?.length ?? 0
      expect(guards, id(f)).toBe(handlers)
    }
  })
})
