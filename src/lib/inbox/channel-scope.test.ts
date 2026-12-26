import { describe, it, expect } from 'vitest'
import type { ChannelType } from '@/types'
import en from '../../../messages/en.json'
import ko from '../../../messages/ko.json'
import ms from '../../../messages/ms.json'
import zh from '../../../messages/zh.json'
import { TAB_CHANNELS, tabForChannel, unreadConversationCounts } from './channel-scope'

/** Every channel there is: a new one does not compile until it is added here. */
const ALL: Record<ChannelType, true> = {
  whatsapp: true, web_widget: true, messenger: true, instagram: true, email: true,
  gmail: true, vircle_chat: true, telegram: true, line: true,
}

describe('every channel', () => {
  it.each(Object.keys(ALL) as ChannelType[])('%s is listed in the Inbox and has a name in each language', (channel) => {
    expect(TAB_CHANNELS[tabForChannel(channel)]).toContain(channel)
    for (const { Inbox } of [en, ko, ms, zh]) {
      for (const names of [Inbox.conversationList.channel, Inbox.messageThread.channel, Inbox.composer.channel]) {
        expect(names[channel]).toBeTruthy()
      }
    }
  })
})

describe('tabForChannel', () => {
  it('puts Gmail and Microsoft 365 under Emails and every other channel under Chats', () => {
    expect(tabForChannel('gmail')).toBe('emails')
    expect(tabForChannel('email')).toBe('emails')
    for (const c of ['whatsapp', 'web_widget', 'messenger', 'instagram', 'vircle_chat'] as const) {
      expect(tabForChannel(c)).toBe('chats')
    }
  })
})

describe('unreadConversationCounts', () => {
  it('counts conversations with unread messages per tab, not messages', () => {
    expect(
      unreadConversationCounts([
        { last_channel_type: 'whatsapp', unread_count: 5 },
        { last_channel_type: 'messenger', unread_count: 1 },
        { last_channel_type: 'instagram', unread_count: 0 },
        { last_channel_type: 'gmail', unread_count: 3 },
        { last_channel_type: 'email', unread_count: 0 },
      ]),
    ).toEqual({ chats: 2, emails: 1 })
  })

  it('counts Vircle Chat conversations under Chats', () => {
    expect(
      unreadConversationCounts([
        { last_channel_type: 'vircle_chat', unread_count: 2 },
        { last_channel_type: 'vircle_chat', unread_count: 0 },
        { last_channel_type: 'gmail', unread_count: 1 },
      ]),
    ).toEqual({ chats: 1, emails: 1 })
  })

  it('is zero for an empty inbox', () => {
    expect(unreadConversationCounts([])).toEqual({ chats: 0, emails: 0 })
  })
})
