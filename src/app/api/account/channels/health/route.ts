import { NextResponse } from 'next/server'
import { getCurrentAccount, loadCapabilities, toErrorResponse } from '@/lib/auth/account'
import { getChannelHealth } from '@/lib/channels/health'

/**
 * GET /api/account/channels/health
 *
 * Returns 24-hour webhook event counts and error rates per channel.
 * Any signed-in member can read health (it's just counts, no message data);
 * without channels.view-all, WhatsApp's only.
 */
export async function GET() {
  try {
    const ctx = await getCurrentAccount()
    const seesAll = (await loadCapabilities(ctx)).has('channels.view-all')
    const rows = await getChannelHealth(ctx.accountId)
    return NextResponse.json({ channels: seesAll ? rows : rows.filter((r) => r.channel === 'whatsapp') })
  } catch (err) {
    return toErrorResponse(err)
  }
}
