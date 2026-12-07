// Sends Web Push notifications to all account agents when a new inbound
// message arrives in the inbox. Reuses the same `sembang_push_subscriptions`
// table — agents subscribe once and receive both Sembang and inbox alerts.
//
// Called fire-and-forget inside the WhatsApp webhook's after() block.
// Errors are logged and never surface to the caller.

import * as webpush from 'web-push'
import { createAdminPgDb } from '@/lib/postgres/db'

const vapidPublicKey  = process.env.VAPID_PUBLIC_KEY  ?? process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY
const vapidSubject    = process.env.VAPID_SUBJECT ?? 'mailto:admin@vircle.net'

let vapidConfigured = false
if (vapidPublicKey && vapidPrivateKey) {
  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey)
  vapidConfigured = true
}

interface PushRow {
  id: string
  user_id: string
  endpoint: string
  p256dh: string
  auth_key: string
}

interface SendOptions {
  accountId: string
  conversationId: string
  contactName: string | null
  contactPhone: string | null
  messageText: string
}

export async function sendInboxPushNotifications(opts: SendOptions): Promise<void> {
  if (!vapidConfigured) return

  const { accountId, conversationId, contactName, contactPhone, messageText } = opts
  const db = createAdminPgDb()

  const { data: subs, error } = await db
    .from('sembang_push_subscriptions')
    .select('id, user_id, endpoint, p256dh, auth_key')
    .eq('account_id', accountId)
    .limit(500) as { data: PushRow[] | null; error: unknown }

  if (error || !subs?.length) return

  const senderLabel = contactName ?? contactPhone ?? 'New message'
  const bodyPreview = messageText.slice(0, 160)

  const payload = JSON.stringify({
    title: senderLabel,
    body: bodyPreview,
    url: `/m/inbox/${conversationId}`,
    conversationId,
  })

  const toDelete: string[] = []

  await Promise.allSettled(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth_key },
          },
          payload,
          { TTL: 86400 },
        )
      } catch (err: unknown) {
        const status = (err as { statusCode?: number }).statusCode
        if (status === 410 || status === 404) {
          toDelete.push(sub.id)
        } else {
          console.error('[inbox-push] send error', sub.user_id, status, err)
        }
      }
    }),
  )

  if (toDelete.length) {
    await db
      .from('sembang_push_subscriptions')
      .delete()
      .in('id', toDelete)
  }
}
