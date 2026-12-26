import { NextResponse } from 'next/server'
import { clientIp } from '@/lib/net/client-ip'
import { createAdminPgDb } from '@/lib/postgres/db'
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit'

/**
 * POST /api/csat
 * Public endpoint — called from the CSAT survey link sent after close.
 * Body: { conversation_id, account_id, score, comment? }
 *
 * account_id + conversation_id ownership is verified before insert.
 */
export async function POST(request: Request) {
  const rate = checkRateLimit(`csat:${clientIp(request.headers)}`, { limit: 20, windowMs: 60_000 })
  if (!rate.success) return rateLimitResponse(rate)

  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid body' }, { status: 400 })
  }

  const conversationId =
    typeof body.conversation_id === 'string' ? body.conversation_id.trim() : ''
  const accountId = typeof body.account_id === 'string' ? body.account_id.trim() : ''
  const score = Number(body.score)
  const comment =
    typeof body.comment === 'string' && body.comment.trim() ? body.comment.trim() : null

  if (!conversationId || !accountId) {
    return NextResponse.json({ error: 'conversation_id and account_id required' }, { status: 400 })
  }
  if (!Number.isInteger(score) || score < 1 || score > 10) {
    return NextResponse.json({ error: 'score must be an integer 1–10' }, { status: 400 })
  }

  const db = createAdminPgDb()

  // Verify the conversation belongs to the account
  const { data: conv } = await db
    .from('conversations')
    .select('id')
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (!conv) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  // Check CSAT is enabled for this account
  const { data: acct } = await db
    .from('accounts')
    .select('csat_enabled, csat_scale')
    .eq('id', accountId)
    .maybeSingle()
  if (!acct?.csat_enabled) {
    return NextResponse.json({ error: 'CSAT is not enabled' }, { status: 400 })
  }
  if (score > (acct.csat_scale ?? 5)) {
    return NextResponse.json(
      { error: `score must be 1–${acct.csat_scale}` },
      { status: 400 },
    )
  }

  // Prevent duplicate responses per conversation
  const { data: existing } = await db
    .from('csat_responses')
    .select('id')
    .eq('conversation_id', conversationId)
    .maybeSingle()
  if (existing) {
    return NextResponse.json({ error: 'Already responded' }, { status: 409 })
  }

  const { error } = await db.from('csat_responses').insert({
    account_id: accountId,
    conversation_id: conversationId,
    score,
    comment,
  })
  if (error) {
    console.error('[csat POST] insert error:', error)
    return NextResponse.json({ error: 'Failed to save' }, { status: 500 })
  }

  return NextResponse.json({ success: true })
}
