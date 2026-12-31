import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import en from '../../../messages/en.json'

// Settings > Channels with channels.view-all (migration 266) on and off. The channel panels themselves are stubbed: this is about which are offered.

const h = vi.hoisted(() => ({ off: new Set<string>(), channel: null as string | null }))
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(h.channel ? { channel: h.channel } : {}),
  useRouter: () => ({ push: () => undefined, replace: () => undefined }),
  usePathname: () => '/settings',
}))
vi.mock('@/hooks/use-can', () => ({ useCapability: (k: string) => !h.off.has(k), useCan: () => true }))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ platform: { features: {} }, profileLoading: false, accountId: 'a1' }) }))
vi.mock('@/lib/platform/features', async (orig) => ({ ...(await orig<object>()), isFeatureEnabled: () => true }))
vi.mock('./channel-health-panel', () => ({ ChannelHealthPanel: () => null }))
vi.mock('./channels/registered-urls-card', () => ({ RegisteredUrlsCard: () => <i>URLS-CARD</i> }))
vi.mock('./channels/whatsapp-tabs', () => ({ WhatsAppChannel: () => <i>WHATSAPP-PANEL</i> }))
vi.mock('./channels/email-channel', () => ({ EmailChannel: () => <i>EMAIL-PANEL</i> }))

import { ChannelsTab } from './channels-tab'

const render = () =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={en as never}>
      <ChannelsTab />
    </NextIntlClientProvider>,
  )

beforeEach(() => {
  h.off = new Set()
  h.channel = null
})

describe('Settings > Channels', () => {
  it('offers every channel by default', () => {
    const out = render()
    for (const name of ['WhatsApp', 'Instagram', 'Messenger', 'Gmail', 'Telegram']) expect(out).toContain(name)
    expect(out).toContain('URLS-CARD')
  })

  it('offers WhatsApp alone without channels.view-all', () => {
    h.off.add('channels.view-all')
    const out = render()
    expect(out).toContain('WHATSAPP-PANEL')
    for (const name of ['Instagram', 'Messenger', 'Gmail', 'Telegram', 'TikTok', 'URLS-CARD']) expect(out).not.toContain(name)
  })

  it('a link straight to another channel shows WhatsApp instead', () => {
    h.off.add('channels.view-all')
    h.channel = 'email'
    const out = render()
    expect(out).toContain('WHATSAPP-PANEL')
    expect(out).not.toContain('EMAIL-PANEL')
  })
})
