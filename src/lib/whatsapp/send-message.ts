// ============================================================
// Outbound message send — the core that both the dashboard's
// `/api/whatsapp/send` route and the public `/api/v1/messages`
// endpoint call.
//
// Given a conversation and message params, this:
//   1. validates the params for the message type,
//   2. loads the conversation + contact + WhatsApp config,
//   3. sends to Meta (with phone-variant retry + contact auto-fix),
//   4. persists the message + updates the conversation,
//   5. pauses any active Flow run for the contact (agent stepped in).
//
// It is transport-agnostic: it takes a `PgDb` and an
// `accountId` and throws `SendMessageError` on failure. The callers
// own auth, rate-limiting, body parsing, and mapping the error to
// their respective response shapes (internal `{ error }` vs the v1
// envelope). Behaviour is identical to the original inline route —
// this is a straight extraction so the public endpoint can reuse it
// without duplicating ~250 lines of Meta plumbing.
// ============================================================

import type { PgDb } from '@/lib/postgres/db';
import { assertCanSendMessage, UsageLimitError } from '@/lib/platform/usage';

import {
  sendTextMessage,
  sendTemplateMessage,
  sendMediaMessage,
  sendInteractiveButtons,
  sendInteractiveList,
  sendInteractiveCtaUrl,
  type MediaKind,
} from '@/lib/whatsapp/meta-api';
import {
  validateInteractivePayload,
  interactivePayloadPreviewText,
  type InteractiveMessagePayload,
} from '@/lib/whatsapp/interactive';
import { decrypt, encrypt, isLegacyFormat } from '@/lib/whatsapp/encryption';
import { createAdminPgDb } from '@/lib/postgres/db';
import { pinnedFetch } from '@/lib/net/safe-fetch';
import { downloadPrivateMedia, signMediaUrl } from '@/lib/storage/sign-media';
import {
  phoneVariants,
  isRecipientNotAllowedError,
} from '@/lib/whatsapp/phone-utils';
import { resolveContactSendTarget } from '@/lib/whatsapp/wa-identity';
import type { ChannelType, MessageTemplate } from '@/types';
import {
  resolveTemplateRow,
  templateBodyParams,
  templateContentText,
} from '@/lib/whatsapp/template-body';
import { sendMessengerText, sendMessengerMedia, sendMessengerButtonCard, type MessengerMediaKind } from '@/lib/messenger/meta-api';
import { sendInstagramText, sendInstagramMedia, sendInstagramGenericCard, type InstagramMediaKind } from '@/lib/instagram/meta-api';
import { loadWhatsappWindowOpen } from '@/lib/messages/window';
import { cardEmail, cardWords, fallbackText, storedCard } from '@/lib/compliance/chat-link/card';
import type { CustomerLocale } from '@/lib/compliance/types';
import { MetaApiError } from '@/lib/meta/errors';
import { isPrivateMediaUrl } from '@/lib/storage/media-urls';
import { randomUUID } from 'node:crypto';
import { loadNumberByPhoneNumberId } from '@/lib/whatsapp/numbers';
import { findConfigForAccount, openConfig } from '@/lib/vircle-chat/config';
import { vircleChatEnabled } from '@/lib/vircle-chat/feature';
import { GatewayError, sendToGateway } from '@/lib/vircle-chat/gateway';
import { notifyVircleReads } from '@/lib/vircle-chat/read-receipts';
import { VircleSendError } from '@/lib/vircle-chat/errors';
import { guessMimeType } from '@/lib/vircle-chat/media';
import { inboxIsOff } from '@/lib/email/mailbox-types';
import { getValidAccessToken } from '@/lib/ms365/token';
import { sendNewMail, sendReplyText, sendReplyWithAttachment, sendReplyHtml } from '@/lib/ms365/mail-api';
import { GraphApiError } from '@/lib/ms365/errors';
import { getValidAccessToken as getValidGmailAccessToken } from '@/lib/gmail/token';
import {
  sendNewMail as sendNewGmail,
  sendReply as sendGmailReply,
  getThreadingInfo as getGmailThreadingInfo,
} from '@/lib/gmail/gmail-api';
import { GmailApiError } from '@/lib/gmail/errors';
import { failureFromError, type StoredFailure } from '@/lib/messages/failure-reason';
import { insertFailedMessageRow, insertMessageRowCompat } from '@/lib/messages/persist-failed';
import { notifyWidgetVisitorOfReply } from '@/lib/widget/notify-reply';
import { notifyAppUserOfReplyViaPush } from '@/lib/widget/notify-app-push';

/** What the Inbox says when a reply cannot go because the mailbox is not used for the customer care inbox (migration 179). */
export const EMAIL_INBOX_OFF_MESSAGE = {
  email: 'The email inbox is switched off. Turn it on in Settings > Channels > Email to reply.',
  gmail: 'The Gmail inbox is switched off. Turn it on in Settings > Channels > Gmail to reply.',
} as const;

export const MEDIA_KINDS = ['image', 'video', 'document', 'audio'] as const;
export const VALID_MESSAGE_TYPES = [
  'text',
  'template',
  'interactive',
  ...MEDIA_KINDS,
] as const;

/**
 * The link card (Compliance requests, migration 185): a tappable card with one button that opens a personal address. It is NOT one of the message types
 * the dashboard or the public API may send (VALID_MESSAGE_TYPES): only server code that passes `linkCard` can. The address is part of what goes to the
 * channel and of nothing that is stored: the message row keeps the card's words and the link's id (`send_payload.link_card`), never `url`.
 */
export const LINK_CARD_TYPE = 'link_card';

export interface LinkCardParams {
  /** The personal address (http or https). Sent to the channel; never stored. */
  url: string;
  /** The compliance_form_links row the card stands for. */
  linkId: string;
  /** The language of the card's words. */
  locale: CustomerLocale;
}

/**
 * Typed failure with a machine `code` and a suggested HTTP `status`.
 * Callers map it to their own response shape (`toErrorResponse` for
 * the dashboard route, the v1 envelope for the public endpoint).
 */
export class SendMessageError extends Error {
  readonly code: string;
  readonly status: number;
  /** The provider's reason (code / title / details) when the failure came
   *  back from the channel itself — not set for validation or config errors. */
  readonly failure: StoredFailure | null;
  /** Our `messages.id` of the `failed` row saved for this attempt, so the
   *  caller can point the agent at it. Null when nothing was persisted. */
  readonly failedMessageId: string | null;
  constructor(
    code: string,
    message: string,
    status: number,
    extra?: { failure?: StoredFailure | null; failedMessageId?: string | null }
  ) {
    super(message);
    this.name = 'SendMessageError';
    this.code = code;
    this.status = status;
    this.failure = extra?.failure ?? null;
    this.failedMessageId = extra?.failedMessageId ?? null;
  }
}

