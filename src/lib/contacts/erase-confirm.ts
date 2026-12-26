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

/** What somebody types to confirm: the phone number, else the name, else the word ERASE. */
export function erasureConfirmText(contact: { phone?: string | null; name?: string | null }): string {
  return contact.phone?.trim() || contact.name?.trim() || 'ERASE'
}

/** True when `typed` matches; spaces, dashes and the plus sign of a phone number do not matter. */
export function erasureConfirmed(typed: unknown, contact: { phone?: string | null; name?: string | null }): boolean {
  if (typeof typed !== 'string') return false
  const expected = erasureConfirmText(contact)
  if (contact.phone?.trim()) {
    const digits = (s: string) => s.replace(/[\s()+.-]/g, '')
    return digits(typed) !== '' && digits(typed) === digits(expected)
  }
  return typed.trim().toLowerCase() === expected.toLowerCase()
}
