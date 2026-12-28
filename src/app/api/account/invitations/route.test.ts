import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  requireCapability: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  sendInvitationEmail: vi.fn(),
  cleared: [] as unknown[][],
}))

// delete().eq().is().lte() on account_invitations: records each filter.
function deleteChain() {
  const chain: Record<string, unknown> = {}
  for (const m of ['eq', 'is', 'lte']) chain[m] = (...args: unknown[]) => (h.cleared.push([m, ...args]), chain)
  chain.then = (resolve: (v: unknown) => unknown) => resolve({ error: null })
  return chain
}

vi.mock('@/lib/auth/account', () => ({
  requireCapability: h.requireCapability,
  toErrorResponse: () => Response.json({ error: 'auth failed' }, { status: 403 }),
}))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ success: true }),
  rateLimitResponse: vi.fn(),
  RATE_LIMITS: { adminAction: {} },
}))
vi.mock('@/lib/email/invitation-email', () => ({
  sendInvitationEmail: h.sendInvitationEmail,
}))

import { POST } from './route'

function ctx(role: string, seats?: { limit: number; members: number; pending: number }) {
  const single = vi.fn(async () => ({
    data: {
      id: 'inv-1',
      role: 'agent',
      label: null,
      email: null,
      email_sent_at: null,
      expires_at: 'x',
      created_at: 'y',
    },
    error: null,
  }))
  h.insert.mockReturnValue({ select: () => ({ single }) })
  const eq = vi.fn(async () => ({ error: null }))
  h.update.mockReturnValue({ eq })
  // Seat counting (migration 132): profiles = members, account_invitations
  // select = pending. Only reached when the account has a seats limit.
  const counted = (table: string) => {
    const result = { count: table === 'profiles' ? seats?.members ?? 0 : seats?.pending ?? 0, error: null }
    const chain: Record<string, unknown> = {}
    for (const m of ['eq', 'is', 'gt']) chain[m] = () => chain
    chain.then = (resolve: (v: unknown) => unknown) => resolve(result)
    return chain
  }
  return {
    supabase: {
      from: (table: string) => ({
        insert: h.insert,
        update: h.update,
        delete: deleteChain,
        select: () => counted(table),
      }),
    },
    account: { id: 'a1', name: 'Acme' },
    userId: 'u1',
    accountId: 'a1',
    role,
    platform: seats
      ? { status: 'active', plan: 'standard', limits: { seats: seats.limit }, features: {}, suspendedReason: null }
      : undefined,
  }
}

const post = (role: unknown, extra: Record<string, unknown> = {}) =>
  POST(
    new Request('http://localhost/api/account/invitations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', host: 'crm.test' },
      body: JSON.stringify({ role, ...extra }),
    }),
  )

const TEAM_A = '11111111-1111-4111-8111-111111111111'
const TEAM_B = '22222222-2222-4222-8222-222222222222'

beforeEach(() => {
  h.requireCapability.mockReset()
  h.insert.mockReset()
  h.update.mockReset()
  h.sendInvitationEmail.mockReset()
  h.cleared.length = 0
})

