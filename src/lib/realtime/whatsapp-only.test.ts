import { describe, expect, it } from 'vitest'
import { whatsappOnlyMayReceive } from './whatsapp-only'

const may = (change: unknown) => whatsappOnlyMayReceive(typeof change === 'string' ? change : JSON.stringify(change), async (id) => id === 'wa')

describe('live updates for someone limited to WhatsApp', () => {
  it('passes WhatsApp conversations and messages, deletes included', async () => {
    expect(await may({ table: 'conversations', new: { last_channel_type: 'whatsapp' } })).toBe(true)
    expect(await may({ table: 'messages', new: { channel_type: 'whatsapp' } })).toBe(true)
    expect(await may({ table: 'messages', new: null, old: { channel_type: 'whatsapp' } })).toBe(true)
  })

  it('holds back every other channel', async () => {
    expect(await may({ table: 'conversations', new: { last_channel_type: 'email' } })).toBe(false)
    // moved from WhatsApp to email: the new row is the one that counts
    expect(await may({ table: 'conversations', new: { last_channel_type: 'email' }, old: { last_channel_type: 'whatsapp' } })).toBe(false)
    for (const channel_type of ['email', 'gmail', 'messenger', 'instagram', 'web_widget', 'vircle_chat', undefined])
      expect(await may({ table: 'messages', new: { channel_type } })).toBe(false)
  })

  it('holds back every other table', async () => {
    for (const table of ['comments', 'conversation_events', 'tickets', 'sembang_messages', 'incidents', 'sign_documents', undefined])
      expect(await may({ table, new: { id: '1' } })).toBe(false)
  })

  it('passes a notification only when it is not about a hidden conversation', async () => {
    expect(await may({ table: 'notifications', new: { title: 'x' } })).toBe(true)
    expect(await may({ table: 'notifications', new: { conversation_id: 'wa' } })).toBe(true)
    expect(await may({ table: 'notifications', new: { conversation_id: 'mail' } })).toBe(false)
  })

  it('passes a message too long to publish, which carries ids only, and nothing unreadable', async () => {
    expect(await may({ table: 'messages', _truncated: true, new: { id: '1' } })).toBe(true)
    expect(await may('not json')).toBe(false)
  })
})
