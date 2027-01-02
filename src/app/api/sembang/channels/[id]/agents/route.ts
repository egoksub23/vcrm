// GET  /api/sembang/channels/[id]/agents — the channel's agents (any member)
// POST /api/sembang/channels/[id]/agents — add one (moderator or manager), private channels only
// PATCH /api/sembang/channels/[id]/agents — { runLimit }: agent messages in a row (moderator or manager)
//
// No key is made here: only the agent's owner can create it (./[agentId]/key).
import { NextResponse } from 'next/server'

import { toErrorResponse } from '@/lib/auth/account'
import { getPool } from '@/lib/postgres/client'
import { agentChannelAccess } from '@/lib/sembang/agent-access'
import { AGENT_NAME_MAX, AGENT_RUN_DEFAULT, AGENT_RUN_MAX } from '@/lib/sembang/agents'

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const access = await agentChannelAccess((await params).id)
    if (!access) return NextResponse.json({ error: 'Channel not found' }, { status: 404 })
    const sql = getPool()
    const rows = (await sql`
      SELECT a.id, a.name, a.owner_user_id, COALESCE(NULLIF(p.full_name, ''), p.email) AS owner_name,
             a.key_hash IS NOT NULL AS has_key, a.key_expires_at, a.last_seen_at,
             EXISTS (SELECT 1 FROM public.sembang_channel_members m
                      WHERE m.channel_id = a.channel_id AND m.user_id = a.owner_user_id) AS owner_in_channel
        FROM public.sembang_agents a
        LEFT JOIN public.profiles p ON p.user_id = a.owner_user_id AND p.account_id = a.account_id
       WHERE a.channel_id = ${access.channelId} AND a.account_id = ${access.accountId} AND a.removed_at IS NULL
       ORDER BY a.created_at
    `) as unknown as Array<{
      id: string
      name: string
      owner_user_id: string
      owner_name: string | null
      has_key: boolean
      key_expires_at: string | null
      last_seen_at: string | null
      owner_in_channel: boolean
    }>
    const [channel] = (await sql`
      SELECT agent_run_limit FROM public.sembang_channels
       WHERE id = ${access.channelId} AND account_id = ${access.accountId}
    `) as unknown as Array<{ agent_run_limit: number | null }>
    return NextResponse.json({
      runLimit: channel?.agent_run_limit ?? AGENT_RUN_DEFAULT,
      canManage: access.canManage,
      isPrivate: access.isPrivate,
      agents: rows.map((r) => ({
        id: r.id,
        name: r.name,
        ownerUserId: r.owner_user_id,
        ownerName: r.owner_name ?? '',
        isMine: r.owner_user_id === access.userId,
        hasKey: r.has_key,
        keyExpiresAt: r.key_expires_at,
        lastSeenAt: r.last_seen_at,
        ownerInChannel: r.owner_in_channel,
      })),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const access = await agentChannelAccess((await params).id)
    if (!access) return NextResponse.json({ error: 'Channel not found' }, { status: 404 })
    if (!access.canManage) return NextResponse.json({ error: 'Not allowed', code: 'forbidden' }, { status: 403 })
    if (!access.isPrivate) {
      return NextResponse.json({ error: 'Agents can join private channels only', code: 'not_private' }, { status: 400 })
    }

    const body = (await request.json().catch(() => null)) as { name?: unknown; ownerUserId?: unknown } | null
    const name = typeof body?.name === 'string' ? body.name.trim() : ''
    const owner = typeof body?.ownerUserId === 'string' ? body.ownerUserId : ''
    // Letters, numbers, spaces, - and _: the name is written into what other agents read.
    if (!name || name.length > AGENT_NAME_MAX || !/^[\p{L}\p{N} _-]+$/u.test(name)) {
      return NextResponse.json({ error: 'Invalid name', code: 'bad_name' }, { status: 400 })
    }
    if (!/^[0-9a-f-]{36}$/i.test(owner)) {
      return NextResponse.json({ error: 'Choose a channel member', code: 'bad_owner' }, { status: 400 })
    }

    const sql = getPool()
    try {
      const rows = (await sql`
        INSERT INTO public.sembang_agents (account_id, channel_id, owner_user_id, name, created_by)
        SELECT ${access.accountId}, ${access.channelId}, m.user_id, ${name}, ${access.userId}
          FROM public.sembang_channel_members m
         WHERE m.channel_id = ${access.channelId} AND m.user_id = ${owner}
        RETURNING id
      `) as unknown as Array<{ id: string }>
      if (!rows[0]) return NextResponse.json({ error: 'Choose a channel member', code: 'bad_owner' }, { status: 400 })
      console.log(`[sembang-agent] added ${rows[0].id} to channel ${access.channelId} by ${access.userId}`)
      return NextResponse.json({ id: rows[0].id }, { status: 201 })
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        return NextResponse.json({ error: 'That name is taken', code: 'name_taken' }, { status: 409 })
      }
      throw err
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const access = await agentChannelAccess((await params).id)
    if (!access) return NextResponse.json({ error: 'Channel not found' }, { status: 404 })
    if (!access.canManage) return NextResponse.json({ error: 'Not allowed', code: 'forbidden' }, { status: 403 })

    const body = (await request.json().catch(() => null)) as { runLimit?: unknown } | null
    const limit = body?.runLimit
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > AGENT_RUN_MAX) {
      return NextResponse.json({ error: 'Choose a number from 1 to 50', code: 'bad_limit' }, { status: 400 })
    }

    const sql = getPool()
    await sql`
      UPDATE public.sembang_channels SET agent_run_limit = ${limit}
       WHERE id = ${access.channelId} AND account_id = ${access.accountId}
    `
    console.log(`[sembang-agent] run limit of channel ${access.channelId} set to ${limit} by ${access.userId}`)
    return NextResponse.json({ runLimit: limit })
  } catch (err) {
    return toErrorResponse(err)
  }
}
