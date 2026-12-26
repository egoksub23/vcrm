// LINE message objects → what the Inbox stores.
// Shapes: https://developers.line.biz/en/reference/messaging-api/#message-event
import {
  fileDraft,
  locationDraft,
  placeholderDraft,
  textDraft,
  unsupportedDraft,
  type FileKind,
  type InboundDraft,
} from '@/lib/channels/inbound-content'
import { downloadGatewayFile } from '@/lib/vircle-chat/media'
import { downloadMessageContent } from './api'

export interface LineMessage {
  id: string
  type: string
  text?: string
  /** image, video, audio: 'external' files sit on someone else's server. */
  contentProvider?: { type: 'line' | 'external'; originalContentUrl?: string }
  /** file */
  fileName?: string
  fileSize?: number
  /** location */
  title?: string
  address?: string
  latitude?: number
  longitude?: number
  /** sticker */
  keywords?: string[]
}

const FILE_KIND: Record<string, FileKind> = { image: 'image', video: 'video', audio: 'audio', file: 'document' }

/** `sentAt` is the event's timestamp, in milliseconds. */
export function describeLineMessage(message: LineMessage, sentAt: number): InboundDraft {
  const kind = FILE_KIND[message.type]
  if (kind) {
    const external = message.contentProvider?.type === 'external' ? message.contentProvider.originalContentUrl : null
    return fileDraft(kind, {
      mediaId: message.id,
      // An external address comes from the message, so it goes through the
      // guarded download, which also never sends our token.
      source: external ?? message.id,
      download: external ? downloadGatewayFile : downloadMessageContent,
      fileName: message.fileName,
      fileSize: message.fileSize,
      sentAt: Math.floor(sentAt / 1000),
    })
  }

  switch (message.type) {
    case 'text':
      return textDraft(message.text ?? '')
    case 'location':
      return locationDraft({
        name: message.title,
        address: message.address,
        latitude: message.latitude ?? 0,
        longitude: message.longitude ?? 0,
      })
    case 'sticker': {
      // LINE does not let anyone fetch a sticker's picture, only what it says.
      const says = message.text || message.keywords?.slice(0, 3).join(', ')
      return placeholderDraft(says ? `[Sticker: ${says}]` : '[Sticker]')
    }
    default:
      return unsupportedDraft(message.type)
  }
}
