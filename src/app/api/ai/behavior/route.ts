import { NextResponse } from 'next/server'
import { getCurrentAccount, requireCapability, toErrorResponse } from '@/lib/auth/account'

/**
 * GET /api/ai/behavior
 * Returns the AI behavioral flags (triage, reply language) for the account.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('ai_configs')
      .select('triage_enabled, reply_in_customer_language')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) {
      console.error('[ai/behavior GET] error:', error)
      return NextResponse.json({ error: 'Failed to load' }, { status: 500 })
    }
    return NextResponse.json({
      triage_enabled: data?.triage_enabled ?? false,
      reply_in_customer_language: data?.reply_in_customer_language ?? true,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/ai/behavior  (admin+)
 * Body: { triage_enabled?: boolean, reply_in_customer_language?: boolean }
 * Updates AI behavioral flags. No-ops if no ai_configs row exists yet.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await requireCapability('ai.configure')
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid body' }, { status: 400 })
    }

    const patch: Record<string, unknown> = {}
    if (typeof body.triage_enabled === 'boolean') patch.triage_enabled = body.triage_enabled
    if (typeof body.reply_in_customer_language === 'boolean')
      patch.reply_in_customer_language = body.reply_in_customer_language

    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ success: true })
    }

    const { data: existing } = await supabase
      .from('ai_configs')
      .select('id')
      .eq('account_id', accountId)
      .maybeSingle()

    if (!existing) {
      return NextResponse.json(
        { error: 'AI is not configured yet. Set up a connection in Agents → AI first.' },
        { status: 400 },
      )
    }

    const { error } = await supabase
      .from('ai_configs')
      .update(patch)
      .eq('account_id', accountId)
    if (error) {
      console.error('[ai/behavior POST] error:', error)
      return NextResponse.json({ error: 'Failed to save' }, { status: 500 })
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
