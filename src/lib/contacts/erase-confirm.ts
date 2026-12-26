// The part of erasing a contact that the browser and the server share.

export interface ErasurePreview {
  contacts: number
  conversations: number
  messages: number
  tickets: number
  shares: number
  /** Kept, without the person. */
  deals: number
  /** Kept as they are: legal records with their own retention. */
  sign_records: number
  compliance_requests: number
  /** Kept: written by the team from one of the conversations, so worth a look. */
  articles: number
  /** Copies outside Halo's own database. */
  jira_issues: number
  vircle_chat: number
}

/** Letters and numbers only, so punctuation, spacing and case never decide a match. */
const plain = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '')

/**
 * What somebody types to confirm: the phone number, else the name, else the word ERASE.
 * Stray punctuation around a name ("Danish -", from an import) is left out, and a name
 * with no letters or numbers cannot be asked for.
 */
export function erasureConfirmText(contact: { phone?: string | null; name?: string | null }): string {
  const phone = contact.phone?.trim()
  if (phone && plain(phone)) return phone
  const name = (contact.name ?? '').replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '')
  return name || 'ERASE'
}

/** True when `typed` is that text, however it is punctuated, spaced or capitalised. */
export function erasureConfirmed(typed: unknown, contact: { phone?: string | null; name?: string | null }): boolean {
  return typeof typed === 'string' && plain(typed) === plain(erasureConfirmText(contact))
}
