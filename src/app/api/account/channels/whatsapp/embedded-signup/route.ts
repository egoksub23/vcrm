import { NextResponse } from 'next/server'
import { requireCapability, toErrorResponse, type CapabilityContext } from '@/lib/auth/account'
import { createAdminPgDb } from '@/lib/postgres/db'
import { encrypt } from '@/lib/whatsapp/encryption'
import { verifyPhoneNumber, subscribeWabaToApp } from '@/lib/whatsapp/meta-api'
import { isNumericMetaId } from '@/lib/whatsapp/waba-pairing'
import { explainMetaError, metaErrorPayload } from '@/lib/whatsapp/meta-error-explain'

/**
 * POST /api/account/channels/whatsapp/embedded-signup
 *
 * Called by the Embedded Signup component after the Meta FB popup returns.
 * Body: { user_token, waba_id, phone_number_id, verify_token? }
 *
 * The user_token is the short-lived access token the FB SDK returns in
 * authResponse.accessToken. We validate it against Meta, then delegate to
 * the same upsert logic as the manual config POST route, using the admin
 * client to bypass Supabase auth (the token is an oauth token, not a cookie).
 */
export async function POST(request: Request) {
  let ctx: CapabilityContext
  try {
    ctx = await requireCapability('channels.manage')
  } catch (err) {
    return toErrorResponse(err)
  }
  const { accountId, userId, supabase } = ctx

  let body: {
    user_token?: string
    waba_id?: string
    phone_number_id?: string
    verify_token?: string
  }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const { user_token, waba_id, phone_number_id, verify_token } = body

  if (!user_token) {
    return NextResponse.json({ error: 'user_token is required' }, { status: 400 })
  }
  if (!phone_number_id) {
    return NextResponse.json({ error: 'phone_number_id is required' }, { status: 400 })
  }
  if (!waba_id) {
    return NextResponse.json({ error: 'waba_id is required' }, { status: 400 })
  }

  if (!isNumericMetaId(phone_number_id)) {
    return NextResponse.json(
      { error: 'phone_number_id must be a numeric Meta ID', field: 'phone_number_id' },
      { status: 400 },
    )
  }
  if (!isNumericMetaId(waba_id)) {
    return NextResponse.json(
      { error: 'waba_id must be a numeric Meta ID', field: 'waba_id' },
      { status: 400 },
    )
  }

  // Validate the token against Meta
  let phoneInfo: Awaited<ReturnType<typeof verifyPhoneNumber>>
  try {
    phoneInfo = await verifyPhoneNumber({
      phoneNumberId: phone_number_id,
      accessToken: user_token,
    })
  } catch (err) {
    const explained = explainMetaError(err, 'verify_number', {
      phoneNumberId: phone_number_id,
      wabaId: waba_id,
    })
    console.error('[embedded-signup] Meta verify failed:', explained.metaMessage)
    return NextResponse.json(
      { error: explained.summary, meta: metaErrorPayload(explained) },
      { status: explained.httpStatus },
    )
  }

  // Subscribe WABA to this app
  try {
    await subscribeWabaToApp({ wabaId: waba_id, accessToken: user_token })
  } catch (err) {
    const explained = explainMetaError(err, 'subscribe_waba', {
      phoneNumberId: phone_number_id,
      wabaId: waba_id,
    })
    console.error('[embedded-signup] WABA subscribe failed:', explained.metaMessage)
    return NextResponse.json(
      { error: explained.summary, meta: metaErrorPayload(explained) },
      { status: explained.httpStatus },
    )
  }

  // Check another account hasn't claimed this phone
  const { data: claimed } = await createAdminPgDb()
    .from('whatsapp_config')
    .select('account_id')
    .eq('phone_number_id', phone_number_id)
    .neq('account_id', accountId)
    .maybeSingle()

  if (claimed) {
    return NextResponse.json(
      { error: 'This WhatsApp phone number is already linked to another account.' },
      { status: 409 },
    )
  }

  // Encrypt the token for storage
  let encryptedToken: string
  let encryptedVerifyToken: string | null = null
  try {
    encryptedToken = encrypt(user_token)
    if (verify_token) encryptedVerifyToken = encrypt(verify_token)
  } catch (err) {
    console.error('[embedded-signup] Encryption failed:', err)
    return NextResponse.json({ error: 'Failed to encrypt token' }, { status: 500 })
  }

  // Look up by (account_id, phone_number_id) so embedded signup can add a
  // second number without overwriting an existing one (multi-number support).
  const { data: existing } = await supabase
    .from('whatsapp_config')
    .select('id, is_primary')
    .eq('account_id', accountId)
    .eq('phone_number_id', phone_number_id)
    .maybeSingle()

  // Determine if this will be the first number for the account
  const { data: anyExisting } = await supabase
    .from('whatsapp_config')
    .select('id')
    .eq('account_id', accountId)
    .limit(1)
    .maybeSingle()
  const isFirstNumber = !anyExisting

  const baseRow = {
    phone_number_id,
    waba_id,
    access_token: encryptedToken,
    verify_token: encryptedVerifyToken,
    status: 'connected',
    connected_at: new Date().toISOString(),
    subscribed_apps_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    display_name: (phoneInfo as { verified_name?: string } | undefined)?.verified_name ?? null,
    phone_number: (phoneInfo as { display_phone_number?: string } | undefined)?.display_phone_number ?? null,
  }

  let dbError
  if (existing) {
    const { error } = await supabase
      .from('whatsapp_config')
      .update(baseRow)
      .eq('id', existing.id)
    dbError = error
  } else {
    const { error } = await supabase
      .from('whatsapp_config')
      .insert({ account_id: accountId, user_id: userId, is_primary: isFirstNumber, ...baseRow })
    dbError = error
  }

  if (dbError) {
    console.error('[embedded-signup] DB error:', dbError)
    return NextResponse.json({ error: 'Failed to save configuration' }, { status: 500 })
  }

  return NextResponse.json({
    success: true,
    phone_info: phoneInfo,
  })
}
