import { createHmac } from 'crypto'

import { readCapped } from '@/lib/media/read-capped'

const LINE_API = 'https://api.line.me/v2/bot'
/** Files are served from a different host than the rest of the API. */
const LINE_DATA_API = 'https://api-data.line.me/v2/bot'

const DOWNLOAD_TIMEOUT_MS = 60_000
/** LINE answers 202 while it prepares a large video or audio: about 30 s of patience. */
const PREPARING_WAITS_MS = [1_000, 2_000, 4_000, 8_000, 15_000]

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

/**
 * The file of a message a user sent. A `download` function for
 * `mirrorInboundMedia`: `downloadUrl` is the message id.
 */
export async function downloadMessageContent(args: {
  downloadUrl: string
  accessToken: string
}): Promise<{ buffer: Buffer; contentType: string }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${LINE_DATA_API}/message/${encodeURIComponent(args.downloadUrl)}/content`, {
      headers: { Authorization: `Bearer ${args.accessToken}` },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })
    if (res.status === 200) {
      return {
        buffer: await readCapped(res, 'LINE file'),
        contentType: res.headers.get('content-type') || 'application/octet-stream',
      }
    }
    await res.body?.cancel().catch(() => undefined)
    if (res.status !== 202) throw new LineApiError(res.status, `LINE file download failed: ${res.status}`)
    if (attempt >= PREPARING_WAITS_MS.length) throw new LineApiError(202, 'LINE was still preparing the file')
    await new Promise((resolve) => setTimeout(resolve, PREPARING_WAITS_MS[attempt]))
  }
}

export function verifyLineSignature(rawBody: string, signature: string, channelSecret: string): boolean {
  const hash = createHmac('sha256', channelSecret).update(rawBody).digest('base64')
  return hash === signature
}
