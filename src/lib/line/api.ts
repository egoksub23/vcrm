import { createHmac } from 'crypto'

const LINE_API = 'https://api.line.me/v2/bot'

export class LineApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = 'LineApiError'
  }
}

async function linePost(accessToken: string, path: string, body: unknown): Promise<void> {
  const res = await fetch(`${LINE_API}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new LineApiError(res.status, text || `LINE API error ${res.status}`)
  }
}

export async function sendReplyMessage(accessToken: string, replyToken: string, text: string): Promise<void> {
  await linePost(accessToken, '/message/reply', {
    replyToken,
    messages: [{ type: 'text', text }],
  })
}

export async function sendPushMessage(accessToken: string, userId: string, text: string): Promise<void> {
  await linePost(accessToken, '/message/push', {
    to: userId,
    messages: [{ type: 'text', text }],
  })
}

export function verifyLineSignature(rawBody: string, signature: string, channelSecret: string): boolean {
  const hash = createHmac('sha256', channelSecret).update(rawBody).digest('base64')
  return hash === signature
}
