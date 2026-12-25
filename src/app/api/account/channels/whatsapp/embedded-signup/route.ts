import { NextResponse } from 'next/server'
import { POST as saveNumber } from '@/app/api/whatsapp/config/route'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'
import { exchangeCodeForUserToken } from '@/lib/meta/oauth'
import { isNumericMetaId } from '@/lib/whatsapp/waba-pairing'

/**
 * GET /api/account/channels/whatsapp/embedded-signup
 *
 * The two public ids the page needs to open Meta's popup, or
 * `configured: false` when this deployment has not set them.
 */
export async function GET() {
  try {
    await requireCapability('channels.manage')
  } catch (err) {
    return toErrorResponse(err)
  }
  const appId = process.env.META_APP_ID?.trim()
  const configId = process.env.META_WHATSAPP_SIGNUP_CONFIG_ID?.trim()
  if (!appId || !configId || !process.env.META_APP_SECRET?.trim()) {
    return NextResponse.json({ configured: false })
  }
  return NextResponse.json({ configured: true, app_id: appId, config_id: configId })
}

/**
 * POST /api/account/channels/whatsapp/embedded-signup
 * Body: { code, waba_id, phone_number_id, pin, on_business_app? }
 *
 * Finishes Embedded Signup: swaps Meta's one-time code (valid for 5 minutes)
 * for the client's business token, then saves the number through the same route
 * as manual entry, which checks nobody else holds it, verifies it, registers it
 * and subscribes its account. The token never reaches the browser.
 */
export async function POST(request: Request) {
  try {
    await requireCapability('channels.manage')
  } catch (err) {
    return toErrorResponse(err)
  }

  let body: Record<string, unknown> | null
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }
  const { code, waba_id, phone_number_id, pin, on_business_app } = body ?? {}

  // Checked before the code is spent: it works only once.
  if (typeof code !== 'string' || !code) {
    return NextResponse.json({ error: 'code is required' }, { status: 400 })
  }
  if (!isNumericMetaId(phone_number_id)) {
    return NextResponse.json({ error: 'phone_number_id must be a numeric Meta ID', field: 'phone_number_id' }, { status: 400 })
  }
  if (!isNumericMetaId(waba_id)) {
    return NextResponse.json({ error: 'waba_id must be a numeric Meta ID', field: 'waba_id' }, { status: 400 })
  }
  const skipRegistration = on_business_app === true
  if (!skipRegistration && (typeof pin !== 'string' || !/^\d{6}$/.test(pin))) {
    return NextResponse.json({ error: 'PIN must be exactly 6 digits.', field: 'pin' }, { status: 400 })
  }

  let token: { accessToken: string; expiresIn: number }
  try {
    token = await exchangeCodeForUserToken({ code })
    if (!token.accessToken) throw new Error('Meta returned no access token')
  } catch (err) {
    console.error('[embedded-signup] code exchange failed:', err instanceof Error ? err.message : err)
    return NextResponse.json(
      { error: 'Meta did not accept the sign-up. Please click Connect WhatsApp Business and try again.' },
      { status: 502 },
    )
  }

  const saved = await saveNumber(
    new Request(new URL('/api/whatsapp/config', request.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        access_token: token.accessToken,
        waba_id,
        phone_number_id,
        pin: skipRegistration ? null : pin,
      }),
    }),
  )
  const result = await saved.json()

  // A sign-up configuration can be set to issue tokens that run out. Halo cannot
  // renew them, so say so now instead of when messages stop.
  const expiresInDays = token.expiresIn > 0 ? Math.floor(token.expiresIn / 86400) : null
  if (expiresInDays !== null) {
    console.warn(`[embedded-signup] the business token expires in ${expiresInDays} day(s); use a sign-up configuration whose token never expires`)
  }
  return NextResponse.json({ ...result, token_expires_in_days: expiresInDays }, { status: saved.status })
}
