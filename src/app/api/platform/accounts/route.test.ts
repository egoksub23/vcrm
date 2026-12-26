import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  requirePlatformAdmin: vi.fn(),
  rpc: vi.fn(),
  storeRecoveryToken: vi.fn(),
  sendWelcome: vi.fn(),
  sendAdminInvite: vi.fn(),
  /** Logins that already exist, by lower-case email. */
  logins: new Set<string>(),
  /** Every statement sent straight to the database, with its values. */
  statements: [] as { text: string; values: unknown[] }[],
  profileRow: { account_id: 'acct-new' } as { account_id?: string } | null,
  accountUpdates: [] as Record<string, unknown>[],
  platformUpdates: [] as Record<string, unknown>[],
}))

vi.mock('@/lib/platform/auth', () => ({ requirePlatformAdmin: h.requirePlatformAdmin }))
vi.mock('@/lib/auth/account', () => ({
  toErrorResponse: (err: unknown) =>
    Response.json({ error: (err as Error).message }, { status: (err as { status?: number }).status ?? 500 }),
}))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ success: true }),
  rateLimitResponse: vi.fn(),
  RATE_LIMITS: { adminAction: {} },
}))
vi.mock('@/lib/email/tenant-welcome-email', () => ({ sendTenantWelcomeEmail: h.sendWelcome }))
vi.mock('@/lib/email/platform-admin-invite-email', () => ({ sendPlatformAdminInviteEmail: h.sendAdminInvite }))
vi.mock('@/lib/auth/tokens', () => ({ storeRecoveryToken: h.storeRecoveryToken }))
vi.mock('@/lib/postgres/client', () => ({
  getPool: () =>
    Object.assign(
      async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const text = strings.join('?').replace(/\s+/g, ' ').trim()
        h.statements.push({ text, values })
        if (text.startsWith('SELECT id FROM auth.users')) return h.logins.has(String(values[0]).toLowerCase()) ? [{ id: 'user-old' }] : []
        if (text.startsWith('INSERT INTO auth.users')) return [{ id: 'user-new' }]
        return []
      },
      { json: (value: unknown) => value },
    ),
}))
vi.mock('@/lib/postgres/db', () => ({
  createAdminPgDb: () => ({
    from: (table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: h.profileRow, error: null }) }) }),
      update: (patch: Record<string, unknown>) => {
        if (table === 'accounts') h.accountUpdates.push(patch)
        return { eq: async () => ({ error: null }) }
      },
      upsert: async (row: Record<string, unknown>) => {
        if (table === 'account_platform') h.platformUpdates.push(row)
        return { error: null }
      },
    }),
  }),
}))

import { GET, POST } from './route'

const post = (body: unknown) =>
  POST(
    new Request('http://localhost/api/platform/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', host: 'crm.test' },
      body: JSON.stringify(body),
    }),
  )

/** The values of the statements that start with `start`. */
const sent = (start: string) => h.statements.filter((q) => q.text.startsWith(start)).map((q) => q.values)

const VALID = { companyName: 'Acme Sdn Bhd', ownerEmail: 'Boss@Acme.com', ownerName: 'Ann', plan: 'pro', seats: 8 }

beforeEach(() => {
  for (const k of ['requirePlatformAdmin', 'rpc', 'storeRecoveryToken', 'sendWelcome', 'sendAdminInvite'] as const) h[k].mockReset()
  h.profileRow = { account_id: 'acct-new' }
  h.accountUpdates = []
  h.platformUpdates = []
  h.requirePlatformAdmin.mockResolvedValue({ supabase: { rpc: h.rpc }, userId: 'op-1' })
  h.logins.clear()
  h.statements = []
  h.storeRecoveryToken.mockResolvedValue('HASH123')
  h.sendAdminInvite.mockResolvedValue(true)
  h.sendWelcome.mockResolvedValue(true)
  delete process.env.NEXT_PUBLIC_SITE_URL
})

