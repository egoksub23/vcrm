import { NextResponse } from 'next/server'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requireCapability('channels.view-all')
    const { id } = await params
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'body required' }, { status: 400 })

    const allowed: Record<string, unknown> = {}
    if (typeof body.name === 'string') allowed.name = body.name.trim()
    if (typeof body.condition_prompt === 'string') allowed.condition_prompt = body.condition_prompt.trim()
    if ('team_id' in body) allowed.team_id = body.team_id ?? null
    if (Array.isArray(body.tag_ids)) allowed.tag_ids = body.tag_ids
    if (typeof body.priority === 'number') allowed.priority = body.priority
    if (typeof body.is_active === 'boolean') allowed.is_active = body.is_active
    allowed.updated_at = new Date().toISOString()

    const { data, error } = await ctx.supabase
      .from('email_routing_rules')
      .update(allowed)
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select()
      .single()

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json({ rule: data })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requireCapability('channels.view-all')
    const { id } = await params
    const { error } = await ctx.supabase
      .from('email_routing_rules')
      .delete()
      .eq('id', id)
      .eq('account_id', ctx.accountId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ success: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
