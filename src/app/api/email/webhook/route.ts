// ============================================================
// Microsoft Graph change-notification webhook for the Email channel.
// Structurally the odd one out among this repo's webhook routes:
//
//   - No GET handshake. Graph's equivalent validation step is a POST
//     carrying `?validationToken=` in the query string when a
//     subscription is first created; the correct response is to echo
//     that token back as `text/plain`, synchronously, within Graph's
//     10-second budget — handled inline below, before touching the DB.
//   - No HMAC signature. Graph notifications instead carry back
//     whatever `clientState` was set when the subscription was
//     created (this webhook's equivalent of WhatsApp/Messenger's
//     verify_token) — compared per-config, same decrypt-and-loop
//     pattern the Messenger webhook's GET handshake uses.
//   - The notification payload never contains the message itself (Graph
//     calls this a notification "without resource data" — the default,
//     and the only mode that doesn't require managing encryption
//     certificates). It's just `{subscriptionId, clientState, resource,
//     resourceData: {id}}` — a pointer. Processing always makes a
//     follow-up `GET /me/messages/{id}` call to fetch the actual
//     content, using the connected mailbox's (possibly refreshed)
//     access token.
//   - No is_echo filtering needed: the subscription (see
//     src/lib/ms365/mail-api.ts's createSubscription) is scoped to the
//     Inbox folder only, and an agent's own outbound replies never land
//     back in the Inbox — they go to Sent Items. Messenger/Instagram's
//     is_echo problem simply doesn't exist here.
// ============================================================
import { NextResponse, after } from 'next/server'
import { createAdminPgDb } from '@/lib/postgres/db'
import { trackInbound, type InboundOutcome } from '@/lib/channels/health'
import { appStorage } from '@/lib/storage/provider'

import { decrypt } from '@/lib/whatsapp/encryption'
import { mirrorInboundMedia } from '@/lib/whatsapp/mirror-inbound-media'
import { findOrCreateContactByExternalId } from '@/lib/meta/contact-identity'
import { findOrCreateConversation } from '@/lib/conversations/find-or-create'
import { reopenClosedConversation } from '@/lib/conversations/reopen'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import { getValidAccessToken } from '@/lib/ms365/token'
import { decideMs365Ingest } from '@/lib/ms365/ingest-guard'
import { inboxIsOff } from '@/lib/email/mailbox-types'
import { getMessage, listAttachments, downloadAttachmentBytes } from '@/lib/ms365/mail-api'
import { checkEmailSuppression } from '@/lib/email/suppression'
import { findConversationByEmailThread, getEmailHeader, stripAngleBrackets } from '@/lib/email/threading'
import { applyEmailRoutingRules } from '@/lib/email/routing-rules'

export const maxDuration = 60

interface GraphNotification {
  subscriptionId: string
  clientState?: string
  resourceData?: { id?: string }
}

export async function POST(request: Request) {
  const { searchParams } = new URL(request.url)
  const validationToken = searchParams.get('validationToken')
  if (validationToken !== null) {
    // Subscription create/renew validation — must be answered
    // synchronously, plain text, before any DB work.
    return new Response(validationToken, { status: 200, headers: { 'Content-Type': 'text/plain' } })
  }

  let body: { value?: GraphNotification[] }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  after(async () => {
    try {
      await processNotifications(body)
    } catch (error) {
      console.error('[email webhook] error processing notifications:', error)
    }
  })

  // Graph expects a fast 202 — the same after()-deferred pattern every
  // other webhook route in this app already uses.
  return NextResponse.json({ status: 'received' }, { status: 202 })
}

async function processNotifications(body: { value?: GraphNotification[] }) {
  if (!body.value) return

  for (const notification of body.value) {
    if (!notification.resourceData?.id || !notification.clientState) continue

    const { data: configRows, error: configError } = await createAdminPgDb()
      .from('email_config')
      .select('*')
      .eq('subscription_id', notification.subscriptionId)

    if (configError) {
      console.error('[email webhook] error fetching email_config:', configError)
      continue
    }

    let config: Record<string, unknown> | null = null
    for (const row of configRows ?? []) {
      try {
        if (decrypt(row.client_state as string) === notification.clientState) {
          config = row
          break
        }
      } catch {
        // Malformed / wrong-key row — skip and keep checking.
      }
    }
    if (!config) {
      console.warn(
        '[email webhook] no matching config for subscription/clientState:',
        notification.subscriptionId,
      )
      continue
    }

    // Manually paused (migration 097) — ack Graph so it doesn't retry,
    // but don't fetch or store the message. The subscription/token stay
    // intact for when the channel is re-enabled.
    // === false, not falsy — undefined (a row read before this column
    // existed) means "not yet backfilled", not "paused".
    if (config.enabled === false) continue
    // Not used for the customer care inbox (migration 179) — the same ack
    // and drop. The subscription is normally deleted when the inbox is
    // switched off, so this is for a notification already in flight (or a
    // subscription Graph could not be told to delete), which would
    // otherwise put mail into the Inbox that its owner switched off.
    if (inboxIsOff(config)) continue

    const matched = config
    const graphMessageId = notification.resourceData.id
    await trackInbound(matched.account_id as string, 'email', () => processMessage(matched, graphMessageId))
  }
}

