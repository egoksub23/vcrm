// ============================================================
// GET /api/account/channels/instagram/oauth/start
// Same shape as the Messenger route — see that file for comments.
// ============================================================
import { NextResponse } from 'next/server'

import { requireCapability, toErrorResponse } from '@/lib/auth/account'
import { createAdminPgDb } from '@/lib/postgres/db'
import { buildMetaOAuthUrl, getOAuthBaseUrl } from '@/lib/meta/oauth'
import { createPendingConnection } from '@/lib/meta/oauth-connect'

export async function GET(request: Request) {
  try {
    const ctx = await requireCapability('channels.manage', 'channels.view-all')

    const { state } = await createPendingConnection(createAdminPgDb(), {
      accountId: ctx.accountId,
      userId: ctx.userId,
      channel: 'instagram',
    })

    const redirectUri = `${getOAuthBaseUrl(request)}/api/account/channels/instagram/oauth/callback`
    const withComments = new URL(request.url).searchParams.get('comments') === '1'
    const oauthUrl = buildMetaOAuthUrl({ channel: 'instagram', state, redirectUri, withComments })

    return NextResponse.redirect(oauthUrl)
  } catch (err) {
    return toErrorResponse(err)
  }
}
