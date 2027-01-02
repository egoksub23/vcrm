// ============================================================
// Who may receive a Sembang change on the live feed (/api/realtime).
//
// The database publishes every change in a workspace on one channel, outside the row rules, so the feed has to apply
// them again on the way out. It does not restate them: it asks the database, as the person, whether they can read the
// channel or message the change belongs to. Anything it cannot tie to one of those is not sent.
// ============================================================
import { createPgDb } from '@/lib/postgres/db'

import type { ChangePayload } from './whatsapp-only'

export interface SembangReader {
  canReadChannel: (channelId: string) => Promise<boolean>
  /** What is said in the channel. Narrower: an admin sees a private channel exists without reading it. */
  canReadContent: (channelId: string) => Promise<boolean>
  canReadMessage: (messageId: string) => Promise<boolean>
}

/** Asks as the person, so the row rules answer. A failed query answers no. */
export function sembangReader(userId: string): SembangReader {
  const db = createPgDb(userId)
  const readable = async (table: 'sembang_channels' | 'sembang_messages', id: string) => {
    const { data } = await db.from(table).select('id').eq('id', id).maybeSingle()
    return Boolean(data)
  }
  return {
    canReadChannel: (channelId) => readable('sembang_channels', channelId),
    canReadContent: async (channelId) => {
      const { data } = await db.rpc('sembang_content_readable', { p_channel_id: channelId })
      return data === true
    },
    canReadMessage: (messageId) => readable('sembang_messages', messageId),
  }
}

export function isSembangChange(change: ChangePayload): boolean {
  return change.table?.startsWith('sembang_') === true
}

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)

export async function sembangChangeMayReach(change: ChangePayload, userId: string, reader: SembangReader): Promise<boolean> {
  const row = change.new ?? change.old
  if (!row) return false
  const channelId = text(row.channel_id)
  const messageId = text(row.message_id)

  switch (change.table) {
    case 'sembang_channels': {
      const id = text(row.id)
      return id ? reader.canReadChannel(id) : false
    }
    case 'sembang_channel_members':
      // Their own membership always: being removed from a private channel is exactly when they can no longer read it.
      if (row.user_id === userId) return true
      return channelId ? reader.canReadChannel(channelId) : false
    case 'sembang_messages': {
      if (channelId) return reader.canReadContent(channelId)
      // Too long to publish: only the message's id is here.
      const id = text(row.id)
      return id ? reader.canReadMessage(id) : false
    }
    case 'sembang_pins':
    case 'sembang_tasks':
      return channelId ? reader.canReadContent(channelId) : false
    case 'sembang_reactions':
    case 'sembang_link_previews':
      return messageId ? reader.canReadMessage(messageId) : false
    default:
      // Push subscriptions hold other people's browser keys, and no screen listens for them.
      return false
  }
}