describe('POST /api/account/invitations', () => {
  it('refuses a new invitation once members plus pending invites fill the seat limit', async () => {
    h.requireCapability.mockResolvedValue(ctx('admin', { limit: 5, members: 3, pending: 2 }))
    const res = await post('agent')
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body.code).toBe('seat_limit_reached')
    expect(body.error).toMatch(/5 of 5 seats/)
    expect(h.insert).not.toHaveBeenCalled()
  })

  it('allows an invitation while a seat is still free', async () => {
    h.requireCapability.mockResolvedValue(ctx('admin', { limit: 5, members: 3, pending: 1 }))
    const res = await post('agent')
    expect(res.status).toBe(201)
    expect(h.insert).toHaveBeenCalledTimes(1)
  })

  it('needs the members.invite capability', async () => {
    h.requireCapability.mockResolvedValue(ctx('admin'))
    await post('agent')
    expect(h.requireCapability).toHaveBeenCalledWith('members.invite')
  })

  it('lets an admin invite an agent or a viewer', async () => {
    for (const role of ['agent', 'viewer']) {
      h.requireCapability.mockResolvedValue(ctx('admin'))
      const res = await post(role)
      expect(res.status).toBe(201)
    }
    expect(h.insert).toHaveBeenCalledTimes(2)
  })

  it('refuses an admin who invites an admin, with a 403 before anything is inserted', async () => {
    h.requireCapability.mockResolvedValue(ctx('admin'))
    const res = await post('admin')
    expect(res.status).toBe(403)
    expect((await res.json()).error).toMatch(/at or above your own role/i)
    expect(h.insert).not.toHaveBeenCalled()
  })

  it('lets an owner invite an admin, an agent or a viewer', async () => {
    for (const role of ['admin', 'agent', 'viewer']) {
      h.requireCapability.mockResolvedValue(ctx('owner'))
      expect((await post(role)).status).toBe(201)
    }
  })

  it('never lets anyone invite an owner (400)', async () => {
    h.requireCapability.mockResolvedValue(ctx('owner'))
    expect((await post('owner')).status).toBe(400)
    expect(h.insert).not.toHaveBeenCalled()
  })

  it('stores the teams the invitee joins (de-duplicated)', async () => {
    h.requireCapability.mockResolvedValue(ctx('admin'))
    const res = await post('agent', { teamIds: [TEAM_A, TEAM_B, TEAM_A] })
    expect(res.status).toBe(201)
    expect(h.insert).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'agent', team_ids: [TEAM_A, TEAM_B] }),
    )
  })

  it('defaults to no teams when none are sent', async () => {
    h.requireCapability.mockResolvedValue(ctx('admin'))
    await post('agent')
    expect(h.insert).toHaveBeenCalledWith(expect.objectContaining({ team_ids: [] }))
  })

  it('rejects malformed team ids with a 400 before inserting', async () => {
    h.requireCapability.mockResolvedValue(ctx('admin'))
    expect((await post('agent', { teamIds: ['nope'] })).status).toBe(400)
    expect((await post('agent', { teamIds: TEAM_A })).status).toBe(400)
    expect(h.insert).not.toHaveBeenCalled()
  })

  it('still refuses a role at or above the inviter even with teams', async () => {
    h.requireCapability.mockResolvedValue(ctx('admin'))
    const res = await post('admin', { teamIds: [TEAM_A] })
    expect(res.status).toBe(403)
    expect(h.insert).not.toHaveBeenCalled()
  })

  it('refuses a caller without the capability', async () => {
    h.requireCapability.mockRejectedValue(new Error('nope'))
    expect((await post('agent')).status).toBe(403)
    expect(h.insert).not.toHaveBeenCalled()
  })
})

// ------------------------------------------------------------
// Email delivery (migration 109 / Resend) — only exercised when an
// `email` is set on the invite; a plain link invite never touches
// sendInvitationEmail (covered above).
// ------------------------------------------------------------
function ctxWithEmail(email: string | null) {
  const single = vi.fn(async () => ({
    data: {
      id: 'inv-1',
      role: 'agent',
      label: null,
      email,
      email_sent_at: null,
      expires_at: 'x',
      created_at: 'y',
    },
    error: null,
  }))
  h.insert.mockReturnValue({ select: () => ({ single }) })
  const eq = vi.fn(async () => ({ error: null }))
  h.update.mockReturnValue({ eq })
  return {
    supabase: { from: () => ({ insert: h.insert, update: h.update, delete: deleteChain }) },
    account: { id: 'a1', name: 'Acme' },
    userId: 'u1',
    accountId: 'a1',
    role: 'admin',
  }
}

