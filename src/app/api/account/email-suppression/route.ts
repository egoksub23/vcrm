import { NextResponse } from 'next/server'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'

export async function GET() {
  try {
    const ctx = await requireCapability('channels.view-all')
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

/** Convert a suppression pattern to a SQL ILIKE expression for the contacts.email column. */
function patternToContactFilter(patternType: string, pattern: string): string | null {
  if (patternType === 'email') return pattern.toLowerCase()
  if (patternType === 'domain') return `%@${pattern.toLowerCase()}`
  if (patternType === 'wildcard') {
    // *.example.com → %@%.example.com (approximate — uses % instead of [^@.]+)
    return `%@${pattern.toLowerCase().replace(/\*/g, '%')}`
  }
  return null
}

export async function POST(request: Request) {
  try {
    const ctx = await requireCapability('channels.view-all')
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'body required' }, { status: 400 })

    const { pattern, pattern_type, mode, reason, added_from, added_from_description } = body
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
        added_from: added_from || 'settings',
        added_from_description: added_from_description || null,
      })
      .select()
      .single()

    if (error) {
      if (error.code === '23505') {
        return NextResponse.json({ error: 'A rule for this pattern already exists' }, { status: 409 })
      }
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    // Close existing open email conversations that match the new rule.
    let suppressedCount = 0
    const likeFilter = patternToContactFilter(pattern_type as string, (pattern as string).trim())
    if (likeFilter) {
      const emailFilter = pattern_type === 'email'
        ? { column: 'email', value: likeFilter, operator: 'eq' as const }
        : { column: 'email', value: likeFilter, operator: 'ilike' as const }

      const contactQuery = ctx.supabase
        .from('contacts')
        .select('id')
        .eq('account_id', ctx.accountId)
      const { data: contacts } = emailFilter.operator === 'eq'
        ? await contactQuery.eq('email', emailFilter.value)
        : await contactQuery.ilike('email', emailFilter.value)

      if (contacts && contacts.length > 0) {
        const contactIds = contacts.map((c: { id: string }) => c.id)
        const { count } = await ctx.supabase
          .from('conversations')
          .update({
            status: 'closed',
            closed_at: new Date().toISOString(),
            suppressed_by_rule_id: data.id,
          })
          .eq('account_id', ctx.accountId)
          .in('contact_id', contactIds)
          .eq('last_channel_type', 'email')
          .neq('status', 'closed')
          .select('id', { count: 'exact', head: true })
        suppressedCount = count ?? 0
      }
    }

    return NextResponse.json({ rule: data, suppressed_count: suppressedCount }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
