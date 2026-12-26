import type { PgDb } from '@/lib/postgres/db'

/** Extract a header value (case-insensitive) from an MS365 header array */
export function getEmailHeader(
  headers: { name: string; value: string }[],
  name: string,
): string | null {
  const lower = name.toLowerCase()
  return headers.find((h) => h.name.toLowerCase() === lower)?.value ?? null
}

/** Strip RFC2822 angle brackets: `<id@host>` → `id@host` */
export function stripAngleBrackets(value: string): string {
  return value.trim().replace(/^<|>$/g, '')
}

/**
 * Find an existing conversation that the incoming email belongs to by checking:
 *   1. Gmail threadId       → stored as email_thread_id on previous messages
 *   2. In-Reply-To value    → stored as email_message_id on previous messages
 *
 * Returns the conversation_id UUID string or null when no match.
 */
export async function findConversationByEmailThread(
  admin: PgDb,
  accountId: string,
  opts: { threadId?: string | null; inReplyToMessageId?: string | null },
): Promise<string | null> {
  const { threadId, inReplyToMessageId } = opts
  if (!threadId && !inReplyToMessageId) return null

  const { data } = await admin.rpc('find_email_thread_conversation', {
    p_account_id: accountId,
    p_email_thread_id: threadId ?? null,
    p_email_message_id: inReplyToMessageId ?? null,
  })

  if (Array.isArray(data)) return (data[0] as string | null | undefined) ?? null
  return (data as string | null) ?? null
}