async function processMessage(config: Record<string, unknown>, graphMessageId: string): Promise<InboundOutcome> {
  const admin = createAdminPgDb()
  const accountId = config.account_id as string
  const configOwnerUserId = config.connected_by_user_id as string
  const mailboxAddress = (config.mailbox_address as string).toLowerCase()

  let accessToken: string
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    accessToken = await getValidAccessToken(config as any)
  } catch (err) {
    console.error('[email webhook] token refresh failed:', err instanceof Error ? err.message : err)
    return { failed: 'token_refresh_failed', error: err }
  }

  let fetchError: unknown
  const message = await getMessage({ accessToken, messageId: graphMessageId }).catch((err) => {
    fetchError = err
    console.error('[email webhook] getMessage failed:', err instanceof Error ? err.message : err)
    return null
  })
  if (!message) return { failed: 'fetch_failed', error: fetchError }

  // Defense in depth alongside the Inbox-folder subscription scope. A message
  // created in the Inbox is not always somebody else's: mail Halo sends through
  // this mailbox (Doc Sign: signing links, codes, signed documents) arrives
  // there when it is addressed to the mailbox itself, and so does the bounce of
  // such a mail. None of it may become a conversation the whole team can read
  // (see lib/ms365/ingest-guard.ts: the X-Halo-Sign header, our own address).
  const decision = decideMs365Ingest(message, mailboxAddress)
  if (!decision.ingest) {
    if (decision.reason === 'doc_sign') console.info('[email webhook] skipped a message Halo sent itself:', message.id)
    return 'skipped'
  }
  // decideMs365Ingest has already refused a message without a sender
  const fromAddress = message.fromAddress!

  const suppressionRule = await checkEmailSuppression(admin, accountId, fromAddress)
  if (suppressionRule?.mode === 'hard') return 'skipped'

  // Extract RFC2822 threading headers for thread-based conversation lookup
  const rfc822MessageId = getEmailHeader(message.headers, 'Message-ID')
  const inReplyToRaw    = getEmailHeader(message.headers, 'In-Reply-To')
  const inReplyTo       = inReplyToRaw ? stripAngleBrackets(inReplyToRaw) : null
  const emailMessageId  = rfc822MessageId ? stripAngleBrackets(rfc822MessageId) : null

  const contactOutcome = await findOrCreateContactByExternalId(admin, {
    accountId,
    configOwnerUserId,
    column: 'email',
    externalId: fromAddress,
    resolveDisplayName: async () => message.fromName || fromAddress,
  })
  if (!contactOutcome) return { failed: 'contact_not_saved' }
  const contactRecord = contactOutcome.contact

  // Try threading lookup first; fall back to contact-based find-or-create
  let convResult: Awaited<ReturnType<typeof findOrCreateConversation>> = null
  const threadConvId = await findConversationByEmailThread(admin, accountId, { inReplyToMessageId: inReplyTo })
  if (threadConvId) {
    const { data: threadConv } = await admin
      .from('conversations')
      .select('*')
      .eq('id', threadConvId)
      .maybeSingle()
    if (threadConv) convResult = { conversation: threadConv, created: false }
  }
  if (!convResult) {
    convResult = await findOrCreateConversation(
      admin,
      accountId,
      configOwnerUserId,
      contactRecord.id as string,
    )
  }
  if (!convResult) return { failed: 'conversation_not_saved' }
  const conversation = convResult.conversation

  // Soft-suppress: close the conversation immediately so it doesn't surface
  // in the main inbox. The message is still stored for audit purposes.
  if (suppressionRule?.mode === 'soft') {
    await admin.from('conversations').update({ status: 'closed', closed_at: new Date().toISOString(), suppressed_by_rule_id: suppressionRule.id }).eq('id', conversation.id)
  }

  // Apply AI routing rules to new conversations only (not threaded replies).
  if (!suppressionRule && convResult.created) {
    applyEmailRoutingRules(admin, accountId, conversation.id as string, {
      subject: message.subject ?? null,
      body: message.bodyText ?? '',
      fromAddress,
    }).catch((err) => console.error('[email webhook] routing-rules error:', err))
  }

  let contentType = 'text'
  let mediaUrl: string | null = null
  const contentText = message.bodyText || (message.subject ? `[${message.subject}]` : '[Email]')

  if (message.hasAttachments) {
    const attachments = await listAttachments({ accessToken, messageId: message.id }).catch(() => [])
    const first = attachments[0]
    if (first) {
      const downloaded = await downloadAttachmentBytes({
        accessToken,
        messageId: message.id,
        attachmentId: first.id,
      })
      if (downloaded) {
        const mirrored = await mirrorInboundMedia({
          storage: appStorage(),
          accountId,
          mediaId: `${message.id}-${first.id}`,
          messageTimestamp: new Date(message.receivedDateTime).getTime(),
          mimeType: downloaded.contentType,
          fileName: downloaded.name,
          // No download URL for a Graph attachment — bytes already sit
          // in hand from the JSON payload (downloadAttachmentBytes
          // above), so the `download` override just returns them
          // instead of doing a second fetch.
          downloadUrl: '',
          accessToken: '',
          download: async () => ({ buffer: downloaded.bytes, contentType: downloaded.contentType }),
        })
        if (mirrored) {
          mediaUrl = mirrored
          contentType = downloaded.contentType.startsWith('image/') ? 'image' : 'document'
        }
      }
    }
  }

  const { count: priorCustomerMsgCount } = await admin
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .eq('conversation_id', conversation.id)
    .eq('sender_type', 'customer')
  const isFirstInboundMessage = (priorCustomerMsgCount ?? 0) === 0

  const { data: insertedRows, error: msgError } = await admin
    .from('messages')
    .upsert(
      {
        conversation_id: conversation.id,
        sender_type: 'customer',
        content_type: contentType,
        content_text: contentText,
        content_html: message.bodyHtml,
        media_url: mediaUrl,
        message_id: message.id,
        email_message_id: emailMessageId,
        channel_type: 'email',
        status: 'delivered',
        created_at: message.receivedDateTime,
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
    )
    .select('id')

  if (msgError) {
    console.error('[email webhook] error inserting message:', msgError)
    return { failed: 'message_not_saved', error: msgError }
  }
  if (!insertedRows || insertedRows.length === 0) {
    console.info('[email webhook] duplicate inbound message ignored (idempotent replay):', message.id)
    return 'skipped'
  }

  const { error: convError } = await admin.rpc('bump_conversation_on_inbound', {
    p_conversation_id: conversation.id,
    p_last_message_text: contentText,
    p_channel_type: 'email',
  })
  if (convError) {
    console.error('[email webhook] error updating conversation:', convError)
  }

  if (!suppressionRule) await reopenClosedConversation(admin, conversation)

  if (suppressionRule) return 'stored'

  const automationTriggers: (
    | 'new_contact_created'
    | 'first_inbound_message'
    | 'new_message_received'
    | 'keyword_match'
  )[] = ['new_message_received', 'keyword_match']
  if (contactOutcome.wasCreated) automationTriggers.unshift('new_contact_created')
  if (isFirstInboundMessage) automationTriggers.unshift('first_inbound_message')

  const flowResult = await dispatchInboundToFlows({
    accountId,
    userId: configOwnerUserId,
    contactId: contactRecord.id as string,
    conversationId: conversation.id,
    message: { kind: 'text', text: contentText, meta_message_id: message.id },
    isFirstInboundMessage,
  })
  const flowConsumed = flowResult.consumed

  if (!flowConsumed) {
    for (const triggerType of automationTriggers) {
      await runAutomationsForTrigger({
        accountId,
        triggerType,
        contactId: contactRecord.id as string,
        context: { message_text: contentText, conversation_id: conversation.id },
      }).catch((err) => console.error('[email webhook] automations dispatch failed:', err))
    }
  } else {
    for (const triggerType of automationTriggers.filter(
      (t) => t === 'new_contact_created' || t === 'first_inbound_message',
    )) {
      await runAutomationsForTrigger({
        accountId,
        triggerType,
        contactId: contactRecord.id as string,
        context: { message_text: contentText, conversation_id: conversation.id },
      }).catch((err) => console.error('[email webhook] automations dispatch failed:', err))
    }
  }

  if (!flowConsumed && contentText.trim()) {
    await dispatchInboundToAiReply({
      accountId,
      conversationId: conversation.id,
      contactId: contactRecord.id as string,
      configOwnerUserId,
      channelCategory: 'email',
      inboundMessageId: message.id,
    })
  }

  await dispatchWebhookEvent(admin, accountId, 'message.received', {
    conversation_id: conversation.id,
    contact_id: contactRecord.id,
    whatsapp_message_id: message.id,
    content_type: contentType,
    text: contentText,
  })
  return 'stored'
}
