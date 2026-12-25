import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'

/**
 * GET /api/knowledge/gaps/count
 *
 * Lightweight endpoint: returns only the count of open knowledge gaps.
 * Used by the sidebar badge — doesn't need the full gaps list.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { count, error } = await supabase
      .from('knowledge_gaps')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('status', 'open')
    if (error) {
      console.error('[knowledge/gaps/count] error:', error)
      return NextResponse.json({ count: 0 })
    }
    return NextResponse.json({ count: count ?? 0 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
