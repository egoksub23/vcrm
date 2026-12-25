import { type PgDb, createAdminPgDb } from '@/lib/postgres/db'
import { loadAiConfig } from '@/lib/ai/config'
import { generateReply } from '@/lib/ai/generate'
import { logAiUsage } from '@/lib/ai/usage'
import { addConversationLabelAndDispatch } from '@/lib/conversations/label-events'

export interface TriageResult {
  teamId: string | null
  labelIds: string[]
  skipped?: string
}

/**
 * Run AI triage on an existing conversation: suggest and apply a team and
 * labels based on the first few messages. Uses the `auto_label` task
 * routing so it can be pointed at a cheaper model than the reply assistant.
 *
 * Never throws — a triage failure must not affect the inbound message path.
 */
export async function runAiTriage(
  db: PgDb,
  accountId: string,
  conversationId: string,
): Promise<TriageResult> {
  const none = (skipped?: string): TriageResult => ({ teamId: null, labelIds: [], skipped })

  try {
    const { data: aiRow } = await db
      .from('ai_configs')
      .select('triage_enabled')
      .eq('account_id', accountId)
      .maybeSingle()
    if (!aiRow?.triage_enabled) return none('triage_disabled')

    const config = await loadAiConfig(db, accountId, { task: 'auto_label' })
    if (!config) return none('ai_not_configured')

    const [teamsRes, tagsRes, messagesRes] = await Promise.all([
      db.from('teams').select('id, name').eq('account_id', accountId),
      db.from('tags').select('id, name').eq('account_id', accountId).eq('is_active', true),
      db
        .from('messages')
        .select('body, direction')
        .eq('conversation_id', conversationId)
        .order('created_at', { ascending: true })
        .limit(5),
    ])

    const teams: { id: string; name: string }[] = (teamsRes.data ?? []) as any
    const tags: { id: string; name: string }[] = (tagsRes.data ?? []) as any
    const msgs: { body: string; direction: string }[] = (messagesRes.data ?? []) as any

    if (msgs.length === 0) return none('no_messages')

    const msgText = msgs
      .map((m) => `${m.direction === 'inbound' ? 'Customer' : 'Agent'}: ${m.body}`)
      .join('\n')

    const teamList = teams.length
      ? teams.map((t) => `${t.id}: ${t.name}`).join('\n')
      : '(none available)'
    const labelList = tags.length
      ? tags.map((t) => `${t.id}: ${t.name}`).join('\n')
      : '(none available)'

    const systemPrompt = `You are an AI triage assistant for a customer support team.
Given the start of a conversation, choose the best team and labels to apply.
Reply with ONLY valid JSON (no markdown, no explanation): {"team_id": "uuid or null", "label_ids": ["uuid", ...]}
Use null for team_id if no team fits. Use [] for label_ids if no labels fit.

Teams:
${teamList}

Labels:
${labelList}`

    const { text, usage } = await generateReply({
      config,
      systemPrompt,
      messages: [{ role: 'user', content: `Conversation:\n${msgText}` }],
      maxOutputTokens: 300,
    })

    const jsonMatch = text.match(/\{[\s\S]*\}/)
    if (!jsonMatch) return none('parse_failed')

    let parsed: { team_id?: string | null; label_ids?: string[] }
    try {
      parsed = JSON.parse(jsonMatch[0])
    } catch {
      return none('parse_failed')
    }

    const teamIdSet = new Set(teams.map((t) => t.id))
    const tagIdSet = new Set(tags.map((t) => t.id))

    const teamId =
      typeof parsed.team_id === 'string' && teamIdSet.has(parsed.team_id)
        ? parsed.team_id
        : null
    const labelIds = Array.isArray(parsed.label_ids)
      ? parsed.label_ids.filter((id) => typeof id === 'string' && tagIdSet.has(id))
      : []

    if (teamId) {
      await db
        .from('conversations')
        .update({ team_id: teamId })
        .eq('id', conversationId)
        .eq('account_id', accountId)
    }

    for (const tagId of labelIds) {
      await addConversationLabelAndDispatch({ db, accountId, conversationId, tagId })
    }

    try {
      void logAiUsage(createAdminPgDb(), {
        accountId,
        conversationId,
        mode: 'auto_label',
        connectionId: config.connectionId ?? null,
        provider: config.provider,
        model: config.model,
        usage,
      })
    } catch {
      // best-effort
    }

    return { teamId, labelIds }
  } catch (err) {
    console.error('[ai/triage] error:', err)
    return none('error')
  }
}
