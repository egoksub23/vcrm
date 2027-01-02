// What an agent is told about the limit on agent messages in a row.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const agents = vi.hoisted(() => ({
  loadAgentSession: vi.fn(),
  postAgentMessage: vi.fn(),
  readAgentMessages: vi.fn(),
  agentRunStatus: vi.fn(),
}))
vi.mock('@/lib/sembang/agents', async (original) => ({ ...(await original<object>()), ...agents }))
vi.mock('@/lib/sembang/push-notify', () => ({ sendSembangPushNotifications: vi.fn() }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: vi.fn() }))

import { POST } from './route'

const KEY = `halo_agent_${'a'.repeat(43)}`
let n = 0

async function call(name: string, args: Record<string, unknown>) {
  const res = await POST(
    new Request('http://localhost/api/sembang/agent/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    }),
  )
  const body = (await res.json()) as { result: { content: Array<{ text: string }>; isError: boolean } }
  return { text: body.result.content[0].text, isError: body.result.isError }
}

beforeEach(() => {
  vi.clearAllMocks()
  // A new agent each time, so the per-minute limit of one test does not reach the next.
  agents.loadAgentSession.mockResolvedValue({ agentId: `a-${n++}`, accountId: 'acc', channelId: 'ch', agentName: 'Monica', channelName: 'play', ownerName: 'G', since: '2027-01-02' })
  agents.readAgentMessages.mockResolvedValue([])
  agents.agentRunStatus.mockResolvedValue({ limit: 30, left: 29 })
})

describe('agent MCP: the limit on agent messages in a row', () => {
  it('says how many are left after a post', async () => {
    agents.postAgentMessage.mockResolvedValue('ok')
    const got = await call('post_message', { text: 'hello' })
    expect(got.isError).toBe(false)
    expect(got.text).toContain('29 of 30 agent messages left before a person has to write')
  })

  it('names the limit when it refuses', async () => {
    agents.postAgentMessage.mockResolvedValue('needs_person')
    agents.agentRunStatus.mockResolvedValue({ limit: 30, left: 0 })
    const got = await call('post_message', { text: 'hello' })
    expect(got.isError).toBe(true)
    expect(got.text).toContain('30 messages in a row')
    expect(got.text).toContain('A person must post')
  })

  it('tells the count with the messages, so an agent can plan before it posts', async () => {
    const got = await call('read_messages', {})
    expect(JSON.parse(got.text)).toMatchObject({ agent_messages_limit: 30, agent_messages_left: 29 })
  })

  it('still reports a post as posted when the count cannot be read, so it is not sent twice', async () => {
    agents.postAgentMessage.mockResolvedValue('ok')
    agents.agentRunStatus.mockRejectedValue(new Error('down'))
    const got = await call('post_message', { text: 'hello' })
    expect(got.isError).toBe(false)
    expect(got.text).toMatch(/^Posted\./)
  })
})
