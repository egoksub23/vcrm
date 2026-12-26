// Telegram messages → what the Inbox stores.
// Shapes: https://core.telegram.org/bots/api#message
import {
  fileDraft,
  locationDraft,
  placeholderDraft,
  textDraft,
  unsupportedDraft,
  type FileKind,
  type InboundDraft,
} from '@/lib/channels/inbound-content'
import { downloadFile } from './api'

interface TelegramFile {
  file_id: string
  file_size?: number
  file_name?: string
  mime_type?: string
}
interface TelegramPhoto extends TelegramFile {
  width: number
  height: number
}
interface TelegramLocation {
  latitude: number
  longitude: number
}

export interface TelegramMessage {
  message_id: number
  from?: { id: number; username?: string; first_name?: string; last_name?: string }
  chat: { id: number; type: string }
  date: number
  text?: string
  caption?: string
  photo?: TelegramPhoto[]
  video?: TelegramFile
  video_note?: TelegramFile
  animation?: TelegramFile
  audio?: TelegramFile
  voice?: TelegramFile
  document?: TelegramFile
  sticker?: TelegramFile & {
    is_animated?: boolean
    is_video?: boolean
    emoji?: string
    thumbnail?: TelegramPhoto
  }
  location?: TelegramLocation
  venue?: { location: TelegramLocation; title: string; address: string }
  contact?: { phone_number: string; first_name: string; last_name?: string }
}

/** Things a person sends that Halo has no way to show. */
const UNSUPPORTED = ['poll', 'dice', 'story', 'game', 'paid_media', 'checklist', 'widget', 'rich_message', 'invoice', 'gift', 'unique_gift', 'giveaway']

/**
 * A number unique to one message of one chat (message ids repeat between
 * chats). The first digit is the chat id's sign and the last ten are the
 * message id, so no two messages can share one, nor each other's file.
 */
export function telegramMediaId(chatId: number, messageId: number): string {
  return `${chatId < 0 ? 2 : 1}${Math.abs(chatId)}${String(messageId).padStart(10, '0')}`
}

/** Null for a service message (someone joined, a message was pinned), which is not from the customer. */
export function describeTelegramMessage(message: TelegramMessage): InboundDraft | null {
  if (message.text) return textDraft(message.text)

  const file = (kind: FileKind, f: TelegramFile, mimeType = f.mime_type): InboundDraft =>
    fileDraft(
      kind,
      {
        mediaId: telegramMediaId(message.chat.id, message.message_id),
        source: f.file_id,
        download: downloadFile,
        mimeType,
        fileSize: f.file_size,
        fileName: f.file_name,
        sentAt: message.date,
      },
      message.caption,
    )

  if (message.photo?.length) {
    // The same photo in several sizes: take the largest.
    const largest = message.photo.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a))
    return file('image', largest, 'image/jpeg')
  }
  // Before `document`: Telegram sets both for an animation.
  if (message.animation) {
    if (message.animation.mime_type?.startsWith('image/')) return file('image', message.animation)
    return { ...file('video', message.animation), animated: true }
  }
  if (message.video) return file('video', message.video)
  if (message.video_note) return file('video', message.video_note)
  if (message.audio) return file('audio', message.audio)
  if (message.voice) return file('audio', message.voice, message.voice.mime_type ?? 'audio/ogg')
  if (message.document) return file('document', message.document)
  if (message.sticker) {
    const { sticker } = message
    // Browsers cannot show an animated sticker's file, but its still picture is a plain image.
    const picture = sticker.is_animated || sticker.is_video ? sticker.thumbnail : sticker
    if (picture) return file('image', picture)
    return placeholderDraft(sticker.emoji ? `[Sticker: ${sticker.emoji}]` : '[Sticker]')
  }
  // Before `location`: Telegram sets both for a venue.
  if (message.venue) {
    return locationDraft({ name: message.venue.title, address: message.venue.address, ...message.venue.location })
  }
  if (message.location) return locationDraft(message.location)
  if (message.contact) {
    const { first_name, last_name, phone_number } = message.contact
    return placeholderDraft(`[Contact: ${[first_name, last_name].filter(Boolean).join(' ')}, ${phone_number}]`)
  }

  const type = UNSUPPORTED.find((key) => key in message)
  return type ? unsupportedDraft(type) : null
}
