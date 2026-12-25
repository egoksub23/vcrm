import { type PgDb } from '@/lib/postgres/db'
// ============================================================
// Which of a workspace's WhatsApp numbers to use.
//
// A workspace can connect several numbers (migration 247), so a
// `whatsapp_config` read by account_id alone can return any of them. Every
// caller that needs ONE number goes through here:
//
//   - a message in a conversation  -> the number the customer wrote to
//     (conversations.whatsapp_phone_number_id, migration 248)
//   - a broadcast                  -> a number whose WhatsApp Business
//     Account owns the template
//   - anything else                -> the primary number
// ============================================================

import { decrypt } from '@/lib/whatsapp/encryption'

export interface WhatsAppNumberRow {
  id: string
  account_id: string
  user_id: string
  phone_number_id: string
  waba_id: string | null
  access_token: string
  verify_token: string | null
  app_secret_enc: string | null
  is_primary: boolean
  enabled?: boolean
  status: string
  registered_at: string | null
  subscribed_apps_at: string | null
  last_registration_error: string | null
  [column: string]: unknown
}

type NumberResult = {
  data: WhatsAppNumberRow | null
  error: { message: string } | null
}

/** The workspace's numbers, primary first, then oldest connected. */
function numbersQuery(db: PgDb, accountId: string) {
  return db
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', accountId)
    .order('is_primary', { ascending: false })
    .order('connected_at', { ascending: true })
    .order('id', { ascending: true })
}

export async function listNumbers(db: PgDb, accountId: string): Promise<WhatsAppNumberRow[]> {
  const { data, error } = await numbersQuery(db, accountId)
  if (error) throw new Error(`whatsapp_config read failed: ${error.message}`)
  return (data ?? []) as WhatsAppNumberRow[]
}

/** The primary number; the oldest one when none is marked primary. */
export async function loadPrimaryNumber(db: PgDb, accountId: string): Promise<NumberResult> {
  return (await numbersQuery(db, accountId).limit(1).maybeSingle()) as NumberResult
}

/** One number by its row id, or the primary when no id is given (settings screens). */
export async function loadNumberById(
  db: PgDb,
  accountId: string,
  id: string | null | undefined,
): Promise<NumberResult> {
  if (!id) return loadPrimaryNumber(db, accountId)
  return (await db
    .from('whatsapp_config')
    .select('*')
    .eq('id', id)
    .eq('account_id', accountId)
    .maybeSingle()) as NumberResult
}

/**
 * The number with this Meta phone_number_id. Falls back to the primary when
 * none is recorded, or when that number is no longer connected here. A PAUSED
 * number is still returned, so the caller refuses the send rather than
 * quietly answering from a different number.
 */
export async function loadNumberByPhoneNumberId(
  db: PgDb,
  accountId: string,
  phoneNumberId: string | null | undefined,
): Promise<NumberResult> {
  if (phoneNumberId) {
    const found = (await db
      .from('whatsapp_config')
      .select('*')
      .eq('account_id', accountId)
      .eq('phone_number_id', phoneNumberId)
      .maybeSingle()) as NumberResult
    if (found.data || found.error) return found
  }
  return loadPrimaryNumber(db, accountId)
}

/** The number to use for a message in this conversation. */
export async function loadNumberForConversation(
  db: PgDb,
  accountId: string,
  conversationId: string,
): Promise<NumberResult> {
  const { data, error } = await db
    .from('conversations')
    .select('whatsapp_phone_number_id')
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .maybeSingle()
  // Not knowing the number must not turn into guessing one.
  if (error) return { data: null, error }
  return loadNumberByPhoneNumberId(
    db,
    accountId,
    (data as { whatsapp_phone_number_id?: string | null } | null)?.whatsapp_phone_number_id,
  )
}

/**
 * A number that can use a template owned by `wabaId`. Templates belong to a
 * WhatsApp Business Account, so a number from another one is refused by Meta.
 * Keeps `current` when it already fits, or when nothing better is connected.
 */
export async function numberForWaba<T extends { waba_id?: string | null }>(
  db: PgDb,
  accountId: string,
  current: T,
  wabaId: string | null | undefined,
): Promise<T | WhatsAppNumberRow> {
  if (!wabaId || current.waba_id === wabaId) return current
  return (await listNumbers(db, accountId)).find((n) => n.waba_id === wabaId) ?? current
}

/**
 * Run a Meta media call with each number's token until one works. Meta only
 * serves a media id to the account that received it, and the media link does
 * not say which number that was. Returns null when no number is connected.
 */
export async function withAnyNumberToken<T>(
  db: PgDb,
  accountId: string,
  run: (accessToken: string) => Promise<T>,
): Promise<T | null> {
  let lastError: unknown = null
  const tried = new Set<string>()
  for (const number of await listNumbers(db, accountId)) {
    try {
      const token = decrypt(number.access_token)
      if (tried.has(token)) continue
      tried.add(token)
      return await run(token)
    } catch (err) {
      lastError = err
    }
  }
  if (lastError) throw lastError
  return null
}

/**
 * Remove one number. When it was the primary, the oldest remaining number
 * takes over. Returns false when the workspace has no such number.
 */
export async function removeNumber(db: PgDb, accountId: string, id: string): Promise<boolean> {
  const { data: row, error: readError } = await loadNumberById(db, accountId, id)
  if (readError) throw new Error(readError.message)
  if (!row) return false

  const { error } = await db
    .from('whatsapp_config')
    .delete()
    .eq('id', id)
    .eq('account_id', accountId)
  if (error) throw new Error(error.message)

  if (row.is_primary) {
    const { data: next } = await loadPrimaryNumber(db, accountId)
    if (next && !next.is_primary) {
      const { error: promoteError } = await db
        .from('whatsapp_config')
        .update({ is_primary: true })
        .eq('id', next.id)
        .eq('account_id', accountId)
      // Not fatal: without a primary, loadPrimaryNumber uses the oldest.
      if (promoteError) console.error('[whatsapp numbers] promote failed:', promoteError.message)
    }
  }
  return true
}
