import { readCapped } from '@/lib/media/read-capped'
import { guessMimeType } from '@/lib/vircle-chat/media'

const TG_API = 'https://api.telegram.org'
const DOWNLOAD_TIMEOUT_MS = 60_000

export class TelegramApiError extends Error {
  constructor(
    public readonly code: number,
    message: string,
  ) {
    super(message)
    this.name = 'TelegramApiError'
  }
}

async function call<T>(botToken: string, method: string, body?: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${TG_API}/bot${botToken}/${method}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const json = (await res.json()) as { ok: boolean; result?: T; error_code?: number; description?: string }
  if (!json.ok) {
    throw new TelegramApiError(json.error_code ?? res.status, json.description ?? 'Telegram API error')
  }
  return json.result as T
}

export async function getBotInfo(botToken: string): Promise<{ id: number; username: string; first_name: string }> {
  return call(botToken, 'getMe')
}

export async function setWebhook(botToken: string, webhookUrl: string, secretToken: string): Promise<void> {
  await call(botToken, 'setWebhook', { url: webhookUrl, secret_token: secretToken, allowed_updates: ['message'] })
}

export async function deleteWebhook(botToken: string): Promise<void> {
  await call(botToken, 'deleteWebhook', { drop_pending_updates: false })
}

export async function sendMessage(botToken: string, chatId: string | number, text: string): Promise<{ message_id: number }> {
  return call(botToken, 'sendMessage', { chat_id: chatId, text })
}

/**
 * A file somebody sent the bot. A `download` function for
 * `mirrorInboundMedia`: `downloadUrl` is Telegram's file id.
 *
 * The real address contains the bot token, so it is built here, never leaves
 * this function, and is kept out of every error. Telegram serves bots files of
 * up to 20 MB.
 */
export async function downloadFile(args: {
  downloadUrl: string
  accessToken: string
}): Promise<{ buffer: Buffer; contentType: string }> {
  const file = await call<{ file_path?: string }>(args.accessToken, 'getFile', { file_id: args.downloadUrl })
  if (!file.file_path) throw new TelegramApiError(404, 'Telegram gave no path for the file')

  let res: Response
  try {
    res = await fetch(`${TG_API}/file/bot${args.accessToken}/${file.file_path}`, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })
  } catch {
    throw new TelegramApiError(0, 'Telegram file download failed: no answer')
  }
  if (!res.ok) throw new TelegramApiError(res.status, `Telegram file download failed: ${res.status}`)
  return {
    buffer: await readCapped(res, 'Telegram file'),
    // Telegram serves every file as a generic download; the path says more.
    contentType: guessMimeType(file.file_path),
  }
}
