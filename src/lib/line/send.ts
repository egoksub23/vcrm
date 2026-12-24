import type { PgDb } from '@/lib/postgres/db'
import { decrypt } from '@/lib/whatsapp/encryption'
import { sendPushMessage, LineApiError } from './api'

export class LineSendError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message)
    this.name = 'LineSendError'
  }
}

export async function sendLineMessage(
  db: PgDb,
  accountId: string,
  lineUserId: string,
  text: string,
): Promise<void> {
  const { data: cfg, error } = await db
    .from('line_config')
    .select('channel_access_token_enc, enabled')
    .eq('account_id', accountId)
    .maybeSingle()

  if (error || !cfg) {
    throw new LineSendError('LINE is not connected for this account')
  }
  if (cfg.enabled === false) {
    throw new LineSendError('LINE is currently disabled')
  }

  const accessToken = decrypt(cfg.channel_access_token_enc as string)
  try {
    await sendPushMessage(accessToken, lineUserId, text)
  } catch (err) {
    const msg = err instanceof LineApiError ? err.message : String(err)
    throw new LineSendError(`LINE send failed: ${msg}`, err)
  }
}