describe('GET /api/platform/accounts', () => {
  it('returns the operator list from the RPC', async () => {
    h.rpc.mockResolvedValue({ data: [{ id: 'a', name: 'Acme' }], error: null })
    const res = await GET()
    expect(res.status).toBe(200)
    expect((await res.json()).accounts).toEqual([{ id: 'a', name: 'Acme' }])
    expect(h.rpc).toHaveBeenCalledWith('platform_list_accounts')
  })

  it('refuses a caller who is not a platform admin', async () => {
    h.requirePlatformAdmin.mockRejectedValue(Object.assign(new Error('Platform administrator access required'), { status: 403 }))
    const res = await GET()
    expect(res.status).toBe(403)
    expect(h.rpc).not.toHaveBeenCalled()
  })
})

describe('POST /api/platform/accounts', () => {
  it('creates the login flagged as provisioned, names the account, applies plan/seats and emails the link', async () => {
    const res = await post(VALID)
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toEqual({ accountId: 'acct-new', emailed: true, invitesSent: [] })

    // `provisioned` is what the invite-only signup gate recognises
    expect(sent('INSERT INTO auth.users')).toEqual([['boss@acme.com', { full_name: 'Ann' }, { provisioned: true }]])
    expect(h.storeRecoveryToken).toHaveBeenCalledWith('boss@acme.com')
    expect(h.accountUpdates).toEqual([{ name: 'Acme Sdn Bhd' }])
    expect(h.platformUpdates).toEqual([{ account_id: 'acct-new', plan: 'pro', limits: { seats: 8 } }])

    const welcome = h.sendWelcome.mock.calls[0][0]
    expect(welcome.to).toBe('boss@acme.com')
    expect(welcome.url).toBe(
      'http://localhost/auth/confirm?token_hash=HASH123&type=recovery&next=%2Freset-password',
    )
  })

  it('invites the other admins, keeping only the hash of each link', async () => {
    h.sendAdminInvite.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const res = await post({ ...VALID, adminEmails: ['two@acme.com', 'three@acme.com'] })
    expect((await res.json()).invitesSent).toEqual(['two@acme.com'])
    const invitations = sent('INSERT INTO account_invitations')
    expect(invitations.map((v) => v.slice(0, 2))).toEqual([['acct-new', 'two@acme.com'], ['acct-new', 'three@acme.com']])
    const link = String(h.sendAdminInvite.mock.calls[0][0].url)
    expect(link).toContain('/join/')
    expect(invitations[0]).not.toContain(link.split('/join/')[1])
  })

  it('still answers 201, with a warning, when the password link could not be made', async () => {
    h.storeRecoveryToken.mockResolvedValue(null)
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await post(VALID)
      expect(res.status).toBe(201)
      expect(await res.json()).toMatchObject({ accountId: 'acct-new', emailed: false, warning: expect.any(String) })
    } finally {
      err.mockRestore()
    }
    expect(h.sendWelcome).not.toHaveBeenCalled()
  })

  it('returns the one-time link to the operator when no email provider is configured', async () => {
    h.sendWelcome.mockResolvedValue(false)
    const res = await post({ companyName: 'Acme', ownerEmail: 'a@b.co' })
    const body = await res.json()
    expect(body.emailed).toBe(false)
    expect(body.setPasswordUrl).toContain('/auth/confirm?token_hash=HASH123')
  })

  it('rejects a bad body before touching auth', async () => {
    const res = await post({ companyName: '', ownerEmail: 'nope' })
    expect(res.status).toBe(400)
    expect(h.statements).toEqual([])
  })

  it('answers 409 when the email already has a login', async () => {
    h.logins.add('boss@acme.com')
    const res = await post(VALID)
    expect(res.status).toBe(409)
    expect(sent('INSERT INTO auth.users')).toEqual([])
  })

  it('removes the new login and fails when no workspace was built for it', async () => {
    h.profileRow = null
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await post(VALID)
      expect(res.status).toBe(500)
    } finally {
      err.mockRestore()
    }
    expect(sent('DELETE FROM auth.users')).toEqual([['user-new']])
  })

  it('refuses a caller who is not a platform admin without creating anything', async () => {
    h.requirePlatformAdmin.mockRejectedValue(Object.assign(new Error('Platform administrator access required'), { status: 403 }))
    const res = await post(VALID)
    expect(res.status).toBe(403)
    expect(h.statements).toEqual([])
  })
})
