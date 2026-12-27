// LINE inbound webhook — receives events from the LINE Messaging API.
//
// Signature verification: X-Line-Signature is base64(HMAC-SHA256(rawBody, channelSecret)).
// We try each account's channel secret to find the matching config.
//
// All heavy processing happens inside `after()` so LINE's 200 OK is returned immediately.
import { NextResponse, after } from 'next/server'

import { createAdminPgDb } from '@/lib/postgres/db'
import { trackInbound, type InboundOutcome } from '@/lib/channels/health'
import { loadContent, previewText, type InboundDraft } from '@/lib/channels/inbound-content'
import { decrypt } from '@/lib/whatsapp/encryption'
import { verifyLineSignature } from '@/lib/line/api'
import { describeLineMessage, type LineMessage } from '@/lib/line/inbound'
import { findOrCreateConversation } from '@/lib/conversations/find-or-create'
import { reopenClosedConversation } from '@/lib/conversations/reopen'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import { sendInboxPushNotifications } from '@/lib/inbox/push-notify'

interface LineEvent {
  type: string
  replyToken?: string
  source: { type: string; userId?: string }
  message?: LineMessage
  timestamp: number
}

export async function POST(request: Request) {
  const signature = request.headers.get('x-line-signature') ?? ''
  const rawBody = await request.text()

  after(async () => {
    try {
      await processLineWebhook(signature, rawBody)
    } catch (err) {
      console.error('[line/webhook] processing error:', err)
    }
  })

  return NextResponse.json({ ok: true }, { status: 200 })
}

async function processLineWebhook(signature: string, rawBody: string) {
  if (!signature) return

  const admin = createAdminPgDb()

  const { data: configs, error: cfgError } = await admin
    .from('line_config')
    .select('id, account_id, channel_secret_enc, channel_access_token_enc, enabled, connected_by_user_id')

  if (cfgError || !configs || configs.length === 0) return

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let matchedConfig: any = null
  for (const cfg of configs) {
    try {
      const secret = decrypt(cfg.channel_secret_enc as string)
      if (verifyLineSignature(rawBody, signature, secret)) {
        matchedConfig = cfg
        break
      }
    } catch {
      // Malformed ciphertext — skip
    }
  }

  if (!matchedConfig) {
    console.warn('[line/webhook] no config matched the signature')
    return
  }

  if (matchedConfig.enabled === false) return

  let body: { events?: LineEvent[] }
  try {
    body = JSON.parse(rawBody)
  } catch {
    console.error('[line/webhook] invalid JSON body')
    return
  }

  if (!body.events) return

  const accountId: string = matchedConfig.account_id
  const configOwnerUserId: string = matchedConfig.connected_by_user_id ?? accountId

  for (const event of body.events) {
    if (event.type !== 'message') continue
    if (!event.message) continue
    if (!event.source.userId) continue

    const lineUserId = event.source.userId
    const draft = describeLineMessage(event.message, event.timestamp)
    const lineMessageId = event.message.id

    await trackInbound(accountId, 'line', () =>
      processMessage({
        admin,
        accountId,
        configOwnerUserId,
        accessTokenEnc: matchedConfig.channel_access_token_enc,
        lineUserId,
        draft,
        lineMessageId,
      }),
    )
  }
}

