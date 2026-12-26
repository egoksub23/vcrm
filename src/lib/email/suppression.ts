import { type PgDb } from '@/lib/postgres/db'

export interface SuppressionRule {
  id: string
  mode: 'hard' | 'soft'
  pattern: string
  pattern_type: 'email' | 'domain' | 'wildcard'
}

function matchesRule(fromEmail: string, rule: SuppressionRule): boolean {
  const email = fromEmail.toLowerCase()
  const pattern = rule.pattern.toLowerCase()

  if (rule.pattern_type === 'email') {
    return email === pattern
  }
  if (rule.pattern_type === 'domain') {
    return email.endsWith('@' + pattern)
  }
  if (rule.pattern_type === 'wildcard') {
    // e.g. *.example.com matches sub.example.com
    // pattern stored without leading @
    const escaped = pattern.replace(/\./g, '\\.').replace(/\*/g, '[^@.]+')
    return new RegExp(`@${escaped}$`).test(email)
  }
  return false
}

/**
 * Returns the first matching suppression rule for `fromEmail`, or null
 * if the sender is not suppressed. Uses the admin db so this runs in
 * the webhook context (no authenticated user session).
 */
export async function checkEmailSuppression(
  admin: PgDb,
  accountId: string,
  fromEmail: string,
): Promise<SuppressionRule | null> {
  const { data: rules, error } = await admin
    .from('email_suppression_rules')
    .select('id, mode, pattern, pattern_type')
    .eq('account_id', accountId)

  if (error || !rules) return null

  for (const rule of rules as SuppressionRule[]) {
    if (matchesRule(fromEmail, rule)) return rule
  }
  return null
}
