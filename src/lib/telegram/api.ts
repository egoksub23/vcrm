const TG_API = 'https://api.telegram.org'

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