describe('POST /api/account/invitations — email delivery', () => {
  it('clears an expired invitation for the same address first, and only that', async () => {
    h.requireCapability.mockResolvedValue(ctxWithEmail('teammate@example.com'))
    expect((await post('agent', { email: 'Teammate@example.com' })).status).toBe(201)
    expect(h.cleared).toEqual([
      ['eq', 'account_id', 'a1'],
      ['eq', 'email', 'teammate@example.com'],
      ['is', 'accepted_at', null],
      ['lte', 'expires_at', expect.any(String)],
    ])
  })

  it('never calls sendInvitationEmail for a plain link invite (no email set)', async () => {
    h.requireCapability.mockResolvedValue(ctxWithEmail(null))
    const res = await post('agent')
    expect(res.status).toBe(201)
    expect(h.sendInvitationEmail).not.toHaveBeenCalled()
    const body = await res.json()
    expect(body.emailSent).toBe(false)
    expect(body.emailError).toBeNull()
  })

  it('sends via Resend, stamps email_sent_at, and reports emailSent: true', async () => {
    h.requireCapability.mockResolvedValue(ctxWithEmail('teammate@example.com'))
    h.sendInvitationEmail.mockResolvedValue(true)

    const res = await post('agent', { email: 'teammate@example.com' })
    expect(res.status).toBe(201)
    expect(h.sendInvitationEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'teammate@example.com', accountName: 'Acme', role: 'agent' }),
    )
    expect(h.update).toHaveBeenCalledWith(
      expect.objectContaining({ email_sent_at: expect.any(String) }),
    )
    const body = await res.json()
    expect(body.emailSent).toBe(true)
    expect(body.emailError).toBeNull()
  })

  it('reports emailSent: false with no error when Resend is not configured', async () => {
    h.requireCapability.mockResolvedValue(ctxWithEmail('teammate@example.com'))
    h.sendInvitationEmail.mockResolvedValue(false)

    const res = await post('agent', { email: 'teammate@example.com' })
    expect(res.status).toBe(201)
    expect(h.update).not.toHaveBeenCalled()
    const body = await res.json()
    expect(body.emailSent).toBe(false)
    expect(body.emailError).toBeNull()
  })

  it('still creates the invite and returns the link when the send throws', async () => {
    h.requireCapability.mockResolvedValue(ctxWithEmail('teammate@example.com'))
    h.sendInvitationEmail.mockRejectedValue(new Error('Resend request failed: 422'))

    const res = await post('agent', { email: 'teammate@example.com' })
    expect(res.status).toBe(201)
    expect(h.update).not.toHaveBeenCalled()
    const body = await res.json()
    expect(body.emailSent).toBe(false)
    expect(body.emailError).toBe('Resend request failed: 422')
    expect(body.url).toContain('/join/')
  })
})

// Add-on roles (migration 191): an invitation may carry them; the database trigger keeps only this workspace's and refuses one the inviter cannot give.
describe('POST /api/account/invitations with add-on roles', () => {
  const ADDON_A = '33333333-3333-4333-8333-333333333333'
  const ADDON_B = '44444444-4444-4444-8444-444444444444'

  it('stores the add-on role ids on the invitation, each once, and carries none by default', async () => {
    h.requireCapability.mockResolvedValue(ctx('admin'))
    await post('agent', { addonRoleIds: [ADDON_A.toUpperCase(), ADDON_B, ADDON_A] })
    expect(h.insert.mock.calls[0][0]).toMatchObject({ addon_role_ids: [ADDON_A, ADDON_B] })
    h.requireCapability.mockResolvedValue(ctx('admin'))
    await post('agent')
    expect(h.insert.mock.calls[1][0]).toMatchObject({ addon_role_ids: [] })
  })

  it('refuses something that is not a list of role ids, with a 400 before anything is inserted', async () => {
    for (const addonRoleIds of ['x', ['nope'], [1], Array.from({ length: 51 }, () => ADDON_A)]) {
      h.requireCapability.mockResolvedValue(ctx('admin'))
      expect((await post('agent', { addonRoleIds })).status, JSON.stringify(addonRoleIds)).toBe(400)
    }
    expect(h.insert).not.toHaveBeenCalled()
  })

  it("passes the database's refusal on in its own words: 403 for an add-on the inviter cannot give, 400 for another workspace's role", async () => {
    for (const [code, status, message] of [
      ['42501', 403, "You cannot invite with an add-on role that includes 'kyc.decide', which you do not hold yourself"],
      ['22023', 400, 'Role not found'],
    ] as const) {
      const c = ctx('admin')
      h.requireCapability.mockResolvedValue(c)
      h.insert.mockReturnValue({ select: () => ({ single: async () => ({ data: null, error: { code, message } }) }) })
      const res = await post('agent', { addonRoleIds: [ADDON_A] })
      expect(res.status).toBe(status)
      expect((await res.json()).error).toBe(message)
    }
  })
})
