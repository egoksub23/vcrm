// Telegram inbound webhook — receives updates from the Telegram Bot API.
//
// Telegram verifies delivery by sending a secret token in the
// X-Telegram-Bot-Api-Secret-Token header. We store a unique secret per
// account, so the right config row is found by matching the header value.
//
// All heavy processing happens inside `after()` so Telegram's 200 OK
// is returned immediately (Telegram retries if we don't ack quickly).
import { NextResponse, after } from 'next/server'

import { createAdminPgDb } from '@/lib/postgres/db'
import { trackInbound, type InboundOutcome } from '@/lib/channels/health'
import { loadContent, previewText, type InboundDraft } from '@/lib/channels/inbound-content'
import { decrypt } from '@/lib/whatsapp/encryption'
import { describeTelegramMessage, type TelegramMessage } from '@/lib/telegram/inbound'
import { findOrCreateConversation } from '@/lib/conversations/find-or-create'
import { reopenClosedConversation } from '@/lib/conversations/reopen'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import { sendInboxPushNotifications } from '@/lib/inbox/push-notify'

interface TelegramUpdate {
  update_id: number
  message?: TelegramMessage
}

export async function POST(request: Request) {
  const secretHeader = request.headers.get('x-telegram-bot-api-secret-token') ?? ''
  const rawBody = await request.text()

  after(async () => {
    try {
      await processUpdate(secretHeader, rawBody)
    } catch (err) {
      console.error('[telegram/webhook] processing error:', err)
    }
  })

  return NextResponse.json({ ok: true }, { status: 200 })
}

async function processUpdate(secretHeader: string, rawBody: string) {
  if (!secretHeader) return

  const admin = createAdminPgDb()

  // Find the account whose webhook secret matches this delivery
  const { data: configs, error: cfgError } = await admin
    .from('telegram_config')
    .select('id, account_id, bot_token_enc, webhook_secret_enc, enabled, connected_by_user_id')

  if (cfgError || !configs || configs.length === 0) return

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let matchedConfig: any = null
  for (const cfg of configs) {
    try {
      if (decrypt(cfg.webhook_secret_enc as string) === secretHeader) {
        matchedConfig = cfg
        break
      }
    } catch {
      // Malformed ciphertext — skip
    }
  }

  if (!matchedConfig) {
    console.warn('[telegram/webhook] no config matched the secret token')
    return
  }

  if (matchedConfig.enabled === false) return

  let update: TelegramUpdate
  try {
    update = JSON.parse(rawBody)
  } catch {
    console.error('[telegram/webhook] invalid JSON body')
    return
  }

  const message = update.message
  if (!message || !message.from) return
  const draft = describeTelegramMessage(message)
  if (!draft) return

  const accountId: string = matchedConfig.account_id
  const configOwnerUserId: string = matchedConfig.connected_by_user_id ?? accountId

  await trackInbound(accountId, 'telegram', () =>
    processMessage({
      admin,
      accountId,
      configOwnerUserId,
      botTokenEnc: matchedConfig.bot_token_enc,
      message,
      draft,
    }),
  )
}

