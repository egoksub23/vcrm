// DELETE /api/sembang/channels/[id]/agents/[agentId] — turn an agent off for good (moderator, manager, or its owner).
// The key is wiped; what it posted stays in the channel.
import { NextResponse } from 'next/server'

import { toErrorResponse } from '@/lib/auth/account'
import { getPool } from '@/lib/postgres/client'
import { agentChannelAccess } from '@/lib/sembang/agent-access'

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string; agentId: string }> }) {
  try {
    const { id, agentId } = await params
    const access = await agentChannelAccess(id)
    if (!access || !/^[0-9a-f-]{36}$/i.test(agentId)) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const sql = getPool()
    const rows = (await sql`
      UPDATE public.sembang_agents
         SET removed_at = now(), removed_by = ${access.userId}, key_hash = NULL, key_prefix = NULL, key_expires_at = NULL
       WHERE id = ${agentId} AND channel_id = ${access.channelId} AND account_id = ${access.accountId} AND removed_at IS NULL
         AND (${access.canManage} OR owner_user_id = ${access.userId})
      RETURNING id
    `) as unknown as Array<{ id: string }>
    if (!rows[0]) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    console.log(`[sembang-agent] removed ${agentId} by ${access.userId}`)
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
