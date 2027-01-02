// ============================================================
// Live updates for a person whose role has channels.view-all switched off (migrations 266 and 267).
//
// The database publishes every change in a workspace on one channel, outside the row rules, so this repeats the Inbox rule on the way out:
// WhatsApp conversations and messages, and nothing about any other table. Screens that list something else still load; they just do not refresh live.
// Sembang is the exception: it is internal chat, not a customer channel, and the feed checks it per person (sembang-visibility.ts).
// ============================================================

export interface ChangePayload {
  table?: string
  /** Too long to publish: `new` and `old` hold ids only. */
  _truncated?: boolean
  new?: Record<string, unknown> | null
  old?: Record<string, unknown> | null
}

/** Is this conversation a WhatsApp one? Asked for a notification, which names a conversation but not its channel. */
export type IsWhatsappConversation = (conversationId: string) => Promise<boolean>

export async function whatsappOnlyMayReceive(raw: string, isWhatsapp: IsWhatsappConversation): Promise<boolean> {
  let change: ChangePayload
  try {
    change = JSON.parse(raw) as ChangePayload
  } catch {
    return false
  }
  const row = change.new ?? change.old
  if (!row) return false

  switch (change.table) {
    case 'conversations':
      return change._truncated === true || row.last_channel_type === 'whatsapp'
    case 'messages':
      return change._truncated === true || row.channel_type === 'whatsapp'
    case 'notifications':
      if (change._truncated) return false
      return typeof row.conversation_id === 'string' ? isWhatsapp(row.conversation_id).catch(() => false) : true
    default:
      return false
  }
}
