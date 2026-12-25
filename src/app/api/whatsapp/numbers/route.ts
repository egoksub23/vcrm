// GET  /api/whatsapp/numbers — list all WhatsApp numbers for the account
// DELETE /api/whatsapp/numbers?id=<uuid> — remove one number

import { NextResponse } from 'next/server'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'

export async function GET() {
  try {
    const ctx = await requireCapability('settings.workspace')
    const { data, error } = await ctx.supabase
      .from('whatsapp_config')
      .select(
        'id, phone_number_id, waba_id, display_name, phone_number, is_primary, status, enabled, registered_at, connected_at, last_registration_error',
      )
      .eq('account_id', ctx.accountId)
      .order('connected_at', { ascending: true })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ numbers: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(request: Request) {
  try {
    const ctx = await requireCapability('channels.manage')
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })

    // Fetch the row first to verify it belongs to this account
    const { data: row, error: fetchErr } = await ctx.supabase
      .from('whatsapp_config')
      .select('id, is_primary')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle()
    if (fetchErr) return NextResponse.json({ error: fetchErr.message }, { status: 500 })
    if (!row) return NextResponse.json({ error: 'Number not found' }, { status: 404 })

    const { error: delErr } = await ctx.supabase
      .from('whatsapp_config')
      .delete()
      .eq('id', id)
      .eq('account_id', ctx.accountId)
    if (delErr) return NextResponse.json({ error: delErr.message }, { status: 500 })

    // If we deleted the primary, promote the oldest remaining row
    if (row.is_primary) {
      const { data: remaining } = await ctx.supabase
        .from('whatsapp_config')
        .select('id')
        .eq('account_id', ctx.accountId)
        .order('connected_at', { ascending: true })
        .limit(1)
      if (remaining && remaining.length > 0) {
        await ctx.supabase
          .from('whatsapp_config')
          .update({ is_primary: true })
          .eq('id', remaining[0].id)
      }
    }

    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request) {
  // Set a number as primary
  try {
    const ctx = await requireCapability('channels.manage')
    const body = await request.json().catch(() => null)
    const id = body?.id as string | undefined
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })

    // Verify ownership
    const { data: row } = await ctx.supabase
      .from('whatsapp_config')
      .select('id')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle()
    if (!row) return NextResponse.json({ error: 'Number not found' }, { status: 404 })

    // Clear primary on all, then set on this one
    await ctx.supabase
      .from('whatsapp_config')
      .update({ is_primary: false })
      .eq('account_id', ctx.accountId)

    await ctx.supabase
      .from('whatsapp_config')
      .update({ is_primary: true })
      .eq('id', id)

    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
