import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  auth: { capabilities: new Set<string>(), capabilitiesLoading: false, accountRole: 'agent' as string | null },
  hideEmailTab: false,
}))
vi.mock('@/hooks/use-auth', () => ({ useAuth: () => h.auth }))
vi.mock('@/hooks/use-mail-inbox', () => ({ useMailInbox: () => ({ hideEmailTab: h.hideEmailTab }) }))

import { useInboxScope } from './use-inbox-scope'

function scope() {
  let out: ReturnType<typeof useInboxScope> | undefined
  const Probe = () => {
    // eslint-disable-next-line react-hooks/globals
    out = useInboxScope()
    return null
  }
  renderToStaticMarkup(createElement(Probe))
  return out!
}

beforeEach(() => {
  h.auth = { capabilities: new Set(['channels.view-all']), capabilitiesLoading: false, accountRole: 'agent' }
  h.hideEmailTab = false
})

describe('useInboxScope', () => {
  it('hides nothing from someone who sees every channel', () => {
    expect(scope()).toEqual({ whatsappOnly: false, hiddenTabs: [] })
  })
  it('hides Emails when no mailbox feeds the Inbox', () => {
    h.hideEmailTab = true
    expect(scope()).toEqual({ whatsappOnly: false, hiddenTabs: ['emails'] })
  })
  it('leaves only Chats without channels.view-all', () => {
    h.auth.capabilities = new Set()
    expect(scope()).toEqual({ whatsappOnly: true, hiddenTabs: ['emails', 'comments'] })
  })
  it('limits nobody while permissions load', () => {
    h.auth = { capabilities: new Set(), capabilitiesLoading: true, accountRole: 'agent' }
    expect(scope().whatsappOnly).toBe(false)
  })
})
