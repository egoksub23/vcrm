import { describe, expect, it } from 'vitest'

import { buildBackupAlertEmail, isAgentQuiet, isBusy, isOverdue, parseBackupAsk, parseBackupSettings, type BackupAlertsDue } from './backups'

const ID = 'a'.repeat(64)
const NOW = Date.parse('2026-12-28T04:00:00Z')

describe('parseBackupSettings', () => {
  const ok = { run_at: '02:30', keep_days: 30, alerts_enabled: true }
  it('takes a time, 7 to 30 days and a yes or no', () => {
    expect(parseBackupSettings({ ...ok, extra: 1 })).toEqual(ok)
    expect(parseBackupSettings({ ...ok, keep_days: 7 })).not.toBeNull()
  })
  it('refuses anything else, above all keeping longer than the privacy page allows', () => {
    for (const bad of [null, {}, { ...ok, keep_days: 31 }, { ...ok, keep_days: 6 }, { ...ok, keep_days: 7.5 }, { ...ok, keep_days: '30' }, { ...ok, run_at: '24:00' }, { ...ok, run_at: '2:30' }, { ...ok, alerts_enabled: 'yes' }]) {
      expect(parseBackupSettings(bad), JSON.stringify(bad)).toBeNull()
    }
  })
})

describe('parseBackupAsk', () => {
  it('takes the four requests', () => {
    expect(parseBackupAsk({ kind: 'manual', snapshot_id: 'x' })).toEqual({ kind: 'manual' })
    expect(parseBackupAsk({ kind: 'check', snapshot_id: ID })).toEqual({ kind: 'check', snapshot_id: ID })
    expect(parseBackupAsk({ kind: 'remove', snapshot_id: ID })).toEqual({ kind: 'remove', snapshot_id: ID })
    expect(parseBackupAsk({ kind: 'keep_newest', keep_count: 7 })).toEqual({ kind: 'keep_newest', keep_count: 7 })
  })
  it('refuses a restore, a schedule, a short or odd id, and keeping none', () => {
    for (const bad of [null, { kind: 'restore', snapshot_id: ID }, { kind: 'scheduled' }, { kind: 'remove' }, { kind: 'remove', snapshot_id: 'latest' }, { kind: 'remove', snapshot_id: `${ID}; rm` }, { kind: 'keep_newest', keep_count: 0 }, { kind: 'keep_newest' }]) {
      expect(parseBackupAsk(bad), JSON.stringify(bad)).toBeNull()
    }
  })
})

describe('what the screen warns about', () => {
  const settings = { run_at: '02:30', timezone: 'Asia/Kuala_Lumpur', keep_days: 30, alerts_enabled: true, store_mb: 90 }
  const seen = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString()
  const request = (status: 'running' | 'ok') => ({ id: '1', kind: 'manual' as const, snapshot_id: null, keep_count: null, status, message: null, requested_at: seen(1), started_at: null, finished_at: null, requested_by: null })

  it('calls the server job quiet after five minutes, or an hour while it works on something', () => {
    expect(isAgentQuiet({ settings: { ...settings, agent_seen_at: seen(2) }, requests: [] }, NOW)).toBe(false)
    expect(isAgentQuiet({ settings: { ...settings, agent_seen_at: seen(6) }, requests: [request('ok')] }, NOW)).toBe(true)
    expect(isAgentQuiet({ settings: { ...settings, agent_seen_at: seen(6) }, requests: [request('running')] }, NOW)).toBe(false)
    expect(isAgentQuiet({ settings: { ...settings, agent_seen_at: seen(61) }, requests: [request('running')] }, NOW)).toBe(true)
    expect(isAgentQuiet({ settings: { ...settings, agent_seen_at: null }, requests: [] }, NOW)).toBe(true)
  })
  it('calls a backup overdue after 26 hours', () => {
    expect(isOverdue([{ taken_at: seen(25 * 60) }], NOW)).toBe(false)
    expect(isOverdue([{ taken_at: seen(27 * 60) }], NOW)).toBe(true)
    expect(isOverdue([], NOW)).toBe(false)
  })
  it('is busy while something waits or runs', () => {
    expect(isBusy([{ status: 'ok' }, { status: 'queued' }])).toBe(true)
    expect(isBusy([{ status: 'ok' }, { status: 'failed' }])).toBe(false)
  })
})

describe('buildBackupAlertEmail', () => {
  const due: BackupAlertsDue = {
    failures: [{ id: '1', kind: 'scheduled', message: 'only 90 MB free <b>', finished_at: '2026-12-27T18:30:00Z' }],
    overdue: false,
    newest: '2026-12-26T18:30:00Z',
    timezone: 'Asia/Kuala_Lumpur',
    recipients: ['op@example.invalid'],
  }
  it('says what failed and when, in Malaysia time, with the reason escaped', () => {
    const m = buildBackupAlertEmail(due, 'https://halo.test/settings?tab=backups')
    expect(m.subject).toBe('Halo backup needs attention')
    expect(m.text).toContain('The nightly backup failed on 28 Dec 2026, 02:30: only 90 MB free <b>.')
    expect(m.text).toContain('The newest backup Halo has is from 27 Dec 2026, 02:30.')
    expect(m.text.endsWith('https://halo.test/settings?tab=backups')).toBe(true)
    expect(m.html).toContain('&lt;b&gt;')
    expect(m.html).not.toContain('<b>')
  })
  it('says when no backup was made at all', () => {
    expect(buildBackupAlertEmail({ ...due, failures: [], overdue: true }, 'u').text).toContain('There has been no new backup since 27 Dec 2026, 02:30.')
    expect(buildBackupAlertEmail({ ...due, failures: [], overdue: true, newest: null }, 'u').text).toContain('There is no backup yet.')
  })
})
