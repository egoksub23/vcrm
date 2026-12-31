import { NextResponse } from 'next/server'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireCapability('channels.view-all')
    const { id } = await params
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'body required' }, { status: 400 })

    const allowed: Record<string, unknown> = {}
    if (body.mode !== undefined) {
      if (!['hard', 'soft'].includes(body.mode as string)) {
        return NextResponse.json({ error: 'invalid mode' }, { status: 400 })
      }
      allowed.mode = body.mode
    }
    if (body.reason !== undefined) allowed.reason = body.reason
    allowed.updated_at = new Date().toISOString()

    const { data, error } = await ctx.supabase
      .from('email_suppression_rules')
      .update(allowed)
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select()
      .single()

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!data) return NextResponse.json({ error: 'not found' }, { status: 404 })
    return NextResponse.json({ rule: data })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireCapability('channels.view-all')
    const { id } = await params

    // Reopen any conversations that were soft-closed by this rule.
    await ctx.supabase
      .from('conversations')
      .update({ status: 'open', suppressed_by_rule_id: null })
      .eq('account_id', ctx.accountId)
      .eq('suppressed_by_rule_id', id)

    const { error } = await ctx.supabase
      .from('email_suppression_rules')
      .delete()
      .eq('id', id)
      .eq('account_id', ctx.accountId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return new NextResponse(null, { status: 204 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
