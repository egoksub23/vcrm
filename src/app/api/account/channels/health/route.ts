import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { getChannelHealth } from '@/lib/channels/health'

/**
 * GET /api/account/channels/health
 *
 * Returns 24-hour webhook event counts and error rates per channel.
 * Any signed-in member can read health (it's just counts, no message data).
 */
export async function GET() {
  try {
    const { accountId } = await getCurrentAccount()
    const rows = await getChannelHealth(accountId)
    return NextResponse.json({ channels: rows })
  } catch (err) {
    return toErrorResponse(err)
  }
}
