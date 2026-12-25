import { NextResponse } from 'next/server'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'
import { createAdminPgDb } from '@/lib/postgres/db'
import { runAiTriage } from '@/lib/ai/triage'

/**
 * POST /api/ai/triage
 * Body: { conversation_id: string }
 *
 * Manually trigger AI triage on a conversation — assigns team and labels
 * based on the opening messages. Agents can use this when a conversation
 * arrived before the triage job ran, or to re-triage after a topic change.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await requireCapability('ai.use')
    const body = await request.json().catch(() => null)
    const conversationId =
      body && typeof body.conversation_id === 'string' ? body.conversation_id.trim() : ''
    if (!conversationId) {
      return NextResponse.json({ error: 'conversation_id is required' }, { status: 400 })
    }

    const { data: conv } = await supabase
      .from('conversations')
      .select('id')
      .eq('id', conversationId)
      .maybeSingle()
    if (!conv) {
      return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
    }

    const db = createAdminPgDb()
    const result = await runAiTriage(db, accountId, conversationId)
    return NextResponse.json({ success: true, ...result })
  } catch (err) {
    return toErrorResponse(err)
  }
}