async function processMessage({
  admin,
  accountId,
  configOwnerUserId,
  botTokenEnc,
  message,
  draft,
}: {
  admin: ReturnType<typeof createAdminPgDb>
  accountId: string
  configOwnerUserId: string
  botTokenEnc: string
  message: TelegramMessage
  draft: InboundDraft
}): Promise<InboundOutcome> {
  if (!message.from) return 'skipped'
  const chatId = String(message.chat.id)
  const fromId = String(message.from.id)
  const senderName = [message.from.first_name, message.from.last_name].filter(Boolean).join(' ') || message.from.username || fromId

  // Find or create contact by telegram_chat_id
  let contact = await findContactByTelegramChatId(admin, accountId, chatId)

  if (!contact) {
    const { data: newContact, error: createErr } = await admin
      .from('contacts')
      .insert({
        account_id: accountId,
        user_id: configOwnerUserId,
        name: senderName,
        phone: '',
        telegram_chat_id: chatId,
      })
      .select()
      .single()

    if (createErr) {
      if (createErr.code === '23505') {
        // Race condition: re-resolve
        contact = await findContactByTelegramChatId(admin, accountId, chatId)
        if (!contact) return { failed: 'contact_not_saved', error: createErr }
      } else {
        console.error('[telegram/webhook] failed to create contact:', createErr)
        return { failed: 'contact_not_saved', error: createErr }
      }
    } else {
      contact = newContact
    }
  } else if (contact.name !== senderName && senderName) {
    // Keep name in sync if it has changed
    await admin.from('contacts').update({ name: senderName }).eq('id', contact.id)
    contact = { ...contact, name: senderName }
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

  // Check whether this is the contact's first inbound message
  const { count: priorCount } = await admin
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .eq('conversation_id', conversation.id)
    .eq('sender_type', 'customer')
  const isFirstInbound = (priorCount ?? 0) === 0

  const tgMessageId = String(message.message_id)

  // A repeat delivery must not fetch the file again.
  if (draft.attachment) {
    const { data: seen } = await admin
      .from('messages')
      .select('id')
      .eq('conversation_id', conversation.id)
      .eq('message_id', tgMessageId)
      .maybeSingle()
    if (seen) return 'skipped'
  }
  const content = await loadContent(draft, { accountId, accessToken: () => decrypt(botTokenEnc) })

  // Idempotent insert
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
        message_id: tgMessageId,
        channel_type: 'telegram',
        status: 'delivered',
        created_at: new Date(message.date * 1000).toISOString(),
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
    )
    .select('id')

  if (msgError) {
    console.error('[telegram/webhook] message insert error:', msgError)
    return { failed: 'message_not_saved', error: msgError }
  }

  if (!insertedRows || insertedRows.length === 0) return 'skipped' // duplicate replay

  await admin.rpc('bump_conversation_on_inbound', {
    p_conversation_id: conversation.id,
    p_last_message_text: previewText(draft),
    p_channel_type: 'telegram',
  })

  await reopenClosedConversation(admin, conversation)

  const wasCreated = !!convCreated
  const flowResult = await dispatchInboundToFlows({
    accountId,
    userId: configOwnerUserId,
    contactId: contact.id,
    conversationId: conversation.id,
    message: { kind: 'text', text: draft.customerText, meta_message_id: tgMessageId },
    isFirstInboundMessage: isFirstInbound,
  })
  const flowConsumed = flowResult.consumed

  const triggers: Array<
    'new_contact_created' | 'first_inbound_message' | 'new_message_received' | 'keyword_match'
  > = []
  if (isFirstInbound) triggers.unshift('first_inbound_message')
  if (!wasCreated && isFirstInbound) triggers.unshift('new_contact_created')
  if (!flowConsumed) triggers.push('new_message_received', 'keyword_match')

  for (const triggerType of triggers) {
    await runAutomationsForTrigger({
      accountId,
      triggerType,
      contactId: contact.id,
      context: { message_text: draft.customerText, conversation_id: conversation.id },
    }).catch((err: unknown) => console.error('[telegram/webhook] automation dispatch failed:', err))
  }

  if (!flowConsumed && draft.customerText.trim()) {
    await dispatchInboundToAiReply({
      accountId,
      conversationId: conversation.id,
      contactId: contact.id,
      configOwnerUserId,
      channelCategory: 'chat',
      inboundMessageId: tgMessageId,
    })
  }

  await dispatchWebhookEvent(admin, accountId, 'message.received', {
    conversation_id: conversation.id,
    contact_id: contact.id,
    message_id: tgMessageId,
    content_type: draft.contentType,
    text: draft.contentText,
  })

  sendInboxPushNotifications({
    accountId,
    conversationId: conversation.id,
    contactName: contact.name ?? null,
    contactPhone: contact.phone ?? null,
    messageText: previewText(draft),
  }).catch((err: unknown) => console.error('[telegram/webhook] push notify failed:', err))

  return content.lostAttachment ? { failed: 'attachment_not_fetched' } : 'stored'
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function findContactByTelegramChatId(db: ReturnType<typeof createAdminPgDb>, accountId: string, chatId: string): Promise<any | null> {
  const { data, error } = await db
    .from('contacts')
    .select('*')
    .eq('account_id', accountId)
    .eq('telegram_chat_id', chatId)
    .maybeSingle()
  if (error) {
    console.error('[telegram/webhook] contact lookup failed:', error.message)
    return null
  }
  return data ?? null
}