export interface SendMessageParams {
  conversationId: string;
  messageType: string;
  contentText?: string | null;
  /** Rich-text body from the WYSIWYG composer (Email(MS365)/Gmail only)
   *  — quoted history already appended client-side. When set, the
   *  email/gmail branches send this as the message's real HTML body
   *  (so the recipient's own mail client renders it formatted) and
   *  persist it as `content_html` on our own copy of the message.
   *  `contentText` stays required as the plain-text fallback both the
   *  wire format and every non-email channel need. */
  contentHtml?: string | null;
  mediaUrl?: string | null;
  filename?: string | null;
  templateName?: string | null;
  templateLanguage?: string | null;
  /** Legacy positional body params (only used if messageParams.body unset). */
  templateParams?: string[];
  /** Structured template params (header/body/buttons). */
  templateMessageParams?: unknown;
  /** Structured payload for `messageType === 'interactive'`. */
  interactivePayload?: InteractiveMessagePayload | null;
  /** For `messageType === 'link_card'` (server code only): the personal address and the link it stands for. */
  linkCard?: LinkCardParams | null;
  replyToMessageId?: string | null;
  /** Explicit channel pick for a conversation that spans more than one
   *  channel (migration 048's merge-by-contact) — the dashboard
   *  composer's channel selector sends this when the agent picks a
   *  channel other than the conversation's `last_channel_type` rollup.
   *  Falls back to `last_channel_type` when unset, which is every
   *  caller except the composer (automation engine, AI auto-reply,
   *  the public API). Not separately validated here — sending on a
   *  channel the contact has no identity for (e.g. Instagram without
   *  an igsid) already 400s via that channel's own branch below, the
   *  same failure mode as an invalid `last_channel_type`. */
  channelOverride?: ChannelType | null;
  /** Who's actually sending — the dashboard composer and the public API
   *  never pass this (default 'agent'); the automation engine's
   *  send_message step and the AI auto-reply bot pass 'bot' so the
   *  inbox renders it correctly and it's excluded from a human agent's
   *  own reply-time metrics. */
  senderType?: 'agent' | 'bot';
  /** Marks the persisted row `ai_generated = true` (badges it in the
   *  inbox). Only the AI auto-reply bot sets this. */
  aiGenerated?: boolean;
  /** Which teammate sent this — persisted onto the existing
   *  `messages.sender_id` column (migration 001; previously only ever
   *  populated for internal comments, see comment-write.ts). Only
   *  meaningful when `senderType` is 'agent'; leave unset for bot/
   *  automation sends so per-agent reports (Leaderboard, Users) don't
   *  attribute bot volume to a human. The dashboard composer passes the
   *  signed-in user; nothing else does. */
  senderUserId?: string | null;
  /** When the channel itself rejects the send, save the message as a
   *  `failed` row (with the reason) so it shows in the chat and can be
   *  resent. Default true. The resend route turns it off: it already owns
   *  the failed row and updates that one instead of adding a second. */
  persistFailedAttempt?: boolean;
}

export interface SendMessageResult {
  /** Our `messages.id` (the persisted row). */
  messageId: string;
  /** Meta's `wamid` for the delivered message. */
  whatsappMessageId: string;
}

/**
 * Send a message in an existing conversation and persist it.
 *
 * `db` may be an RLS-scoped user client (dashboard) or the service-
 * role client (public API) — every query is filtered by `accountId`
 * either way, so tenancy holds regardless of which client is passed.
 */
/**
 * Validate the message-shape params (type, required content, caption
 * cap) independently of any DB state, throwing `SendMessageError` on a
 * bad payload. Exported so a caller can reject a malformed request
 * *before* it finds-or-creates a contact/conversation — otherwise an
 * invalid payload leaves an orphan empty conversation behind. The send
 * core calls this too, so validation can't be skipped.
 */
export function validateSendMessageParams(params: {
  messageType: string;
  contentText?: string | null;
  mediaUrl?: string | null;
  templateName?: string | null;
  interactivePayload?: InteractiveMessagePayload | null;
  linkCard?: LinkCardParams | null;
}): void {
  const { messageType, contentText, mediaUrl, templateName, interactivePayload, linkCard } =
    params;

  if (!messageType) {
    throw new SendMessageError('bad_request', 'message_type is required', 400);
  }

  const isMediaKind = (MEDIA_KINDS as readonly string[]).includes(messageType);

  // A link card is for server code that hands over the card itself; a request from the dashboard or the public API never can.
  if (messageType === LINK_CARD_TYPE) {
    if (
      !linkCard ||
      !/^https?:\/\//i.test(linkCard.url ?? '') ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(linkCard.linkId ?? '')
    ) {
      throw new SendMessageError('bad_request', 'A link card needs its address and its link', 400);
    }
    return;
  }

  if (!(VALID_MESSAGE_TYPES as readonly string[]).includes(messageType)) {
    throw new SendMessageError(
      'bad_request',
      `Unsupported message_type "${messageType}"`,
      400
    );
  }

  if (messageType === 'text' && !contentText) {
    throw new SendMessageError(
      'bad_request',
      'content_text is required for text messages',
      400
    );
  }

  if (messageType === 'template' && !templateName) {
    throw new SendMessageError(
      'bad_request',
      'template_name is required for template messages',
      400
    );
  }

  // Interactive: validate the full structured payload against Meta's
  // limits up front so a bad payload 400s before we touch Meta.
  if (messageType === 'interactive') {
    const result = validateInteractivePayload(interactivePayload);
    if (!result.ok) {
      throw new SendMessageError('bad_request', result.error, 400);
    }
  }

  if (isMediaKind && !mediaUrl) {
    throw new SendMessageError(
      'bad_request',
      `media_url is required for ${messageType} messages`,
      400
    );
  }

  // Meta caps media captions at 1024 chars (audio carries none).
  if (
    isMediaKind &&
    messageType !== 'audio' &&
    typeof contentText === 'string' &&
    contentText.length > 1024
  ) {
    throw new SendMessageError(
      'bad_request',
      'Caption exceeds the 1024-character limit',
      400
    );
  }
}

/**
 * The address a third party (Meta, Messenger, Instagram) fetches a file from.
 * A file in the private chat-media bucket is signed for an hour, minted now;
 * any other URL is passed on as given. The stored `media_url` stays the
 * identifier, so a resend signs a fresh link.
 */
async function linkForPlatform(db: PgDb, accountId: string, mediaUrl: string): Promise<string> {
  const link = await signMediaUrl(db, mediaUrl, accountId);
  if (!link) {
    throw new SendMessageError('bad_request', 'That attachment is not available to this workspace.', 400);
  }
  return link;
}

