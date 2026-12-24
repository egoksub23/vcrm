import type { PgDb } from '@/lib/postgres/db'
import { decrypt } from '@/lib/whatsapp/encryption'
import { sendMessage, TelegramApiError } from './api'

export class TelegramSendError extends Error {
  constructor(message: string, public readonly cause?: unknown) {
    super(message)
    this.name = 'TelegramSendError'
  }
}

export async function sendTelegramMessage(
  db: PgDb,
  accountId: string,
  chatId: string,
  text: string,
): Promise<void> {
  const { data: cfg, error } = await db
    .from('telegram_config')
    .select('bot_token_enc, enabled')
    .eq('account_id', accountId)
    .maybeSingle()

  if (error || !cfg) {
    throw new TelegramSendError('Telegram is not connected for this account')
  }
  if (cfg.enabled === false) {
    throw new TelegramSendError('Telegram is currently disabled')
  }

  const botToken = decrypt(cfg.bot_token_enc as string)
  try {
    await sendMessage(botToken, chatId, text)
  } catch (err) {
    const msg = err instanceof TelegramApiError ? err.message : String(err)
    throw new TelegramSendError(`Telegram send failed: ${msg}`, err)
  }
}
