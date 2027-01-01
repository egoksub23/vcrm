import { beforeEach, describe, expect, it } from 'vitest'
import type { PgDb } from '@/lib/postgres/db'
import { loadActivity, loadMetrics } from './queries'

// A person without "See all channels" must not read, on the Dashboard, the name of anybody who wrote in on another channel.

let tables: Record<string, unknown[]>
let asked: string[]

const db = {
  from(table: string) {
    asked.push(table)
    const rows = tables[table] ?? []
    const q: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'neq', 'gte', 'lt', 'order', 'limit']) q[m] = () => q
    q.then = (done: (v: unknown) => unknown) => Promise.resolve({ data: rows, count: rows.length, error: null }).then(done)
    return q
  },
} as unknown as PgDb

const now = new Date().toISOString()
const wa = { id: 'c-wa', name: 'Whatsapp Person', phone: '601', created_at: now }
const old = { id: 'c-old', name: 'Long-standing Person', phone: '602', created_at: '2020-01-01T00:00:00Z' }
const mail = { id: 'c-mail', name: 'Email Person', phone: '', created_at: now }

beforeEach(() => {
  asked = []
  tables = {
    contacts: [mail, wa],
    // What the row rules leave for this person: WhatsApp only. The same person twice, and somebody who came back.
    conversations: [
      { id: 'v1', created_at: now, contacts: wa },
      { id: 'v2', created_at: now, contacts: [wa] },
      { id: 'v3', created_at: now, contacts: old },
      { id: 'v4', created_at: now, contacts: null },
    ],
    automation_logs: [{ id: 'l1', status: 'done', created_at: now, automation: { name: 'Close' }, contact: mail }],
    deals: [{ id: 'd1', title: 'Email Person deal', updated_at: now, stage: null }],
  }
})

describe('the Dashboard without channels.view-all', () => {
  it('Recent activity names only people from the chats they can read', async () => {
    const text = JSON.stringify(await loadActivity(db, 50, { whatsappOnly: true }))
    expect(text).not.toContain('Email Person')
    expect(text.match(/New contact: Whatsapp Person/g)).toHaveLength(1)
    expect(asked).not.toContain('contacts')
    expect(asked).not.toContain('automation_logs')
  })

  it('New contacts counts those people once, and not somebody who came back', async () => {
    const m = await loadMetrics(db, { whatsappOnly: true })
    expect(m.newContactsToday).toEqual({ current: 1, previous: 0 })
  })
})

it('everybody else sees what they did before', async () => {
  const text = JSON.stringify(await loadActivity(db, 50))
  expect(text).toContain('New contact: Email Person')
  expect(text).toContain('triggered for Email Person')
  expect(text).toContain('Email Person deal')
  expect((await loadMetrics(db)).newContactsToday.current).toBe(2)
})
