// ============================================================
// /api/account/channels/web-widget
//
//   GET — the caller's web-widget config, or null if never set up.
//         Any member can read (mirrors /api/account/teams).
//   PUT — create or update the config. Admin+. Generates
//         `widget_token` once, on first save, and never changes it
//         on later saves (the embed snippet a customer already
//         pasted onto their site must keep working).
// ============================================================
import { randomBytes } from 'node:crypto'
import { NextResponse } from 'next/server'

import { requireCapability, toErrorResponse } from '@/lib/auth/account'
import { canSendWorkspaceEmail } from '@/lib/email/workspace-mail'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import type { WebWidgetConfig } from '@/types'

const NAME_MAX_LEN = 80
const WELCOME_MAX_LEN = 300
const BRAND_NAME_MAX_LEN = 60
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/
const MAX_ORIGINS = 20

// Never selects identity_secret_enc: the settings screen only needs to know
// THAT a secret exists (last4 is set together with it), not its ciphertext.
const WIDGET_CONFIG_COLUMNS =
  'id, account_id, widget_token, name, welcome_message, primary_color, avatar_url, position, brand_name, allowed_origins, enabled, verification_mode, identity_secret_last4, identity_secret_rotated_at, created_at, updated_at'

/** Verification modes that actually work today. `whatsapp_code` is still stored-only ("coming soon"). */
const IMPLEMENTED_VERIFICATION_MODES = ['none', 'email_code'] as const

function generateWidgetToken(): string {
  return `wt_${randomBytes(24).toString('base64url')}`
}

export async function GET() {
  try {
    const ctx = await requireCapability('channels.view-all')

    const { data, error } = await ctx.supabase
      .from('web_widget_config')
      .select(
        WIDGET_CONFIG_COLUMNS,
      )
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    if (error) {
      console.error('[GET /api/account/channels/web-widget] fetch error:', error)
      return NextResponse.json({ error: 'Failed to load widget configuration' }, { status: 500 })
    }

    return NextResponse.json({ config: (data as WebWidgetConfig | null) ?? null })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PUT(request: Request) {
  try {
    const ctx = await requireCapability('channels.manage', 'channels.view-all')

    const limit = checkRateLimit(`admin:webWidgetConfig:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as
      | {
          name?: unknown
          welcome_message?: unknown
          primary_color?: unknown
          avatar_url?: unknown
          position?: unknown
          brand_name?: unknown
          allowed_origins?: unknown
          enabled?: unknown
          verification_mode?: unknown
        }
      | null

    if (!body) {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
    }

    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > NAME_MAX_LEN) {
      return NextResponse.json(
        { error: `Name is required and must be ${NAME_MAX_LEN} characters or fewer` },
        { status: 400 },
      )
    }

    const welcomeMessage = typeof body.welcome_message === 'string' ? body.welcome_message.trim() : ''
    if (welcomeMessage.length > WELCOME_MAX_LEN) {
      return NextResponse.json(
        { error: `Welcome message must be ${WELCOME_MAX_LEN} characters or fewer` },
        { status: 400 },
      )
    }

    let primaryColor = '#3b82f6'
    if (typeof body.primary_color === 'string' && HEX_COLOR_RE.test(body.primary_color)) {
      primaryColor = body.primary_color
    }

    const position = body.position === 'left' ? 'left' : 'right'

    // Company name the widget uses in its own sentences (migration 133).
    // Empty / absent = neutral wording that names nobody.
    let brandName: string | null = null
    if (typeof body.brand_name === 'string' && body.brand_name.trim()) {
      brandName = body.brand_name.trim()
      if (brandName.length > BRAND_NAME_MAX_LEN) {
        return NextResponse.json(
          { error: `Company name must be ${BRAND_NAME_MAX_LEN} characters or fewer` },
          { status: 400 },
        )
      }
    }

    let allowedOrigins: string[] = []
    if (Array.isArray(body.allowed_origins)) {
      allowedOrigins = body.allowed_origins
        .filter((o): o is string => typeof o === 'string')
        .map((o) => o.trim())
        .filter(Boolean)
        .slice(0, MAX_ORIGINS)
      for (const origin of allowedOrigins) {
        try {
          const url = new URL(origin)
          if (url.pathname !== '/' && url.pathname !== '') {
            return NextResponse.json(
              { error: `"${origin}" must be an origin (scheme + host), not a full URL` },
              { status: 400 },
            )
          }
        } catch {
          return NextResponse.json({ error: `"${origin}" is not a valid origin` }, { status: 400 })
        }
      }
    }

    const avatarUrl =
      typeof body.avatar_url === 'string' && body.avatar_url.trim() ? body.avatar_url.trim() : null

    const enabled = body.enabled !== false

    // Optional: absent keeps the stored value. Only implemented modes may be chosen.
    let verificationMode: string | undefined
    if (body.verification_mode !== undefined) {
      if (
        typeof body.verification_mode !== 'string' ||
        !(IMPLEMENTED_VERIFICATION_MODES as readonly string[]).includes(body.verification_mode)
      ) {
        return NextResponse.json(
          { error: 'That verification mode is not available yet', code: 'bad_request' },
          { status: 400 },
        )
      }
      // The code is mailed as the workspace: through its connected mailbox when it can send, else the platform sender.
      if (body.verification_mode === 'email_code' && !(await canSendWorkspaceEmail(ctx.accountId))) {
        return NextResponse.json(
          {
            error:
              'Connect a mailbox in Settings > Channels, or set RESEND_API_KEY, before enabling email-code verification (see .env.local.example)',
            code: 'bad_request',
          },
          { status: 400 },
        )
      }
      verificationMode = body.verification_mode
    }

    const { data: existing } = await ctx.supabase
      .from('web_widget_config')
      .select('id, widget_token')
      .eq('account_id', ctx.accountId)
      .maybeSingle()

    const row = {
      name,
      welcome_message: welcomeMessage || 'Hi there! How can we help?',
      primary_color: primaryColor,
      avatar_url: avatarUrl,
      position,
      brand_name: brandName,
      allowed_origins: allowedOrigins,
      enabled,
      ...(verificationMode ? { verification_mode: verificationMode } : {}),
      updated_at: new Date().toISOString(),
    }

    if (existing) {
      const { data, error } = await ctx.supabase
        .from('web_widget_config')
        .update(row)
        .eq('account_id', ctx.accountId)
        .select(
          WIDGET_CONFIG_COLUMNS,
        )
        .single()

      if (error) {
        console.error('[PUT /api/account/channels/web-widget] update error:', error)
        return NextResponse.json({ error: 'Failed to update widget configuration' }, { status: 500 })
      }
      return NextResponse.json({ config: data })
    }

    const { data, error } = await ctx.supabase
      .from('web_widget_config')
      .insert({
        account_id: ctx.accountId,
        user_id: ctx.userId,
        widget_token: generateWidgetToken(),
        ...row,
      })
      .select(
        WIDGET_CONFIG_COLUMNS,
      )
      .single()

    if (error) {
      console.error('[PUT /api/account/channels/web-widget] insert error:', error)
      return NextResponse.json({ error: 'Failed to save widget configuration' }, { status: 500 })
    }

    return NextResponse.json({ config: data }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
