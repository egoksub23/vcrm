import { NextResponse } from 'next/server'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'

export async function GET() {
  try {
    const ctx = await requireCapability('channels.view-all')
    const { data, error } = await ctx.supabase
      .from('email_routing_rules')
      .select('id, name, condition_prompt, team_id, tag_ids, priority, is_active, created_at')
      .eq('account_id', ctx.accountId)
      .order('priority', { ascending: true })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ rules: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireCapability('channels.view-all')
    const body = (await request.json().catch(() => null)) as {
      name?: string
      condition_prompt?: string
      team_id?: string | null
      tag_ids?: string[]
      priority?: number
      is_active?: boolean
    } | null

    if (!body?.name?.trim()) return NextResponse.json({ error: 'name required' }, { status: 400 })
    if (!body.condition_prompt?.trim()) return NextResponse.json({ error: 'condition_prompt required' }, { status: 400 })

    const { data, error } = await ctx.supabase
      .from('email_routing_rules')
      .insert({
        account_id: ctx.accountId,
        name: body.name.trim(),
        condition_prompt: body.condition_prompt.trim(),
        team_id: body.team_id ?? null,
        tag_ids: body.tag_ids ?? [],
        priority: body.priority ?? 0,
        is_active: body.is_active ?? true,
      })
      .select()
      .single()

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ rule: data }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
