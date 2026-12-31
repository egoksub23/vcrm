// /api/account/channels/telegram
//
//   GET    connection state: { connected, enabled, botUsername, webhookUrl }
//   PUT    connect: { botToken } — saves encrypted, registers webhook
//   PATCH  { enabled } — pause/resume
//   DELETE disconnect — removes config and deletes webhook from Telegram
import { randomBytes } from 'crypto'
import { NextResponse } from 'next/server'

import { requireCapability, toErrorResponse } from '@/lib/auth/account'
import { createAdminPgDb } from '@/lib/postgres/db'
import { encrypt, decrypt } from '@/lib/whatsapp/encryption'
import { getOAuthBaseUrl } from '@/lib/gmail/oauth'
import { getBotInfo, setWebhook, deleteWebhook, TelegramApiError } from '@/lib/telegram/api'

const NO_STORE = { 'Cache-Control': 'no-store' }

function webhookUrlFor(request: Request): string {
  return `${getOAuthBaseUrl(request)}/api/account/channels/telegram/webhook`
}

export async function GET(request: Request) {
  try {
    const ctx = await requireCapability('channels.manage', 'channels.view-all')
    const admin = createAdminPgDb()
    const webhookUrl = webhookUrlFor(request)

    const { data: cfg } = await admin
      .from('telegram_config')
      .select('enabled, bot_username')
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    return NextResponse.json(
      {
        connected: !!cfg,
        enabled: cfg?.enabled ?? false,
        botUsername: cfg?.bot_username ?? null,
        webhookUrl,
      },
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

    const body = (await request.json().catch(() => null)) as { botToken?: unknown } | null
    if (!body || typeof body.botToken !== 'string' || !body.botToken.trim()) {
      return NextResponse.json({ error: 'Enter a valid bot token' }, { status: 400 })
    }
    const botToken = body.botToken.trim()

    // Validate the token by calling getMe
    let botInfo: { username: string; first_name: string }
    try {
      botInfo = await getBotInfo(botToken)
    } catch (err) {
      const msg = err instanceof TelegramApiError ? err.message : 'Could not reach Telegram'
      return NextResponse.json({ error: `Invalid bot token: ${msg}` }, { status: 400 })
    }

    // Generate a unique webhook secret for this account
    const webhookSecret = randomBytes(32).toString('hex')
    const webhookUrl = webhookUrlFor(request)

    // Register the webhook with Telegram
    try {
      await setWebhook(botToken, webhookUrl, webhookSecret)
    } catch (err) {
      const msg = err instanceof TelegramApiError ? err.message : 'Unknown error'
      return NextResponse.json({ error: `Failed to register webhook: ${msg}` }, { status: 500 })
    }

    const now = new Date().toISOString()
    const { data: existing } = await admin
      .from('telegram_config')
      .select('id')
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    if (existing) {
      const { error } = await admin
        .from('telegram_config')
        .update({
          bot_token_enc: encrypt(botToken),
          webhook_secret_enc: encrypt(webhookSecret),
          bot_username: botInfo.username,
          enabled: true,
          updated_at: now,
        })
        .eq('account_id', ctx.accountId)
      if (error) {
        console.error('[PUT /api/account/channels/telegram] update error:', error)
        return NextResponse.json({ error: 'Failed to save Telegram connection' }, { status: 500 })
      }
    } else {
      const { error } = await admin.from('telegram_config').insert({
        account_id: ctx.accountId,
        bot_token_enc: encrypt(botToken),
        webhook_secret_enc: encrypt(webhookSecret),
        bot_username: botInfo.username,
        enabled: true,
        connected_by_user_id: ctx.userId,
      })
      if (error) {
        if (error.code === '23505') {
          return NextResponse.json({ error: 'Telegram is already connected. Reload the page.' }, { status: 409 })
        }
        console.error('[PUT /api/account/channels/telegram] insert error:', error)
        return NextResponse.json({ error: 'Failed to save Telegram connection' }, { status: 500 })
      }
    }

    return NextResponse.json(
      { connected: true, enabled: true, botUsername: botInfo.username, webhookUrl },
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
      .from('telegram_config')
      .update({ enabled: body.enabled, updated_at: new Date().toISOString() })
      .eq('account_id', ctx.accountId)
      .select('id')
      .maybeSingle()

    if (error) {
      console.error('[PATCH /api/account/channels/telegram] update error:', error)
      return NextResponse.json({ error: 'Failed to update Telegram' }, { status: 500 })
    }
    if (!data) return NextResponse.json({ error: 'Telegram is not connected' }, { status: 404 })

    return NextResponse.json({ success: true, enabled: body.enabled })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(request: Request) {
  try {
    const ctx = await requireCapability('channels.manage', 'channels.view-all')
    const admin = createAdminPgDb()

    const { data: cfg } = await admin
      .from('telegram_config')
      .select('bot_token_enc')
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    if (cfg?.bot_token_enc) {
      try {
        await deleteWebhook(decrypt(cfg.bot_token_enc as string))
      } catch (err) {
        // Best-effort: log and continue even if Telegram rejects the call
        console.warn('[DELETE /api/account/channels/telegram] deleteWebhook failed:', err)
      }
    }

    const { error } = await admin.from('telegram_config').delete().eq('account_id', ctx.accountId)
    if (error) {
      console.error('[DELETE /api/account/channels/telegram] delete error:', error)
      return NextResponse.json({ error: 'Failed to disconnect Telegram' }, { status: 500 })
    }

    return NextResponse.json({ disconnected: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
