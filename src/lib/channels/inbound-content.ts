// ============================================================
// What a customer's LINE or Telegram message becomes in the Inbox.
//
// Each provider first describes a message without touching the network (an
// `InboundDraft`), then `loadContent` copies its file, if it has one, into
// Halo's own storage. A file that cannot be fetched never loses the message:
// the row keeps its kind and caption with no file, which the Inbox shows as
// "Photo unavailable", and `lostAttachment` lets Channel Health count it.
// ============================================================

import { extensionForMime } from '@/lib/media/filename'
import { appStorage } from '@/lib/storage/provider'
import { guessMimeType } from '@/lib/vircle-chat/media'
import {
  mirrorInboundMedia,
  normalizeMimeType,
  type MirrorInboundMediaArgs,
} from '@/lib/whatsapp/mirror-inbound-media'

export type FileKind = 'image' | 'video' | 'audio' | 'document'

export interface InboundAttachment {
  /** Unique per message within the workspace; digits, so download names drop it. */
  mediaId: string
  /** What `download` needs to find the file. Never a link holding a token. */
  source: string
  download: NonNullable<MirrorInboundMediaArgs['download']>
  mimeType?: string | null
  fileSize?: number | null
  fileName?: string | null
  /** Epoch seconds. */
  sentAt: number
}

export interface InboundDraft {
  /** One of the values the `messages.content_type` check allows. */
  contentType: 'text' | 'location' | FileKind
  contentText: string | null
  /** The customer's own words, for flows, automations and the AI: '' for a placeholder. */
  customerText: string
  /** A silent looping clip (a GIF). */
  animated?: boolean
  attachment?: InboundAttachment
}

export interface InboundContent {
  mediaUrl: string | null
  mediaType: string | null
  lostAttachment: boolean
}

/** A message the customer wrote, or whose details read as text. */
export const textDraft = (text: string, contentType: 'text' | 'location' = 'text'): InboundDraft => ({
  contentType,
  contentText: text,
  customerText: text,
})

/** Something Halo cannot show: the agent sees `label`, nothing reacts to it. */
export const placeholderDraft = (label: string): InboundDraft => ({
  contentType: 'text',
  contentText: label,
  customerText: '',
})

export const unsupportedDraft = (type: string): InboundDraft =>
  placeholderDraft(`[Unsupported message type: ${type}]`)

/** A file, with its caption (or a document's own name, as the WhatsApp webhook does). */
export function fileDraft(
  kind: FileKind,
  attachment: InboundAttachment,
  caption?: string | null,
): InboundDraft {
  const text = caption || (kind === 'document' ? attachment.fileName : null) || null
  return { contentType: kind, contentText: text, customerText: text ?? '', attachment }
}

/** Same wording as the WhatsApp webhook's: name - address - coordinates. */
export function locationDraft(place: {
  name?: string
  address?: string
  latitude: number
  longitude: number
}): InboundDraft {
  const text = [place.name, place.address, `${place.latitude},${place.longitude}`].filter(Boolean).join(' - ')
  return textDraft(text, 'location')
}

/** One line for the conversation list and the phone notification. */
export const previewText = (draft: InboundDraft): string => draft.contentText || `[${draft.contentType}]`

/** Common spellings the media code does not know. */
const MIME_ALIAS: Record<string, string> = {
  'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/mp3': 'audio/mpeg',
}
const DEFAULT_MIME: Record<FileKind, string> = {
  image: 'image/jpeg',
  video: 'video/mp4',
  audio: 'audio/mp4',
  document: 'application/octet-stream',
}
const GENERIC_MIME = 'application/octet-stream'

/**
 * The type to store a file as. Its extension, and so how the browser opens it,
 * follows from this: prefer a type Halo knows, then the file's name, then
 * whatever was declared.
 */
export function resolveMime(
  kind: FileKind,
  declared: (string | null | undefined)[],
  fileName?: string | null,
): string {
  const types = declared
    .map((m) => normalizeMimeType(m))
    .filter((m): m is string => m !== null && m !== GENERIC_MIME)
    .map((m) => MIME_ALIAS[m] ?? m)
  const known = types.find((m) => extensionForMime(m) !== 'bin')
  if (known) return known
  const fromName = guessMimeType(fileName)
  if (fromName !== GENERIC_MIME) return fromName
  return types[0] ?? DEFAULT_MIME[kind]
}

/**
 * Copy the draft's file into Halo's storage. `accessToken` is a function
 * because reading the saved token can fail, and that must cost the file only.
 */
export async function loadContent(
  draft: InboundDraft,
  ctx: { accountId: string; accessToken: () => string },
): Promise<InboundContent> {
  const { attachment: file, contentType } = draft
  if (!file || contentType === 'text' || contentType === 'location') {
    return { mediaUrl: null, mediaType: null, lostAttachment: false }
  }

  let mediaType: string | null = null
  let mediaUrl: string | null = null
  try {
    mediaUrl = await mirrorInboundMedia({
      storage: appStorage(),
      accountId: ctx.accountId,
      mediaId: file.mediaId,
      downloadUrl: file.source,
      accessToken: ctx.accessToken(),
      fileSize: file.fileSize,
      fileName: file.fileName,
      messageTimestamp: file.sentAt,
      download: async (args) => {
        const { buffer, contentType: served } = await file.download(args)
        mediaType = resolveMime(contentType, [file.mimeType, served], file.fileName)
        return { buffer, contentType: mediaType }
      },
    })
  } catch (err) {
    console.error('[inbound-content] could not fetch a file:', err instanceof Error ? err.message : err)
  }
  return { mediaUrl, mediaType: mediaUrl ? mediaType : null, lostAttachment: !mediaUrl }
}
