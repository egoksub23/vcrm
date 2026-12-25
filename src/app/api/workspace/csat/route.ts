import { NextResponse } from 'next/server'
import { getCurrentAccount, requireCapability, toErrorResponse } from '@/lib/auth/account'

/**
 * GET /api/workspace/csat
 * Returns the CSAT configuration for the account.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase
      .from('accounts')
      .select('csat_enabled, csat_message, csat_scale')
      .eq('id', accountId)
      .maybeSingle()
    if (error) {
      console.error('[workspace/csat GET] error:', error)
      return NextResponse.json({ error: 'Failed to load' }, { status: 500 })
    }
    return NextResponse.json({
      csat_enabled: data?.csat_enabled ?? false,
      csat_message: data?.csat_message ?? 'How would you rate your support experience?',
      csat_scale: data?.csat_scale ?? 5,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/workspace/csat  (admin+)
 * Body: { csat_enabled?: boolean, csat_message?: string, csat_scale?: number }
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await requireCapability('settings.workspace')
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid body' }, { status: 400 })
    }

    const patch: Record<string, unknown> = {}
    if (typeof body.csat_enabled === 'boolean') patch.csat_enabled = body.csat_enabled
    if (typeof body.csat_message === 'string') {
      const msg = body.csat_message.trim()
      patch.csat_message = msg || null
    }
    if (typeof body.csat_scale === 'number') {
      const scale = Math.min(10, Math.max(3, Math.floor(body.csat_scale)))
      patch.csat_scale = scale
    }

    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ success: true })
    }

    const { error } = await supabase
      .from('accounts')
      .update(patch)
      .eq('id', accountId)
    if (error) {
      console.error('[workspace/csat POST] error:', error)
      return NextResponse.json({ error: 'Failed to save' }, { status: 500 })
    }
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
