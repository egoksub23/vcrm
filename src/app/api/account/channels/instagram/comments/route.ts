// ============================================================
// POST /api/account/channels/instagram/comments  (admin)
//
// Turn on comment events for the connected instagram account (subscribes the
// Page to the comment webhook fields). Safe to repeat.
// ============================================================
import { NextResponse } from 'next/server'

import { requireCapability, toErrorResponse } from '@/lib/auth/account'
import { createAdminPgDb } from '@/lib/postgres/db'
import { enableChannelComments } from '@/lib/comments/enable-comments'

export async function POST() {
  try {
    const ctx = await requireCapability('channels.manage', 'channels.view-all')
    const r = await enableChannelComments(createAdminPgDb(), ctx.accountId, 'instagram')
    if (!r.ok) {
      return NextResponse.json({ error: r.error, reconnect: r.reconnect ?? false }, { status: r.status })
    }
    return NextResponse.json({ enabled: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
