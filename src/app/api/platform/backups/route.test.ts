import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ requirePlatformAdmin: vi.fn(), rpc: vi.fn(), adminRpc: vi.fn(), sendEmail: vi.fn(), ready: true }))

vi.mock('@/lib/platform/auth', () => ({ requirePlatformAdmin: h.requirePlatformAdmin }))
vi.mock('@/lib/auth/account', () => ({
  toErrorResponse: (err: unknown) => Response.json({ error: (err as Error).message }, { status: (err as { status?: number }).status ?? 500 }),
}))
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: () => ({ success: true }), rateLimitResponse: vi.fn(), RATE_LIMITS: { adminAction: {} } }))
vi.mock('@/lib/email/resend', () => ({ isResendConfigured: () => h.ready, sendEmail: h.sendEmail }))
vi.mock('@/lib/postgres/db', () => ({ createAdminPgDb: () => ({ rpc: h.adminRpc }) }))

import { GET, PATCH, POST } from './route'
import { GET as ALERTS } from '../backup-cron/route'

const ID = 'b'.repeat(64)
const call = (fn: typeof POST, method: string, body: unknown) =>
  fn(new Request('http://localhost/api/platform/backups', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))

beforeEach(() => {
  vi.stubEnv('AUTOMATION_CRON_SECRET', 'cron-secret')
  for (const f of [h.requirePlatformAdmin, h.rpc, h.adminRpc, h.sendEmail]) f.mockReset()
  h.ready = true
  h.requirePlatformAdmin.mockResolvedValue({ supabase: { rpc: h.rpc }, userId: 'op-1' })
  h.rpc.mockResolvedValue({ data: null, error: null })
  h.adminRpc.mockResolvedValue({ data: null, error: null })
})

describe('/api/platform/backups', () => {
  it('gives the overview, and whether emails can be sent', async () => {
    h.rpc.mockResolvedValue({ data: { snapshots: [] }, error: null })
    h.ready = false
    const res = await GET()
    expect(await res.json()).toEqual({ snapshots: [], email_ready: false })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('refuses a caller who is not a platform operator, before touching the database', async () => {
    h.requirePlatformAdmin.mockRejectedValue(Object.assign(new Error('no'), { status: 403 }))
    expect((await GET()).status).toBe(403)
    expect((await call(PATCH, 'PATCH', { run_at: '02:30', keep_days: 30, alerts_enabled: true })).status).toBe(403)
    expect((await call(POST, 'POST', { kind: 'manual' })).status).toBe(403)
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('writes requests down', async () => {
    h.rpc.mockResolvedValue({ data: 'req-1', error: null })
    const res = await call(POST, 'POST', { kind: 'remove', snapshot_id: ID })
    expect(res.status).toBe(202)
    expect(h.rpc).toHaveBeenLastCalledWith('platform_backup_request', { p_kind: 'remove', p_snapshot: ID, p_keep: null })
    await call(POST, 'POST', { kind: 'keep_newest', keep_count: 7 })
    expect(h.rpc).toHaveBeenLastCalledWith('platform_backup_request', { p_kind: 'keep_newest', p_snapshot: null, p_keep: 7 })
  })

  it('does not offer a restore', async () => {
    expect((await call(POST, 'POST', { kind: 'restore', snapshot_id: ID })).status).toBe(400)
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('saves settings, and refuses more than 30 days', async () => {
    expect((await call(PATCH, 'PATCH', { run_at: '03:00', keep_days: 14, alerts_enabled: false })).status).toBe(200)
    expect(h.rpc).toHaveBeenLastCalledWith('platform_backup_configure', { p_run_at: '03:00', p_keep_days: 14, p_alerts: false })
    h.rpc.mockClear()
    expect((await call(PATCH, 'PATCH', { run_at: '03:00', keep_days: 60, alerts_enabled: false })).status).toBe(400)
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it.each([['42501', 403], ['22023', 400], ['23505', 409], ['XX000', 500]])('maps database refusal %s to %i', async (code, status) => {
    h.rpc.mockResolvedValue({ data: null, error: { code, message: 'secret detail' } })
    const res = await call(POST, 'POST', { kind: 'manual' })
    expect(res.status).toBe(status)
    if (status === 500) expect(JSON.stringify(await res.json())).not.toContain('secret detail')
  })
})

describe('/api/platform/backup-cron', () => {
  const run = (secret = 'cron-secret') => ALERTS(new Request('http://localhost/api/platform/backup-cron', { headers: { 'x-cron-secret': secret } }))
  const due = { failures: [{ id: 'f1', kind: 'scheduled', message: 'disk full', finished_at: '2026-12-27T18:30:00Z' }], overdue: false, newest: null, timezone: 'Asia/Kuala_Lumpur', recipients: ['a@example.invalid', 'b@example.invalid'] }
  const answer = (d: unknown) => h.adminRpc.mockImplementation(async (fn: string) => ({ data: fn === 'backup_alerts_due' ? d : null, error: null }))
  const marked = () => h.adminRpc.mock.calls.filter(([fn]) => fn === 'backup_alerts_sent')

  it('needs the cron secret', async () => {
    expect((await run('wrong')).status).toBe(401)
    expect(h.adminRpc).not.toHaveBeenCalled()
  })

  it('emails each operator separately, then marks the failure as told', async () => {
    answer(due)
    expect((await run()).status).toBe(200)
    expect(h.sendEmail.mock.calls.map(([m]) => m.to)).toEqual(['a@example.invalid', 'b@example.invalid'])
    expect(marked()).toEqual([['backup_alerts_sent', { p_ids: ['f1'], p_overdue: false }]])
  })

  it('sends nothing when nothing is wrong', async () => {
    answer({ ...due, failures: [] })
    expect((await run()).status).toBe(200)
    expect(h.sendEmail).not.toHaveBeenCalled()
    expect(marked()).toHaveLength(0)
  })

  it('tries again next hour when no email got out or email is not set up', async () => {
    answer(due)
    h.sendEmail.mockRejectedValue(new Error('down'))
    expect((await run()).status).toBe(500)
    h.ready = false
    expect((await run()).status).toBe(500)
    expect(marked()).toHaveLength(0)
  })

  it('marks it when at least one email got out', async () => {
    answer(due)
    h.sendEmail.mockRejectedValueOnce(new Error('bad address'))
    expect((await run()).status).toBe(200)
    expect(marked()).toHaveLength(1)
  })
})
