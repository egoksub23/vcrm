// POST /api/sembang/channels/[id]/join — a workspace or platform admin joins a private channel in their workspace.
// The database function does the checking (migration 272), and tells the channel.
import { NextResponse } from 'next/server'

import { requireCapability, toErrorResponse } from '@/lib/auth/account'

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await requireCapability('menu.sembang')
    const { id: channelId } = await params

    const { error } = await ctx.supabase.rpc('join_sembang_channel_as_admin', { p_channel_id: channelId })
    if (error) {
      if (error.code === '42501') return NextResponse.json({ error: 'Not permitted to join this channel' }, { status: 403 })
      console.error('[POST /api/sembang/channels/[id]/join] error:', error)
      return NextResponse.json({ error: 'Failed to join' }, { status: 500 })
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
