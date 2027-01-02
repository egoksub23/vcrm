// POST /api/sembang/channels/[id]/agents/[agentId]/key — make (or replace) the agent's key.
//
// Only the agent's owner: not a moderator, not an admin. The key is returned
// this once and only its hash is kept; an earlier key stops working at once.
import { NextResponse } from 'next/server'

import { toErrorResponse } from '@/lib/auth/account'
import { getPool } from '@/lib/postgres/client'
import { agentChannelAccess } from '@/lib/sembang/agent-access'
import { AGENT_KEY_DAYS, generateAgentKey } from '@/lib/sembang/agents'

export async function POST(_request: Request, { params }: { params: Promise<{ id: string; agentId: string }> }) {
  try {
    const { id, agentId } = await params
    const access = await agentChannelAccess(id)
    if (!access || !/^[0-9a-f-]{36}$/i.test(agentId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    if (!access.isPrivate) {
      return NextResponse.json({ error: 'Agents can join private channels only', code: 'not_private' }, { status: 400 })
    }
    const key = generateAgentKey()
    const sql = getPool()
    const rows = (await sql`
      UPDATE public.sembang_agents
         SET key_hash = ${key.hash}, key_prefix = ${key.prefix},
             key_expires_at = now() + make_interval(days => ${AGENT_KEY_DAYS}), last_seen_at = NULL
       WHERE id = ${agentId} AND channel_id = ${access.channelId} AND account_id = ${access.accountId}
         AND owner_user_id = ${access.userId} AND removed_at IS NULL
      RETURNING key_expires_at
    `) as unknown as Array<{ key_expires_at: string }>
    if (!rows[0]) {
      return NextResponse.json({ error: 'Only the agent’s owner can create its key', code: 'not_owner' }, { status: 403 })
    }
    console.log(`[sembang-agent] new key ${key.prefix}… for ${agentId} by ${access.userId}`)
    return NextResponse.json(
      { key: key.plaintext, expiresAt: rows[0].key_expires_at },
      { status: 201, headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (err) {
    return toErrorResponse(err)
  }
}
