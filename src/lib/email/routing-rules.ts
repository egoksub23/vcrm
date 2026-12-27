import { type PgDb, createAdminPgDb } from '@/lib/postgres/db'
import { loadAiConfig } from '@/lib/ai/config'
import { generateReply } from '@/lib/ai/generate'
import { logAiUsage } from '@/lib/ai/usage'
import { addConversationLabelAndDispatch } from '@/lib/conversations/label-events'

export interface RoutingRuleResult {
  ruleId: string | null
  ruleName: string | null
  teamId: string | null
  tagIds: string[]
  skipped?: string
}

/**
 * Evaluate email routing rules against a new inbound email.
 * Rules are checked in priority order; the first match wins.
 * Never throws — routing failure must not affect the inbound message path.
 *
 * Only call this for new conversations (convResult.created === true)
 * to avoid re-routing threaded replies.
 */
export async function applyEmailRoutingRules(
  db: PgDb,
  accountId: string,
  conversationId: string,
  emailContent: { subject: string | null; body: string; fromAddress: string },
): Promise<RoutingRuleResult> {
  const none = (skipped?: string): RoutingRuleResult => ({
    ruleId: null,
    ruleName: null,
    teamId: null,
    tagIds: [],
    skipped,
  })

  try {
    const { data: rules } = await db
      .from('email_routing_rules')
      .select('id, name, condition_prompt, team_id, tag_ids')
      .eq('account_id', accountId)
      .eq('is_active', true)
      .order('priority', { ascending: true })

    if (!rules || rules.length === 0) return none('no_rules')

    const config = await loadAiConfig(db, accountId, { task: 'auto_label' })
    if (!config) return none('ai_not_configured')

    const lines = [
      emailContent.subject ? `Subject: ${emailContent.subject}` : null,
      `From: ${emailContent.fromAddress}`,
      `Body:\n${emailContent.body.slice(0, 1000)}`,
    ].filter(Boolean)
    const emailText = lines.join('\n')

    for (const rule of rules) {
      const { text, usage } = await generateReply({
        config,
        systemPrompt: `You are an email routing assistant. Answer ONLY with "yes" or "no".\n\nCondition: ${rule.condition_prompt as string}`,
        messages: [{ role: 'user', content: `Email:\n${emailText}` }],
        maxOutputTokens: 10,
      })

      void logAiUsage(createAdminPgDb(), {
        accountId,
        conversationId,
        mode: 'auto_label',
        connectionId: config.connectionId ?? null,
        provider: config.provider,
        model: config.model,
        usage,
      }).catch(() => {})

      if (text.trim().toLowerCase().startsWith('yes')) {
        const teamId = (rule.team_id as string | null) ?? null
        const tagIds = (rule.tag_ids as string[]) ?? []

        if (teamId) {
          await db
            .from('conversations')
            .update({ team_id: teamId })
            .eq('id', conversationId)
            .eq('account_id', accountId)
        }

        for (const tagId of tagIds) {
          await addConversationLabelAndDispatch({ db, accountId, conversationId, tagId })
        }

        return {
          ruleId: rule.id as string,
          ruleName: rule.name as string,
          teamId,
          tagIds,
        }
      }
    }

    return none('no_match')
  } catch (err) {
    console.error('[email/routing-rules] error:', err)
    return none('error')
  }
}
