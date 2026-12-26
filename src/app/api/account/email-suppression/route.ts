import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'

export async function GET() {
  try {
    const ctx = await getCurrentAccount()
    const { data, error } = await ctx.supabase
      .from('email_suppression_rules')
      .select('*')
      .eq('account_id', ctx.accountId)
      .order('created_at', { ascending: false })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ rules: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await getCurrentAccount()
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'body required' }, { status: 400 })

    const { pattern, pattern_type, mode, reason } = body
    if (!pattern || !pattern_type || !mode) {
      return NextResponse.json({ error: 'pattern, pattern_type and mode are required' }, { status: 400 })
    }
    if (!['email', 'domain', 'wildcard'].includes(pattern_type as string)) {
      return NextResponse.json({ error: 'invalid pattern_type' }, { status: 400 })
    }
    if (!['hard', 'soft'].includes(mode as string)) {
      return NextResponse.json({ error: 'invalid mode' }, { status: 400 })
    }

    const { data, error } = await ctx.supabase
      .from('email_suppression_rules')
      .insert({
        account_id: ctx.accountId,
        pattern: (pattern as string).toLowerCase().trim(),
        pattern_type,
        mode,
        reason: reason || null,
        created_by: ctx.userId,
      })
      .select()
      .single()

    if (error) {
      if (error.code === '23505') {
        return NextResponse.json({ error: 'A rule for this pattern already exists' }, { status: 409 })
      }
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    return NextResponse.json({ rule: data }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
