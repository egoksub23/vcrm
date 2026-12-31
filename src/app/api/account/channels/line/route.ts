// /api/account/channels/line
//
//   GET    connection state: { connected, enabled, webhookUrl }
//   PUT    connect: { channelAccessToken, channelSecret } — saves encrypted
//   PATCH  { enabled } — pause/resume
//   DELETE disconnect
//
// Unlike Telegram, LINE webhooks cannot be registered programmatically via
// this route — the user must paste the webhookUrl into the LINE Developer
// Console manually. The GET response includes the URL to show the user.
import { NextResponse } from 'next/server'

import { requireCapability, toErrorResponse } from '@/lib/auth/account'
import { createAdminPgDb } from '@/lib/postgres/db'
import { encrypt } from '@/lib/whatsapp/encryption'
import { getOAuthBaseUrl } from '@/lib/gmail/oauth'

const NO_STORE = { 'Cache-Control': 'no-store' }

function webhookUrlFor(request: Request): string {
  return `${getOAuthBaseUrl(request)}/api/account/channels/line/webhook`
}

export async function GET(request: Request) {
  try {
    const ctx = await requireCapability('channels.manage', 'channels.view-all')
    const admin = createAdminPgDb()
    const webhookUrl = webhookUrlFor(request)

    const { data: cfg } = await admin
      .from('line_config')
      .select('enabled')
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    return NextResponse.json(
      { connected: !!cfg, enabled: cfg?.enabled ?? false, webhookUrl },
      { headers: NO_STORE },
    )
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PUT(request: Request) {
  try {
    const ctx = await requireCapability('channels.manage', 'channels.view-all')
    const admin = createAdminPgDb()

    const body = (await request.json().catch(() => null)) as {
      channelAccessToken?: unknown
      channelSecret?: unknown
    } | null

    if (!body || typeof body.channelAccessToken !== 'string' || !body.channelAccessToken.trim()) {
      return NextResponse.json({ error: 'Enter a valid Channel Access Token' }, { status: 400 })
    }
    if (!body || typeof body.channelSecret !== 'string' || !body.channelSecret.trim()) {
      return NextResponse.json({ error: 'Enter a valid Channel Secret' }, { status: 400 })
    }

    const accessToken = body.channelAccessToken.trim()
    const channelSecret = body.channelSecret.trim()
    const webhookUrl = webhookUrlFor(request)

    const now = new Date().toISOString()
    const { data: existing } = await admin
      .from('line_config')
      .select('id')
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    if (existing) {
      const { error } = await admin.from('line_config').update({
        channel_access_token_enc: encrypt(accessToken),
        channel_secret_enc: encrypt(channelSecret),
        enabled: true,
        updated_at: now,
      }).eq('account_id', ctx.accountId)
      if (error) {
        console.error('[PUT /api/account/channels/line] update error:', error)
        return NextResponse.json({ error: 'Failed to save LINE connection' }, { status: 500 })
      }
    } else {
      const { error } = await admin.from('line_config').insert({
        account_id: ctx.accountId,
        channel_access_token_enc: encrypt(accessToken),
        channel_secret_enc: encrypt(channelSecret),
        enabled: true,
        connected_by_user_id: ctx.userId,
      })
      if (error) {
        if (error.code === '23505') {
          return NextResponse.json({ error: 'LINE is already connected. Reload the page.' }, { status: 409 })
        }
        console.error('[PUT /api/account/channels/line] insert error:', error)
        return NextResponse.json({ error: 'Failed to save LINE connection' }, { status: 500 })
      }
    }

    return NextResponse.json(
      { connected: true, enabled: true, webhookUrl },
      { status: existing ? 200 : 201, headers: NO_STORE },
    )
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await requireCapability('channels.manage', 'channels.view-all')
    const admin = createAdminPgDb()

    const body = (await request.json().catch(() => null)) as { enabled?: unknown } | null
    if (!body || typeof body.enabled !== 'boolean') {
      return NextResponse.json({ error: 'enabled must be a boolean' }, { status: 400 })
    }

    const { data, error } = await admin
      .from('line_config')
      .update({ enabled: body.enabled, updated_at: new Date().toISOString() })
      .eq('account_id', ctx.accountId)
      .select('id')
      .maybeSingle()

    if (error) {
      console.error('[PATCH /api/account/channels/line] update error:', error)
      return NextResponse.json({ error: 'Failed to update LINE' }, { status: 500 })
    }
    if (!data) return NextResponse.json({ error: 'LINE is not connected' }, { status: 404 })

    return NextResponse.json({ success: true, enabled: body.enabled })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE() {
  try {
    const ctx = await requireCapability('channels.manage', 'channels.view-all')
    const admin = createAdminPgDb()

    const { error } = await admin.from('line_config').delete().eq('account_id', ctx.accountId)
    if (error) {
      console.error('[DELETE /api/account/channels/line] delete error:', error)
      return NextResponse.json({ error: 'Failed to disconnect LINE' }, { status: 500 })
    }

    return NextResponse.json({ disconnected: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
