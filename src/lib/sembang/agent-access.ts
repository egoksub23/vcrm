// What a signed-in person may do with a channel's agents. SERVER-ONLY.
// Closed by default: you must be in the channel to see its agents at all.

import { requireCapability } from '@/lib/auth/account'
import { getPool } from '@/lib/postgres/client'

export interface AgentChannelAccess {
  accountId: string
  userId: string
  channelId: string
  isPrivate: boolean
  /** A moderator of the channel, or a workspace Sembang manager. */
  canManage: boolean
}

/** Null when the channel does not exist for this person. Throws (401/403) like every signed-in route. */
export async function agentChannelAccess(channelId: string): Promise<AgentChannelAccess | null> {
  const ctx = await requireCapability('menu.sembang')
  if (!/^[0-9a-f-]{36}$/i.test(channelId)) return null
  const sql = getPool()
  const rows = (await sql`
    SELECT c.is_private,
           (m.role = 'moderator'
             OR p.account_role IN ('owner', 'admin')
             OR public.person_has_capability(c.account_id, m.user_id, 'sembang.manage')) AS can_manage
      FROM public.sembang_channels c
      JOIN public.sembang_channel_members m ON m.channel_id = c.id AND m.user_id = ${ctx.userId}
      JOIN public.profiles p ON p.user_id = m.user_id AND p.account_id = c.account_id
     WHERE c.id = ${channelId} AND c.account_id = ${ctx.accountId} AND NOT c.is_dm AND c.archived_at IS NULL
  `) as unknown as Array<{ is_private: boolean; can_manage: boolean }>
  if (!rows[0]) return null
  return {
    accountId: ctx.accountId,
    userId: ctx.userId,
    channelId,
    isPrivate: rows[0].is_private,
    canManage: rows[0].can_manage,
  }
}
