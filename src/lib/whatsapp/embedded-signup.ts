/**
 * WhatsApp Embedded Signup: the message Meta's popup posts back to the page.
 *
 * The popup answers twice: FB.login's callback carries a one-time `code` (the
 * server swaps it for a business token), and a window message says which
 * account and number the client chose. This file reads the second one.
 */

/** What the client did in Meta's popup. */
export type SignupOutcome =
  | {
      kind: 'finished'
      wabaId: string | null
      phoneNumberId: string | null
      /** The number also runs in the WhatsApp Business app: already registered, must not be registered again. */
      onBusinessApp: boolean
    }
  | { kind: 'cancelled' }
  | { kind: 'error'; message: string }

/** Exactly facebook.com or a subdomain of it; `evilfacebook.com` is neither. */
function isMetaOrigin(origin: string): boolean {
  try {
    const { protocol, hostname } = new URL(origin)
    return protocol === 'https:' && (hostname === 'facebook.com' || hostname.endsWith('.facebook.com'))
  } catch {
    return false
  }
}

const text = (v: unknown): string | null =>
  typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null

/** The outcome in a window message, or null when the message is not Meta's sign-up answer. */
export function readSignupMessage(origin: string, raw: unknown): SignupOutcome | null {
  if (!isMetaOrigin(origin) || typeof raw !== 'string') return null
  let message: { type?: unknown; event?: unknown; data?: Record<string, unknown> | null } | null
  try {
    message = JSON.parse(raw)
  } catch {
    return null
  }
  if (message?.type !== 'WA_EMBEDDED_SIGNUP') return null
  const data = message.data ?? {}

  if (message.event === 'ERROR') return { kind: 'error', message: text(data.error_message) ?? '' }
  if (message.event === 'CANCEL') {
    // Older flow versions report an error as a cancel that carries a message.
    const error = text(data.error_message)
    return error ? { kind: 'error', message: error } : { kind: 'cancelled' }
  }
  if (typeof message.event !== 'string' || !message.event.startsWith('FINISH')) return null

  // Version 5 of the flow names the account in a list instead of `waba_id`.
  const accounts = Array.isArray(data.messaging_account_ids) ? data.messaging_account_ids : []
  return {
    kind: 'finished',
    wabaId: text(data.waba_id) ?? text(accounts[0]),
    phoneNumberId: text(data.phone_number_id),
    onBusinessApp: message.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING',
  }
}