/** The bytes of a file to attach to an email: read by path from the private bucket, or fetched from a public address. */
async function attachmentFile(
  db: PgDb,
  accountId: string,
  mediaUrl: string,
  label: string,
): Promise<{ bytes: Buffer; contentType: string }> {
  const own = await downloadPrivateMedia(db, mediaUrl, accountId);
  if (own) {
    return { bytes: Buffer.from(await own.arrayBuffer()), contentType: own.type || 'application/octet-stream' };
  }
  if (isPrivateMediaUrl(mediaUrl)) {
    throw new Error(`Failed to read media for ${label} attachment: not available to this workspace`);
  }
  const res = await pinnedFetch(mediaUrl);
  if (!res.ok) throw new Error(`Failed to fetch media for ${label} attachment: ${res.status}`);
  return {
    bytes: Buffer.from(await res.arrayBuffer()),
    contentType: res.headers.get('content-type') || 'application/octet-stream',
  };
}

/** Every channel `sendMessageToConversation` can deliver on. */
const KNOWN_CHANNELS: ReadonlySet<string> = new Set([
  'whatsapp',
  'web_widget',
  'messenger',
  'instagram',
  'email',
  'gmail',
  'vircle_chat',
  'telegram',
  'line',
]);

function deriveReplySubject(contentText: string | null | undefined): string {
  if (!contentText) return 'New message';
  // When an inbound email has no body, content_text is stored as [Subject text]
  const bracketMatch = contentText.match(/^\[([\s\S]+)\]$/);
  if (bracketMatch) return `Re: ${bracketMatch[1]}`;
  // Otherwise use the first line of the body, truncated
  const firstLine = contentText.split('\n')[0].trim();
  if (!firstLine) return 'New message';
  return `Re: ${firstLine.slice(0, 80)}${firstLine.length > 80 ? '...' : ''}`;
}

