// ============================================================
// /api/sembang/channels/[id]/members/[userId]
//
//   DELETE — leave (self) or remove (moderator/admin). RLS
//            (`sembang_channel_members_delete`) allows either; a 0-row
//            delete (not a member, or caller lacks permission to remove
//            someone else) is reported as 403.
//   PATCH  — body { role: 'member' | 'moderator' }. The database function
//            (migration 271) decides who may, and keeps at least one moderator.
// ============================================================
import { NextResponse } from 'next/server'

import { requireCapability, toErrorResponse } from '@/lib/auth/account'

const ROLE_ERRORS: Record<string, { status: number; error: string }> = {
  '42501': { status: 403, error: 'You do not have permission to change roles here' },
  P0002: { status: 404, error: 'That person is not in this channel' },
  '23514': { status: 409, error: 'A channel needs at least one moderator' },
  '22023': { status: 400, error: 'That role cannot be set here' },
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string; userId: string }> },
) {
  try {
    const ctx = await requireCapability('menu.sembang')
    const { id: channelId, userId } = await params

    const body = (await request.json().catch(() => null)) as { role?: unknown } | null
    const role = body?.role
    if (role !== 'member' && role !== 'moderator') {
      return NextResponse.json({ error: 'role must be member or moderator' }, { status: 400 })
    }

    const { error } = await ctx.supabase.rpc('set_sembang_member_role', {
      p_channel_id: channelId,
      p_user_id: userId,
      p_role: role,
    })
    if (error) {
      const known = error.code ? ROLE_ERRORS[error.code] : undefined
      if (known) return NextResponse.json({ error: known.error }, { status: known.status })
      console.error('[PATCH /api/sembang/channels/[id]/members/[userId]] rpc error:', error)
      return NextResponse.json({ error: 'Failed to change role' }, { status: 500 })
    }

    return NextResponse.json({ userId, role })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string; userId: string }> },
) {
  try {
    const ctx = await requireCapability('menu.sembang')
    const { id: channelId, userId } = await params

    const { data, error } = await ctx.supabase
      .from('sembang_channel_members')
      .delete()
      .eq('channel_id', channelId)
      .eq('user_id', userId)
      .select('user_id')
      .maybeSingle()

    if (error) {
      console.error('[DELETE /api/sembang/channels/[id]/members/[userId]] delete error:', error)
      return NextResponse.json({ error: 'Failed to remove member' }, { status: 500 })
    }
    if (!data) {
      return NextResponse.json(
        { error: 'You do not have permission to remove this member' },
        { status: 403 },
      )
    }

    return NextResponse.json({ removed: true, userId: data.user_id })
  } catch (err) {
    return toErrorResponse(err)
  }
}