async function processMessage({
  admin,
  accountId,
  configOwnerUserId,
  accessTokenEnc,
  lineUserId,
  draft,
  lineMessageId,
}: {
  admin: ReturnType<typeof createAdminPgDb>
  accountId: string
  configOwnerUserId: string
  accessTokenEnc: string
  lineUserId: string
  draft: InboundDraft
  lineMessageId: string
}): Promise<InboundOutcome> {
  // Taken before any file is fetched, so a photo keeps its place before the text that followed it.
  const receivedAt = new Date().toISOString()

  // Find or create contact by line_uid
  let contact = await findContactByLineUid(admin, accountId, lineUserId)

  if (!contact) {
    const { data: newContact, error: createErr } = await admin
      .from('contacts')
      .insert({
        account_id: accountId,
        user_id: configOwnerUserId,
        name: `LINE User ${lineUserId.slice(-6)}`,
        phone: '',
        line_uid: lineUserId,
      })
      .select()
      .single()

    if (createErr) {
      if (createErr.code === '23505') {
        contact = await findContactByLineUid(admin, accountId, lineUserId)
        if (!contact) return { failed: 'contact_not_saved', error: createErr }
      } else {
        console.error('[line/webhook] failed to create contact:', createErr)
        return { failed: 'contact_not_saved', error: createErr }
      }
    } else {
      contact = newContact
    }
  }

  const convResult = await findOrCreateConversation(admin, accountId, configOwnerUserId, contact.id)
  if (!convResult) return { failed: 'conversation_not_saved' }
  const { conversation, created: convCreated } = convResult

  if (convCreated) {
    await dispatchWebhookEvent(admin, accountId, 'conversation.created', {
      conversation_id: conversation.id,
      contact_id: contact.id,
    })
  }

  const { count: priorCount } = await admin
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .eq('conversation_id', conversation.id)
    .eq('sender_type', 'customer')
  const isFirstInbound = (priorCount ?? 0) === 0

  // A repeat delivery must not fetch the file again.
  if (draft.attachment) {
    const { data: seen } = await admin
      .from('messages')
      .select('id')
      .eq('conversation_id', conversation.id)
      .eq('message_id', lineMessageId)
      .maybeSingle()
    if (seen) return 'skipped'
  }
  const content = await loadContent(draft, { accountId, accessToken: () => decrypt(accessTokenEnc) })

  const { data: insertedRows, error: msgError } = await admin
    .from('messages')
    .upsert(
      {
        conversation_id: conversation.id,
        sender_type: 'customer',
        content_type: draft.contentType,
        content_text: draft.contentText,
        media_url: content.mediaUrl,
        media_type: content.mediaType,
        ...(content.mediaUrl && draft.animated ? { media_animated: true } : {}),
        message_id: lineMessageId,
        channel_type: 'line',
        status: 'delivered',
        created_at: receivedAt,
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
    )
    .select('id')

  if (msgError) {
    console.error('[line/webhook] message insert error:', msgError)
    return { failed: 'message_not_saved', error: msgError }
  }
  if (!insertedRows || insertedRows.length === 0) return 'skipped' // duplicate replay

  await admin.rpc('bump_conversation_on_inbound', {
    p_conversation_id: conversation.id,
    p_last_message_text: previewText(draft),
    p_channel_type: 'line',
  })

  await reopenClosedConversation(admin, conversation)

  const flowResult = await dispatchInboundToFlows({
    accountId,
    userId: configOwnerUserId,
    contactId: contact.id,
    conversationId: conversation.id,
    message: { kind: 'text', text: draft.customerText, meta_message_id: lineMessageId },
    isFirstInboundMessage: isFirstInbound,
  })
  const flowConsumed = flowResult.consumed

  const triggers: Array<
    'new_contact_created' | 'first_inbound_message' | 'new_message_received' | 'keyword_match'
  > = []
  if (isFirstInbound) triggers.unshift('first_inbound_message')
  if (!flowConsumed) triggers.push('new_message_received', 'keyword_match')

  for (const triggerType of triggers) {
    await runAutomationsForTrigger({
      accountId,
      triggerType,
      contactId: contact.id,
      context: { message_text: draft.customerText, conversation_id: conversation.id },
    }).catch((err: unknown) => console.error('[line/webhook] automation dispatch failed:', err))
  }

  if (!flowConsumed && draft.customerText.trim()) {
    await dispatchInboundToAiReply({
      accountId,
      conversationId: conversation.id,
      contactId: contact.id,
      configOwnerUserId,
      channelCategory: 'chat',
      inboundMessageId: lineMessageId,
    })
  }

  await dispatchWebhookEvent(admin, accountId, 'message.received', {
    conversation_id: conversation.id,
    contact_id: contact.id,
    message_id: lineMessageId,
    content_type: draft.contentType,
    text: draft.contentText,
  })

  sendInboxPushNotifications({
    accountId,
    conversationId: conversation.id,
    contactName: contact.name ?? null,
    contactPhone: contact.phone ?? null,
    messageText: previewText(draft),
  }).catch((err: unknown) => console.error('[line/webhook] push notify failed:', err))

  return content.lostAttachment ? { failed: 'attachment_not_fetched' } : 'stored'
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function findContactByLineUid(db: ReturnType<typeof createAdminPgDb>, accountId: string, lineUid: string): Promise<any | null> {
  const { data, error } = await db
    .from('contacts')
    .select('*')
    .eq('account_id', accountId)
    .eq('line_uid', lineUid)
    .maybeSingle()
  if (error) {
    console.error('[line/webhook] contact lookup failed:', error.message)
    return null
  }
  return data ?? null
}
