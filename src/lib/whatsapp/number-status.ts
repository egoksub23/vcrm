/** What the settings screens say about a connected WhatsApp number. */

export interface NumberState {
  status: 'connected' | 'disconnected'
  enabled?: boolean
  registered_at?: string | null
  last_registration_error?: string | null
}

/** The answer of GET /api/whatsapp/config: does the saved token work, and is the account subscribed? */
export interface NumberHealth {
  connected: boolean
  reason?: string
  message?: string
  meta?: MetaErrorDetails | null
  phone_info?: { display_phone_number?: string; verified_name?: string }
  waba_subscription?: { checked: boolean; subscribed: boolean | null }
}

/** What to quote to Meta support after a failed call. */
export interface MetaErrorDetails {
  code: number | null
  subcode: number | null
  fbtrace_id: string | null
  step: string
  message?: string | null
}

interface NumberNames {
  phone_number_id: string
  display_name: string | null
  phone_number: string | null
}

/** Name and phone to show. Numbers saved before Halo stored these take them from Meta's answer. */
export function numberNames(n: NumberNames, health: NumberHealth | null = null): { name: string; phone: string | null } {
  const phone = n.phone_number || health?.phone_info?.display_phone_number || null
  const name = n.display_name || health?.phone_info?.verified_name || phone || n.phone_number_id
  return { name, phone: phone === name ? null : phone }
}

/**
 * `connected` is not a fault: the number works, but it was registered outside
 * Halo (as Meta's test numbers are), so Halo cannot vouch for incoming messages.
 */
export type NumberStatus = 'live' | 'connected' | 'attention' | 'paused'

const registrationFailed = (n: NumberState) => n.status !== 'connected' || Boolean(n.last_registration_error)

/** `health` turns a number whose access or subscription has since broken into `attention`. */
export function numberStatus(n: NumberState, health: NumberHealth | null = null): NumberStatus {
  if (n.enabled === false) return 'paused'
  const problem = numberProblem(n, health)
  // Failing to check is not a fault of the number.
  if (registrationFailed(n) || (problem && problem !== 'unchecked')) return 'attention'
  return n.registered_at ? 'live' : 'connected'
}

export type NumberProblem = 'access' | 'registration' | 'subscription' | 'unchecked'

/** The one thing to fix first, or null. `health` is null until it has been checked. */
export function numberProblem(n: NumberState, health: NumberHealth | null): NumberProblem | null {
  // Without a working token none of the other fixes can succeed.
  if (health && !health.connected) {
    return health.reason === 'token_corrupted' || health.reason === 'meta_api_error' ? 'access' : 'unchecked'
  }
  if (registrationFailed(n)) return 'registration'
  if (health?.waba_subscription?.checked && health.waba_subscription.subscribed === false) return 'subscription'
  return null
}