export async function sendMessageToConversation(
  db: PgDb,
  accountId: string,
  params: SendMessageParams
): Promise<SendMessageResult> {
  const {
    conversationId,
    messageType,
    contentText,
    contentHtml,
    mediaUrl,
    filename,
    templateName,
    templateLanguage,
    templateParams,
    templateMessageParams,
    interactivePayload,
    linkCard = null,
    replyToMessageId,
    channelOverride = null,
    senderType = 'agent',
    aiGenerated = false,
    senderUserId = null,
    persistFailedAttempt = true,
  } = params;

  if (!conversationId) {
    throw new SendMessageError(
      'bad_request',
      'conversation_id is required',
      400
    );
  }

  validateSendMessageParams({
    messageType,
    contentText,
    mediaUrl,
    templateName,
    interactivePayload,
    linkCard,
  });

  // The workspace's monthly outbound message limit (migration 152). Fails open when it cannot be read.
  try {
    await assertCanSendMessage(db, accountId);
  } catch (err) {
    if (err instanceof UsageLimitError) throw new SendMessageError(err.code, err.message, err.status);
    throw err;
  }

  const isMediaKind = (MEDIA_KINDS as readonly string[]).includes(messageType);
  const isLinkCard = messageType === LINK_CARD_TYPE && linkCard !== null;

  // Conversation + contact, account-scoped.
  const { data: conversation, error: convError } = await db
    .from('conversations')
    .select('*, contact:contacts(*)')
    .eq('id', conversationId)
    .eq('account_id', accountId)
    .single();

  if (convError || !conversation) {
    throw new SendMessageError('not_found', 'Conversation not found', 404);
  }

  const contact = conversation.contact;

  // A merged conversation (migration 048) may have messages on any
  // channel; an agent's reply defaults to whichever channel the
  // customer most recently used (the last_channel_type rollup), unless
  // the composer's channel selector explicitly picked a different one
  // this conversation has also used.
  const channel = (channelOverride ?? conversation.last_channel_type) as ChannelType;

  // Web-widget conversations never go anywhere near Meta — persisting
  // the `messages` row *is* the delivery (the widget's own Realtime
  // subscription picks it up). Text and media (image / video / audio /
  // document) are delivered that way; templates and interactive messages
  // are Meta concepts with no widget equivalent, so they stay blocked (this
  // function is also the automation engine's send path, hence the
  // server-side guard). The visitor's widget confirms delivery / reading
  // through POST /api/widget/receipt.
  const isWidgetConversation = channel === 'web_widget';
  // The web chat's visitor reads the conversation's message rows directly, so a card's address would have to be stored in them: it is never sent there.
  if (isWidgetConversation && isLinkCard) {
    throw new SendMessageError(
      'link_card_unsupported',
      'The web-chat channel cannot carry a link card. Copy the link and share it another way.',
      400
    );
  }
  if (isWidgetConversation && messageType !== 'text' && !isMediaKind) {
    throw new SendMessageError(
      'bad_request',
      'Only text and media messages are supported on the web-chat channel',
      400
    );
  }
  // A disabled widget (migration 097) blocks an agent's reply too — the
  // visitor-side session/message routes already refuse a disabled
  // widget's own visitors (src/lib/widget/visitor-auth.ts); this closes
  // the matching gap on the agent's outbound side.
  if (isWidgetConversation) {
    const { data: widgetCfg, error: widgetCfgError } = await db
      .from('web_widget_config')
      .select('enabled')
      .eq('account_id', accountId)
      .maybeSingle();
    if (widgetCfgError || !widgetCfg) {
      throw new SendMessageError(
        'web_widget_not_configured',
        'The web widget is not configured. Set it up in Settings → Channels first.',
        400
      );
    }
    if (!widgetCfg.enabled) {
      throw new SendMessageError(
        'channel_disabled',
        'The web widget is currently disabled. Enable it in Settings → Channels to send messages.',
        400
      );
    }
  }

  // Messenger/Instagram/Email/Gmail support text + media, but none of
  // them have anything resembling WhatsApp's pre-approved HSM template
  // system or its interactive buttons/lists (see the automation
  // engine's assertWhatsappChannel for the same scope decision on the
  // automation-step side).
  const isMessengerConversation = channel === 'messenger';
  const isInstagramConversation = channel === 'instagram';
  const isEmailConversation = channel === 'email';
  const isGmailConversation = channel === 'gmail';
  const isVircleConversation = channel === 'vircle_chat';
  const isTelegramConversation = channel === 'telegram';
  const isLineConversation = channel === 'line';
  // A channel this function has no branch for would be stored as "sent" and delivered
  // nowhere: refuse it instead.
  if (channel && !KNOWN_CHANNELS.has(channel)) {
    throw new SendMessageError('bad_request', `Cannot send on the "${channel}" channel`, 400);
  }
  if (
    (isMessengerConversation ||
      isInstagramConversation ||
      isEmailConversation ||
      isGmailConversation ||
      isVircleConversation ||
      isTelegramConversation ||
      isLineConversation) &&
    messageType !== 'text' &&
    !isMediaKind &&
    !isLinkCard
  ) {
    throw new SendMessageError(
      'bad_request',
      'Only text and media messages are supported on this channel',
      400
    );
  }

  // A contact is addressable by phone number OR by business-scoped user
  // ID. Meta withholds the phone number for a customer who has adopted
  // a WhatsApp username, so those contacts carry only a BSUID and are
  // reached through Meta's `recipient` field instead of `to` (issue
  // #519). Phone stays preferred when we have one: only it supports the
  // trunk-prefix variant retry below. WhatsApp-only — the other
  // channels resolve their own send target below.
  let sendTarget = '';
  let hasValidPhone = false;
  let sanitizedPhone = '';
  if (channel === 'whatsapp') {
    const resolvedTarget = resolveContactSendTarget(contact);
    if (!resolvedTarget) {
      throw new SendMessageError(
        'bad_request',
        contact?.phone
          ? 'Invalid phone number format'
          : 'Contact has no phone number or WhatsApp user ID',
        400
      );
    }
    sendTarget = resolvedTarget.target;
    hasValidPhone = resolvedTarget.isPhone;
    sanitizedPhone = hasValidPhone ? sendTarget : '';
  }

  // WhatsApp config, account-scoped. Not needed at all for a widget send.
  let config: { id: string; phone_number_id: string; access_token: string } | null = null;
  let accessToken = '';
  if (channel === 'whatsapp') {
    // The number the customer wrote to, not just any number of the workspace.
    const { data: configRow, error: configError } = await loadNumberByPhoneNumberId(
      db,
      accountId,
      conversation.whatsapp_phone_number_id
    );

    if (configError || !configRow) {
      throw new SendMessageError(
        'whatsapp_not_configured',
        'WhatsApp not configured. Please set up your WhatsApp integration first.',
        400
      );
    }
    // === false, not falsy — undefined (a row read before this column
    // existed) means "not yet backfilled", not "paused".
    if (configRow.enabled === false) {
      throw new SendMessageError(
        'channel_disabled',
        'WhatsApp is currently disabled. Enable it in Settings → Channels to send messages.',
        400
      );
    }
    config = configRow;
    accessToken = decrypt(configRow.access_token);

    // Self-heal legacy CBC ciphertexts. Fire-and-forget; idempotent.
    if (isLegacyFormat(configRow.access_token)) {
      void db
        .from('whatsapp_config')
        .update({ access_token: encrypt(accessToken) })
        .eq('id', configRow.id)
        .then(({ error }: { error: { message: string } | null }) => {
          if (error) {
            console.warn(
              '[send-message] access_token GCM upgrade failed:',
              error.message
            );
          }
        });
    }
  }

  // A card is an interactive message: on WhatsApp it only goes inside the 24-hour customer-service window (the same rule the composer shows).
  if (isLinkCard && channel === 'whatsapp' && !(await loadWhatsappWindowOpen(db, conversationId))) {
    throw new SendMessageError(
      'window_closed',
      'The 24-hour WhatsApp window has closed, so a message with a button cannot be sent now.',
      409
    );
  }
  const cardText = isLinkCard ? cardWords(linkCard!.locale) : null;

  // Resolve the reply target to its Meta message_id. The parent must
  // belong to this same conversation — otherwise a caller could quote
  // messages they can't see by guessing UUIDs.
  let contextMessageId: string | undefined;
  if (replyToMessageId) {
    const { data: parent, error: parentError } = await db
      .from('messages')
      .select('message_id, conversation_id')
      .eq('id', replyToMessageId)
      .eq('conversation_id', conversationId)
      .maybeSingle();

    if (parentError || !parent) {
      throw new SendMessageError(
        'bad_request',
        'reply_to_message_id not found in this conversation',
        400
      );
    }
    if (!parent.message_id) {
      console.warn(
        '[send-message] reply target has no Meta message_id; sending without context'
      );
    } else {
      contextMessageId = parent.message_id;
    }
  }

  // Template row — needed for the send-builder's header + button
  // components AND for the body we persist. The lookup tolerates the
  // en / en_US split so a caller that omits the language still resolves
  // a row (see resolveTemplateRow).
  let templateRow: MessageTemplate | null = null;
  let sendLanguage = templateLanguage || 'en_US';
  if (messageType === 'template' && templateName) {
    const resolved = await resolveTemplateRow(
      db,
      accountId,
      templateName,
      templateLanguage
    );
    if (resolved.malformed) {
      throw new SendMessageError(
        'template_malformed',
        'Template row is malformed locally — run "Sync from Meta" in Settings to repair it.',
        500
      );
    }
    templateRow = resolved.row;
    sendLanguage = resolved.language;
  }

  // What we store for this message — the same row whether the send goes
  // through (status 'sent') or the channel rejects it (status 'failed').
  //
  // Interactive messages persist the body as content_text (so the
  // conversation-list preview reads sensibly) plus the full structured
  // payload so the thread can re-render the buttons / rows.
  //
  // Templates persist the *substituted* body. The composer pre-renders
  // and posts it as contentText; every other caller (the public API,
  // most importantly) sends none, and storing null there left the
  // Inbox rendering an empty bubble — issue #483.
  const persistedText =
    isLinkCard
      ? cardText!.title
      : messageType === 'interactive'
      ? interactivePayload!.body
      : messageType === 'template'
        ? templateContentText(
            templateRow,
            templateBodyParams(templateParams, templateMessageParams),
            contentText
          )
        : (contentText ?? null);

  // What a resend needs that the columns above do not carry: the template
  // language and parameters, and a document's file name. Only stored when
  // there is something to store, so a plain text send never depends on the
  // column (migration 094) existing yet.
  const sendPayload: Record<string, unknown> = {};
  if (messageType === 'template') {
    if (templateLanguage) sendPayload.template_language = templateLanguage;
    if (templateParams && templateParams.length) sendPayload.template_params = templateParams;
    if (templateMessageParams) sendPayload.template_message_params = templateMessageParams;
  }
  if (filename) sendPayload.filename = filename;
  // The card keeps its words and the link's id, NEVER the address (a failed card cannot be resent from this row: the address is made again with a new link).
  if (isLinkCard) sendPayload.link_card = storedCard(linkCard!.linkId, linkCard!.locale);

  const baseRow: Record<string, unknown> = {
    conversation_id: conversationId,
    sender_type: senderType,
    sender_id: senderType === 'agent' ? senderUserId : null,
    content_type: messageType,
    content_text: persistedText,
    // Only ever set for Email(MS365)/Gmail sends from the WYSIWYG
    // composer; every other channel/caller leaves this null, and
    // MessageBubble only renders the rich view when it's present.
    content_html: contentHtml || null,
    media_url: mediaUrl || null,
    template_name: templateName || null,
    interactive_payload:
      messageType === 'interactive' ? interactivePayload : null,
    channel_type: channel,
    ai_generated: aiGenerated,
    reply_to_message_id: replyToMessageId || null,
    ...(Object.keys(sendPayload).length ? { send_payload: sendPayload } : {}),
  };

  // The gateway de-duplicates on the Halo message id, so for Vircle Chat the id is chosen
  // up front and used both as the Idempotency-Key and as the stored row's id: a send that
  // reached the gateway but failed to save is never sent twice by a retry.
  const vircleMessageId = isVircleConversation ? randomUUID() : null;
  if (vircleMessageId) baseRow.id = vircleMessageId;

  // Insert a `messages` row. If the database has not had migration 094 yet,
  // retry without `send_payload` rather than losing the message.
  const insertMessageRow = (row: Record<string, unknown>) => insertMessageRowCompat(db, row);

  // The channel rejected the send. Save what the agent tried to send as a
  // `failed` bubble carrying the reason, so it stays in the chat and can be
  // resent, then raise the error the caller already expected. Nothing here
  // touches the conversation's preview text/unread count/awaiting-response
  // flag beyond the `last_message_failed` marker `insertFailedMessageRow`
  // itself sets: a message that did not go out must not read as a reply.
  const failSend = async (
    cause: unknown,
    message: string
  ): Promise<never> => {
    const failure = failureFromError(cause);
    const failedMessageId = persistFailedAttempt
      ? await insertFailedMessageRow(db, baseRow as typeof baseRow & { conversation_id: string }, cause)
      : null;
    throw new SendMessageError('meta_error', message, 502, {
      failure,
      failedMessageId,
    });
  };

  // Send via Meta — retry across phone-number variants if Meta rejects
  // with "recipient not in allowed list"; persist a working variant
  // back to the contact so the next send goes straight through. Skipped
  // entirely for a widget conversation: there's no Meta call, and
  // `waMessageId` simply stays '' (the messages row has no Meta wamid).
  let waMessageId = '';
  let workingPhone = sendTarget;
  if (channel === 'whatsapp') {
    const cfg = config!;

    const attempt = async (phone: string): Promise<string> => {
      if (messageType === 'template') {
        const result = await sendTemplateMessage({
          phoneNumberId: cfg.phone_number_id,
          accessToken,
          to: phone,
          templateName: templateName!,
          language: sendLanguage,
          template: templateRow ?? undefined,
          messageParams: templateMessageParams ?? undefined,
          params: templateParams || [],
          contextMessageId,
        });
        return result.messageId;
      }
      if (isMediaKind) {
        const result = await sendMediaMessage({
          phoneNumberId: cfg.phone_number_id,
          accessToken,
          to: phone,
          kind: messageType as MediaKind,
          link: await linkForPlatform(db, accountId, mediaUrl!),
          caption: contentText || undefined,
          filename: filename || undefined,
          contextMessageId,
        });
        return result.messageId;
      }
      if (isLinkCard) {
        const result = await sendInteractiveCtaUrl({
          phoneNumberId: cfg.phone_number_id,
          accessToken,
          to: phone,
          headerText: cardText!.title,
          bodyText: cardText!.body,
          displayText: cardText!.button,
          url: linkCard!.url,
          contextMessageId,
        });
        return result.messageId;
      }
      if (messageType === 'interactive') {
        const p = interactivePayload!;
        if (p.kind === 'buttons') {
          const result = await sendInteractiveButtons({
            phoneNumberId: cfg.phone_number_id,
            accessToken,
            to: phone,
            bodyText: p.body,
            headerText: p.header || undefined,
            footerText: p.footer || undefined,
            buttons: p.buttons,
            contextMessageId,
          });
          return result.messageId;
        }
        const result = await sendInteractiveList({
          phoneNumberId: cfg.phone_number_id,
          accessToken,
          to: phone,
          bodyText: p.body,
          buttonLabel: p.button_label,
          headerText: p.header || undefined,
          footerText: p.footer || undefined,
          sections: p.sections,
          contextMessageId,
        });
        return result.messageId;
      }
      const result = await sendTextMessage({
        phoneNumberId: cfg.phone_number_id,
        accessToken,
        to: phone,
        text: contentText!,
        contextMessageId,
      });
      return result.messageId;
    };

    try {
      // Variants only make sense for a phone number — a BSUID is opaque
      // and has exactly one correct form, so it gets a single attempt.
      const variants = hasValidPhone ? phoneVariants(sanitizedPhone) : [sendTarget];
      let lastError: unknown = null;

      for (const variant of variants) {
        try {
          waMessageId = await attempt(variant);
          workingPhone = variant;
          lastError = null;
          break;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (!isRecipientNotAllowedError(message)) {
            throw err;
          }
          lastError = err;
          console.warn(
            `[send-message] variant "${variant}" rejected by Meta, trying next…`
          );
        }
      }

      if (lastError) throw lastError;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unknown Meta API error';
      console.error('[send-message] Meta send failed for all variants:', message);
      return failSend(err, `Meta API error: ${message}`);
    }

    if (hasValidPhone && workingPhone !== sanitizedPhone) {
      console.log(
        `[send-message] Auto-corrected contact phone: ${sanitizedPhone} → ${workingPhone}`
      );
      await db
        .from('contacts')
        .update({ phone: workingPhone })
        .eq('id', contact.id);
    }
  }

  // Messenger send — real Graph API call (unlike the widget's no-op
  // branch above), via the account's connected Page.
  if (isMessengerConversation) {
    if (!contact.messenger_psid) {
      throw new SendMessageError('bad_request', 'Contact has no Messenger identity', 400);
    }
    const { data: cfg, error: cfgError } = await db
      .from('messenger_config')
      .select('id, page_id, page_access_token, enabled')
      .eq('account_id', accountId)
      .single();
    if (cfgError || !cfg) {
      throw new SendMessageError(
        'messenger_not_configured',
        'Messenger is not connected. Connect it in Settings → Channels first.',
        400
      );
    }
    // === false, not falsy — undefined (a row read before this column
    // existed) means "not yet backfilled", not "paused".
    if (cfg.enabled === false) {
      throw new SendMessageError(
        'channel_disabled',
        'Messenger is currently disabled. Enable it in Settings → Channels to send messages.',
        400
      );
    }
    const pageAccessToken = decrypt(cfg.page_access_token);
    try {
      const result = isLinkCard
        ? await sendMessengerButtonCard({
            pageId: cfg.page_id,
            pageAccessToken,
            recipientPsid: contact.messenger_psid,
            text: `${cardText!.title}\n${cardText!.body}`,
            buttonTitle: cardText!.button,
            url: linkCard!.url,
          })
        : isMediaKind
        ? await sendMessengerMedia({
            pageId: cfg.page_id,
            pageAccessToken,
            recipientPsid: contact.messenger_psid,
            kind: (messageType === 'document' ? 'file' : messageType) as MessengerMediaKind,
            url: await linkForPlatform(db, accountId, mediaUrl!),
          })
        : await sendMessengerText({
            pageId: cfg.page_id,
            pageAccessToken,
            recipientPsid: contact.messenger_psid,
            text: contentText!,
          });
      waMessageId = result.messageId;
    } catch (err) {
      if (err instanceof MetaApiError && err.code === 190) {
        await db.from('messenger_config').update({ needs_reauth: true }).eq('id', cfg.id);
      }
      const message = err instanceof Error ? err.message : 'Unknown Messenger API error';
      console.error('[send-message] Messenger send failed:', message);
      return failSend(err, `Messenger API error: ${message}`);
    }
  }

  // Instagram DM send — same shape as Messenger, scoped to the linked
  // IG business account instead of the Page.
  if (isInstagramConversation) {
    if (!contact.instagram_igsid) {
      throw new SendMessageError('bad_request', 'Contact has no Instagram identity', 400);
    }
    const { data: cfg, error: cfgError } = await db
      .from('instagram_config')
      .select('id, ig_business_account_id, page_access_token, enabled')
      .eq('account_id', accountId)
      .single();
    if (cfgError || !cfg) {
      throw new SendMessageError(
        'instagram_not_configured',
        'Instagram is not connected. Connect it in Settings → Channels first.',
        400
      );
    }
    // === false, not falsy — undefined (a row read before this column
    // existed) means "not yet backfilled", not "paused".
    if (cfg.enabled === false) {
      throw new SendMessageError(
        'channel_disabled',
        'Instagram is currently disabled. Enable it in Settings → Channels to send messages.',
        400
      );
    }
    const pageAccessToken = decrypt(cfg.page_access_token);
    try {
      const result = isLinkCard
        ? await sendInstagramGenericCard({
            igBusinessAccountId: cfg.ig_business_account_id,
            pageAccessToken,
            recipientIgsid: contact.instagram_igsid,
            title: cardText!.title,
            subtitle: cardText!.body,
            buttonTitle: cardText!.button,
            url: linkCard!.url,
          })
        : isMediaKind
        ? await sendInstagramMedia({
            igBusinessAccountId: cfg.ig_business_account_id,
            pageAccessToken,
            recipientIgsid: contact.instagram_igsid,
            kind: (messageType === 'document' ? 'file' : messageType) as InstagramMediaKind,
            url: await linkForPlatform(db, accountId, mediaUrl!),
          })
        : await sendInstagramText({
            igBusinessAccountId: cfg.ig_business_account_id,
            pageAccessToken,
            recipientIgsid: contact.instagram_igsid,
            text: contentText!,
          });
      waMessageId = result.messageId;
    } catch (err) {
      if (err instanceof MetaApiError && err.code === 190) {
        await db.from('instagram_config').update({ needs_reauth: true }).eq('id', cfg.id);
      }
      const message = err instanceof Error ? err.message : 'Unknown Instagram API error';
      console.error('[send-message] Instagram send failed:', message);
      return failSend(err, `Instagram API error: ${message}`);
    }
  }

  // Email send — via the connected Microsoft 365 mailbox. Threads as a
  // real reply (POST /messages/{id}/reply) when there's a prior inbound
  // message from this contact to reply to; otherwise a fresh
  // POST /me/sendMail, same "first outbound has nothing to reply to"
  // case Messenger/Instagram don't have (every send there targets an
  // opaque PSID/IGSID, not an address a mail client would thread on).
  if (isEmailConversation) {
    if (!contact.email) {
      throw new SendMessageError('bad_request', 'Contact has no email address', 400);
    }
    const { data: cfg, error: cfgError } = await db
      .from('email_config')
      .select('*')
      .eq('account_id', accountId)
      .single();
    if (cfgError || !cfg) {
      throw new SendMessageError(
        'email_not_configured',
        'Email is not connected. Connect it in Settings → Channels first.',
        400
      );
    }
    // === false, not falsy — undefined (a row read before this column
    // existed) means "not yet backfilled", not "paused".
    if (cfg.enabled === false) {
      throw new SendMessageError(
        'channel_disabled',
        'Email is currently disabled. Enable it in Settings → Channels to send messages.',
        400
      );
    }
    // The mailbox is connected and not paused, but it is not used for the
    // customer care inbox (migration 179): the Inbox does not send email
    // from it — a reply, a new mail, an automation, the AI. (Halo's own
    // mail, such as Secure Sign, does not come through here.)
    if (inboxIsOff(cfg)) {
      throw new SendMessageError('email_inbox_off', EMAIL_INBOX_OFF_MESSAGE.email, 400);
    }
    try {
      const accessToken = await getValidAccessToken(cfg);

      const { data: lastInbound } = await db
        .from('messages')
        .select('message_id, content_text')
        .eq('conversation_id', conversationId)
        .eq('sender_type', 'customer')
        .eq('channel_type', 'email')
        .not('message_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      const replyToMessageId = lastInbound?.message_id as string | undefined;
      const inboundSubject = deriveReplySubject(lastInbound?.content_text as string | null | undefined);

      let attachment: { name: string; contentType: string; contentBytesBase64: string } | undefined;
      if (isMediaKind) {
        const file = await attachmentFile(db, accountId, mediaUrl!, 'email');
        attachment = {
          name: filename || mediaUrl!.split('/').pop() || 'attachment',
          contentType: file.contentType,
          contentBytesBase64: file.bytes.toString('base64'),
        };
      }

      // A link card is sent as an HTML email with a button; what is stored (content_html) stays empty, so the address is not kept.
      const mailCard = isLinkCard ? cardEmail(linkCard!.locale, linkCard!.url) : null;
      const text = mailCard ? mailCard.text : contentText || '';
      const html = mailCard ? mailCard.html : contentHtml;
      // Try a threaded reply to the customer's last inbound message.
      // If the original message is no longer accessible in the mailbox
      // (deleted or moved after it was ingested), Graph returns
      // ErrorAccessDenied/ErrorItemNotFound for that specific message.
      // In that case fall through to sendNewMail so the agent's reply
      // still reaches the customer, just not threaded.
      let replied = false;
      if (replyToMessageId) {
        try {
          if (html) {
            await sendReplyHtml({ accessToken, replyToMessageId, html, attachment });
          } else if (attachment) {
            await sendReplyWithAttachment({ accessToken, replyToMessageId, text, attachment });
          } else {
            await sendReplyText({ accessToken, replyToMessageId, text });
          }
          replied = true;
        } catch (replyErr) {
          if (replyErr instanceof GraphApiError && replyErr.isAuthError) throw replyErr;
          // Non-auth error (message deleted/inaccessible) — fall back to new mail.
          console.warn('[send-message] Reply to original message failed, sending as new mail:', replyErr instanceof Error ? replyErr.message : replyErr);
        }
      }
      if (!replied) {
        await sendNewMail({
          accessToken,
          toAddress: contact.email,
          subject: mailCard ? mailCard.subject : inboundSubject,
          text,
          html: html || undefined,
          attachment,
        });
      }
      // Graph's send/reply actions return no message id — there's no
      // async delivery-status webhook for this channel either, so
      // there's nothing to persist here. Same NULL convention as a
      // widget send (see the message_id comment below).
    } catch (err) {
      if (err instanceof GraphApiError && err.isAuthError) {
        await db.from('email_config').update({ needs_reauth: true }).eq('id', cfg.id);
      }
      const message = err instanceof Error ? err.message : 'Unknown Microsoft Graph error';
      console.error('[send-message] Email send failed:', message);
      return failSend(err, `Email send error: ${message}`);
    }
  }

  // Gmail send — same reply-vs-fresh-send split as the Microsoft 365
  // branch above, but Gmail's threading needs an extra lookup: the
  // RFC822 Message-ID header and Gmail's own threadId aren't the same
  // as the `message_id` we persist (Gmail's internal message id), so
  // getThreadingInfo fetches them fresh right before replying rather
  // than caching them on the messages row.
  if (isGmailConversation) {
    if (!contact.email) {
      throw new SendMessageError('bad_request', 'Contact has no email address', 400);
    }
    const { data: cfg, error: cfgError } = await db
      .from('gmail_config')
      .select('*')
      .eq('account_id', accountId)
      .single();
    if (cfgError || !cfg) {
      throw new SendMessageError(
        'gmail_not_configured',
        'Gmail is not connected. Connect it in Settings → Channels first.',
        400
      );
    }
    // === false, not falsy — undefined (a row read before this column
    // existed) means "not yet backfilled", not "paused".
    if (cfg.enabled === false) {
      throw new SendMessageError(
        'channel_disabled',
        'Gmail is currently disabled. Enable it in Settings → Channels to send messages.',
        400
      );
    }
    // Connected and not paused, but not used for the customer care inbox
    // (migration 179): see the Email branch above.
    if (inboxIsOff(cfg)) {
      throw new SendMessageError('email_inbox_off', EMAIL_INBOX_OFF_MESSAGE.gmail, 400);
    }
    try {
      const accessToken = await getValidGmailAccessToken(cfg);

      const { data: lastInbound } = await db
        .from('messages')
        .select('message_id, content_text')
        .eq('conversation_id', conversationId)
        .eq('sender_type', 'customer')
        .eq('channel_type', 'gmail')
        .not('message_id', 'is', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      const replyToMessageId = lastInbound?.message_id as string | undefined;
      const inboundSubject = deriveReplySubject(lastInbound?.content_text as string | null | undefined);

      let attachment: { name: string; contentType: string; contentBytesBase64: string } | undefined;
      if (isMediaKind) {
        const file = await attachmentFile(db, accountId, mediaUrl!, 'Gmail');
        attachment = {
          name: filename || mediaUrl!.split('/').pop() || 'attachment',
          contentType: file.contentType,
          contentBytesBase64: file.bytes.toString('base64'),
        };
      }

      const mailCard = isLinkCard ? cardEmail(linkCard!.locale, linkCard!.url) : null;
      const text = mailCard ? mailCard.text : contentText || '';
      const html = mailCard ? mailCard.html : contentHtml;
      if (replyToMessageId) {
        const threading = await getGmailThreadingInfo({ accessToken, messageId: replyToMessageId });
        const subject = threading.subject
          ? /^re:/i.test(threading.subject)
            ? threading.subject
            : `Re: ${threading.subject}`
          : 'Re: your message';
        await sendGmailReply({
          accessToken,
          threadId: threading.threadId,
          inReplyToMessageId: threading.rfc822MessageId,
          toAddress: contact.email,
          subject,
          text,
          html: html || undefined,
          attachment,
        });
      } else {
        await sendNewGmail({
          accessToken,
          toAddress: contact.email,
          subject: mailCard ? mailCard.subject : inboundSubject,
          text,
          html: html || undefined,
          attachment,
        });
      }
      // Gmail's send response has no async delivery-status webhook to
      // correlate against, same as every other non-WhatsApp channel —
      // nothing to persist here.
    } catch (err) {
      if (err instanceof GmailApiError && err.isAuthError) {
        await db.from('gmail_config').update({ needs_reauth: true }).eq('id', cfg.id);
      }
      const message = err instanceof Error ? err.message : 'Unknown Gmail API error';
      console.error('[send-message] Gmail send failed:', message);
      return failSend(err, `Gmail send error: ${message}`);
    }
  }

  // Vircle Chat: the gateway the workspace connected delivers to the app (a socket when the
  // app is open, a push when it is not; Halo never sends a push for Vircle Chat). Whatever
  // delivery path it answers, the message is stored as sent.
  if (isVircleConversation) {
    if (!contact.wallet_id) {
      throw new SendMessageError('bad_request', 'Contact has no Vircle identity', 400);
    }
    const admin = createAdminPgDb();
    // The connection holds encrypted secrets, so it is read with the service role.
    const cfgRow = await findConfigForAccount(admin, accountId);
    if (!cfgRow) {
      throw new SendMessageError(
        'vircle_chat_not_configured',
        'Vircle Chat is not connected. Connect it in Settings → Channels first.',
        400
      );
    }
    if (cfgRow.enabled === false || !(await vircleChatEnabled(admin, accountId))) {
      throw new SendMessageError(
        'channel_disabled',
        'Vircle Chat is currently disabled. Enable it in Settings → Channels to send messages.',
        400
      );
    }
    const secrets = openConfig(cfgRow);
    let senderName: string | null = null;
    if (senderType === 'agent' && senderUserId) {
      const { data: prof } = await admin.from('profiles').select('full_name').eq('user_id', senderUserId).maybeSingle();
      senderName = (prof as { full_name?: string | null } | null)?.full_name ?? null;
    }
    try {
      const accepted = await sendToGateway(
        { baseUrl: cfgRow.gateway_base_url, apiToken: secrets.apiToken },
        {
          idempotencyKey: vircleMessageId!,
          walletId: contact.wallet_id,
          contact: {
            name: (contact.name as string | null) || null,
            phone: (contact.phone as string | null) || null,
            email: (contact.email as string | null) || null,
          },
          conversationId: (conversation.vircle_conversation_id as string | null) ?? null,
          type: (isLinkCard ? 'text' : messageType) as 'text' | 'image' | 'video' | 'audio' | 'document',
          text: isLinkCard ? fallbackText(linkCard!.locale, linkCard!.url) : contentText || null,
          media: isMediaKind
            ? {
                url: await linkForPlatform(db, accountId, mediaUrl!),
                mimeType: guessMimeType(filename || mediaUrl),
                fileName: filename || null,
                sizeBytes: null,
              }
            : null,
          senderName,
          // The quoted message's gateway id (contract 1.2); null when the parent has none.
          replyToServerId: contextMessageId ?? null,
        }
      );
      waMessageId = accepted.serverId;
      if (accepted.conversationId && accepted.conversationId !== conversation.vircle_conversation_id) {
        await admin
          .from('conversations')
          .update({ vircle_conversation_id: accepted.conversationId })
          .eq('id', conversationId);
      }
    } catch (err) {
      if (err instanceof SendMessageError) throw err;
      const message = err instanceof Error ? err.message : 'Unknown gateway error';
      console.error('[send-message] vircle-chat gateway error:', message);
      if (err instanceof GatewayError) {
        await admin.from('vircle_chat_config').update({ last_error: err.message.slice(0, 300) }).eq('id', cfgRow.id);
        return failSend(new VircleSendError(err), `Vircle Chat error: ${err.message}`);
      }
      return failSend(err, `Vircle Chat error: ${message}`);
    }
  }

  // Telegram: deliver outbound text to the chat via Bot API.
  if (isTelegramConversation) {
    const chatId = (contact as { telegram_chat_id?: string | null }).telegram_chat_id ?? null;
    if (!chatId) {
      throw new SendMessageError('bad_request', 'Contact has no Telegram chat ID', 400);
    }
    const adminTg = createAdminPgDb();
    const { sendTelegramMessage } = await import('@/lib/telegram/send');
    await sendTelegramMessage(adminTg, accountId, chatId, contentText ?? '').catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      return failSend(err, `Telegram send error: ${msg}`);
    });
  }

  // LINE: deliver outbound text via push message.
  if (isLineConversation) {
    const lineUid = (contact as { line_uid?: string | null }).line_uid ?? null;
    if (!lineUid) {
      throw new SendMessageError('bad_request', 'Contact has no LINE user ID', 400);
    }
    const adminLine = createAdminPgDb();
    const { sendLineMessage } = await import('@/lib/line/send');
    await sendLineMessage(adminLine, accountId, lineUid, contentText ?? '').catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      return failSend(err, `LINE send error: ${msg}`);
    });
  }

  // Persist the sent message. Field names MUST match the messages
  // schema (see 001_initial_schema.sql). The shared columns are built
  // above (`baseRow`) so a failed attempt stores exactly the same row.
  const { data: messageRecord, error: msgError } = await insertMessageRow({
    ...baseRow,
    // A widget send never gets a Meta wamid, so `waMessageId` stays ''.
    // Persist NULL there instead of '' — the unique index on
    // (conversation_id, message_id) (migration 037) treats NULLs as
    // distinct but not repeated empty strings, so a literal '' would
    // make every widget conversation's SECOND agent reply fail with a
    // unique violation.
    message_id: waMessageId || null,
    status: 'sent',
  });

  if (msgError || !messageRecord) {
    console.error('[send-message] error inserting sent message:', msgError);
    throw new SendMessageError(
      'db_error',
      isWidgetConversation
        ? `Failed to save message to DB: ${msgError?.message ?? 'no row returned'}`
        : `Message sent to Meta but failed to save to DB: ${msgError?.message ?? 'no row returned'}`,
      500
    );
  }

  const lastMessageText =
    messageType === 'interactive'
      ? interactivePayloadPreviewText(interactivePayload!)
      : persistedText || `[${messageType}]`;

  await db
    .from('conversations')
    .update({
      last_message_text: lastMessageText,
      last_message_at: new Date().toISOString(),
      last_channel_type: channel,
      // A reply — human, bot, or automation — closes the current wait
      // cycle regardless of channel (migration 049).
      awaiting_response: false,
      // A successful send clears any "Not sent" flag a prior failed
      // attempt in this conversation left behind.
      last_message_failed: false,
      updated_at: new Date().toISOString(),
    })
    .eq('id', conversationId);

  // A conversation we started has no number yet. Keep the one this went out
  // from, so changing the primary number later does not move the thread.
  // Admin client: the sender may only hold messages.send.
  if (config && !conversation.whatsapp_phone_number_id) {
    // Best effort: the message is already out, so this must never report the
    // send as failed and have it sent twice.
    try {
      const { error: numberError } = await createAdminPgDb()
        .from('conversations')
        .update({ whatsapp_phone_number_id: config.phone_number_id })
        .eq('id', conversationId)
        .eq('account_id', accountId);
      if (numberError) throw new Error(numberError.message);
    } catch (err) {
      console.error('[send-message] saving the conversation number failed:', err);
    }
  }

  // Vircle Chat: an agent reply means the agent has read what the user wrote, so any "read" tick
  // an earlier notification failed to deliver goes now. Best-effort and never throws (contract 4.1).
  if (isVircleConversation && senderType === 'agent') {
    await notifyVircleReads(createAdminPgDb(), accountId, conversationId);
  }

  // Best-effort "you have a new reply" email for a widget visitor who
  // has probably left the page (see src/lib/widget/notify-reply.ts).
  // Never awaited: a slow or failing email must not add latency to, or
  // fail, the agent's own reply.
  if (isWidgetConversation) {
    notifyWidgetVisitorOfReply(createAdminPgDb(), {
      accountId,
      conversationId,
      contactId: contact.id,
      contactEmail: contact.email ?? null,
    }).catch((err) => console.error('[send-message] widget reply notification failed:', err));
    // No-op until a real push API is wired in (see
    // src/lib/widget/notify-app-push.ts) — provisioned now so a future
    // mobile-app chat user's wallet id is already flowing to the one spot
    // that call will go.
    notifyAppUserOfReplyViaPush(createAdminPgDb(), {
      accountId,
      conversationId,
      contactId: contact.id,
      walletId: contact.wallet_id ?? null,
    }).catch((err) => console.error('[send-message] app push notification failed:', err));
  }

  // Pause any active Flow run for this contact — the agent stepping in
  // is the strongest "yield, human is here" signal. Best-effort.
  try {
    const { error: pauseErr } = await createAdminPgDb()
      .from('flow_runs')
      .update({
        status: 'paused_by_agent',
        ended_at: new Date().toISOString(),
        end_reason: 'agent_replied',
      })
      .eq('account_id', accountId)
      .eq('contact_id', contact.id)
      .eq('status', 'active');
    if (pauseErr) {
      console.error('[flows] pause-on-agent-send failed:', pauseErr.message);
    }
  } catch (err) {
    console.error(
      '[flows] pause-on-agent-send threw:',
      err instanceof Error ? err.message : err
    );
  }

  return { messageId: messageRecord.id, whatsappMessageId: waMessageId };
}
