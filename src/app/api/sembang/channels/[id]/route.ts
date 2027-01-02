// ============================================================
// /api/sembang/channels/[id]
//
//   GET   — channel detail + the caller's memberRole (null if they can
//           see a public channel but have not joined it yet).
//   PATCH — body { topic?, archived?: boolean, isPrivate?: boolean }. Update-eligibility is
//           entirely RLS's job (moderator/admin of this channel, or
//           account admin) — this route does not re-check role, it
//           just surfaces a 0-row update as 403.
//
// Both return `{ channel: SembangChannel }` (camelCase — see @/types).
// ============================================================
import { NextResponse } from 'next/server'
import type { PgDb } from '@/lib/postgres/db'

import { requireCapability, toErrorResponse } from '@/lib/auth/account'
import type { SembangChannel, SembangMemberRole } from '@/types'

interface MemberRoleAndMute {
  role: SembangMemberRole | null
  muted: boolean
}

const TOPIC_MAX = 2000

interface ChannelRow {
  id: string
  account_id: string
  name: string | null
  topic: string | null
  is_private: boolean
  // Migration 100.
  is_dm: boolean
  created_by: string
  created_at: string
  archived_at: string | null
  // Migration 235.
  icon: string | null
}

async function resolveMemberRole(
  supabase: PgDb,
  channelId: string,
  userId: string,
): Promise<MemberRoleAndMute> {
  const { data } = await supabase
    .from('sembang_channel_members')
    .select('role, muted')
    .eq('channel_id', channelId)
    .eq('user_id', userId)
    .maybeSingle()
  return {
    role: (data?.role as SembangMemberRole | undefined) ?? null,
    // No membership row (caller can see a public channel but hasn't
    // joined it) has no `muted` state to read — false, same as
    // `memberRole: null` in that case.
    muted: data?.muted ?? false,
  }
}

function toChannel(row: ChannelRow, member: MemberRoleAndMute): SembangChannel {
  return {
    id: row.id,
    accountId: row.account_id,
    name: row.name,
    topic: row.topic,
    isPrivate: row.is_private,
    isDm: row.is_dm,
    createdBy: row.created_by,
    createdAt: row.created_at,
    archivedAt: row.archived_at,
    memberRole: member.role,
    muted: member.muted,
    icon: row.icon ?? null,
  }
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requireCapability('menu.sembang')
    const { id: channelId } = await params

    const { data: row, error } = await ctx.supabase
      .from('sembang_channels')
      .select('*')
      .eq('id', channelId)
      .maybeSingle()

    if (error) {
      console.error('[GET /api/sembang/channels/[id]] fetch error:', error)
      return NextResponse.json({ error: 'Failed to load channel' }, { status: 500 })
    }
    if (!row) {
      return NextResponse.json({ error: 'Channel not found' }, { status: 404 })
    }

    const member = await resolveMemberRole(ctx.supabase, channelId, ctx.userId)

    return NextResponse.json({ channel: toChannel(row as ChannelRow, member) })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requireCapability('menu.sembang')
    const { id: channelId } = await params

    const body = (await request.json().catch(() => null)) as {
      topic?: unknown
      archived?: unknown
      icon?: unknown
      isPrivate?: unknown
    } | null

    const update: { topic?: string | null; archived_at?: string | null; icon?: string | null; is_private?: boolean } = {}

    if (body?.topic !== undefined) {
      if (typeof body.topic !== 'string') {
        return NextResponse.json({ error: 'topic must be a string' }, { status: 400 })
      }
      const trimmed = body.topic.trim()
      if (trimmed.length > TOPIC_MAX) {
        return NextResponse.json({ error: 'Topic is too long' }, { status: 400 })
      }
      update.topic = trimmed || null
    }

    if (body?.archived !== undefined) {
      if (typeof body.archived !== 'boolean') {
        return NextResponse.json({ error: 'archived must be a boolean' }, { status: 400 })
      }
      update.archived_at = body.archived ? new Date().toISOString() : null
    }

    if (body?.icon !== undefined) {
      update.icon =
        typeof body.icon === 'string' && body.icon.trim() ? body.icon.trim() : null
    }

    if (body?.isPrivate !== undefined) {
      if (typeof body.isPrivate !== 'boolean') {
        return NextResponse.json({ error: 'isPrivate must be a boolean' }, { status: 400 })
      }
      update.is_private = body.isPrivate
    }

    if (Object.keys(update).length === 0) {
      return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
    }

    const { data: row, error } = await ctx.supabase
      .from('sembang_channels')
      .update(update)
      .eq('id', channelId)
      .select('*')
      .maybeSingle()

    if (error) {
      // sembang_channels_dm_private_check
      if (error.code === '23514' && update.is_private === false) {
        return NextResponse.json({ error: 'Direct messages are always private' }, { status: 400 })
      }
      // Migration 272: only someone in a private channel may make it public.
      if (error.code === '42501') {
        return NextResponse.json({ error: 'Join the channel before making it public' }, { status: 403 })
      }
      console.error('[PATCH /api/sembang/channels/[id]] update error:', error)
      return NextResponse.json({ error: 'Failed to update channel' }, { status: 500 })
    }
    if (!row) {
      // Either the channel does not exist, or RLS filtered the update
      // (caller is not a moderator/admin of this channel) — the update
      // policy's USING clause makes those indistinguishable here, and
      // 403 is the safer of the two to report.
      return NextResponse.json(
        { error: 'You do not have permission to update this channel' },
        { status: 403 },
      )
    }

    const member = await resolveMemberRole(ctx.supabase, channelId, ctx.userId)

    return NextResponse.json({ channel: toChannel(row as ChannelRow, member) })
  } catch (err) {
    return toErrorResponse(err)
  }
}
