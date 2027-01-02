// Sends Web Push alerts to a Sembang channel's members after a message is posted.
//
// A person is alerted when they are a member, have not muted the channel, can
// still read it (the same row rules as the live feed), and have turned alerts on
// in at least one browser. Expired subscriptions (404/410) are removed.
//
// VAPID keys are set via VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY env vars.
// Generate with: npx web-push generate-vapid-keys
// VAPID_SUBJECT should be a mailto: or https: contact URL.
//
// Called fire-and-forget inside an after() block, so errors are logged and never
// surface to the sender.

import * as webpush from 'web-push'
import { createAdminPgDb } from '@/lib/postgres/db'
import { sembangReader } from '@/lib/realtime/sembang-visibility'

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
  channelId: string
  messageId: string
  messageBody: string
  /** Null for a post with no person behind it (webhook, agent, AI reply). */
  senderId: string | null
  /** Shown when there is no sender profile to read the name from. */
  senderName?: string
}

export async function sendSembangPushNotifications(opts: SendOptions): Promise<void> {
  if (!vapidConfigured) return   // push not set up — silent no-op

  const { accountId, channelId, messageBody, senderId } = opts
  const db = createAdminPgDb()

  const { data: members, error: membersError } = await db
    .from('sembang_channel_members')
    .select('user_id')
    .eq('channel_id', channelId)
    .eq('account_id', accountId)
    .eq('muted', false)
  if (membersError) {
    console.error('[sembang-push] members', membersError)
    return
  }
  const memberIds = ((members ?? []) as { user_id: string }[]).map((m) => m.user_id).filter((id) => id !== senderId)
  if (!memberIds.length) return

  const { data: subs, error } = await db
    .from('sembang_push_subscriptions')
    .select('id, user_id, endpoint, p256dh, auth_key')
    .eq('account_id', accountId)
    .in('user_id', memberIds) as { data: PushRow[] | null; error: unknown }
  if (error) {
    console.error('[sembang-push] subscriptions', error)
    return
  }
  if (!subs?.length) return

  // A membership row can outlive access (left the workspace, Sembang switched off).
  const allowed = new Set<string>()
  for (const userId of new Set(subs.map((s) => s.user_id))) {
    if (await sembangReader(userId).canReadChannel(channelId)) allowed.add(userId)
  }
  const targets = subs.filter((s) => allowed.has(s.user_id))
  if (!targets.length) return

  const { data: channel } = await db.from('sembang_channels').select('name, is_dm').eq('id', channelId).eq('account_id', accountId).maybeSingle()
  let senderName = opts.senderName
  if (senderId) {
    const { data: profile } = await db.from('profiles').select('full_name').eq('user_id', senderId).eq('account_id', accountId).maybeSingle()
    senderName = (profile?.full_name as string | undefined) || senderName
  }
  // A direct message is named after the person; a channel after itself.
  const title = channel?.is_dm || !channel?.name
    ? senderName || 'Sembang'
    : [`#${channel.name}`, senderName].filter(Boolean).join(' · ')

  const payload = JSON.stringify({
    title,
    body: messageBody.slice(0, 160) || '📎',
    url: `/sembang?c=${channelId}`,
    channelId,
    messageId: opts.messageId,
  })

  const toDelete: string[] = []

  await Promise.allSettled(
    targets.map(async (sub) => {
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
          // Subscription expired/removed — clean it up
          toDelete.push(sub.id)
        } else {
          console.error('[sembang-push] send error', sub.user_id, status, err)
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
