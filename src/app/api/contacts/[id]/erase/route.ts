// ============================================================
// GET  /api/contacts/[id]/erase  (admin) — what erasing would remove and keep
// POST /api/contacts/[id]/erase  (admin) — erase the contact for good
//
// POST body: { confirm: "<the phone number, or the name if there is none>" }
//
// The contact must already be deleted (hidden); see lib/contacts/erase.ts and
// migration 250 for exactly what goes. Admin and owner only, although any
// contacts.edit role can delete: a delete can be undone and this cannot.
// ============================================================

import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { eraseContact, previewErasure } from '@/lib/contacts/erase'
import { erasureConfirmed } from '@/lib/contacts/erase-confirm'
import { createAdminPgDb } from '@/lib/postgres/db'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

type Params = { params: Promise<{ id: string }> }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const notDeleted = () =>
  NextResponse.json({ error: 'Only a deleted contact can be erased.', code: 'not_deleted' }, { status: 404 })
const failed = () => NextResponse.json({ error: 'Could not erase the contact', code: 'failed' }, { status: 500 })

export async function GET(_request: Request, { params }: Params) {
  try {
    const ctx = await requireRole('admin')
    const { id } = await params
    if (!UUID.test(id)) return notDeleted()
    const result = await previewErasure(createAdminPgDb(), ctx.accountId, id)
    if (!result.ok) return result.reason === 'not_deleted' ? notDeleted() : failed()
    return NextResponse.json({ preview: result.preview }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const ctx = await requireRole('admin')
    const { id } = await params
    const limit = checkRateLimit(`contact-erase:${ctx.userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    if (!UUID.test(id)) return notDeleted()

    const body = (await request.json().catch(() => null)) as { confirm?: unknown } | null
    const db = createAdminPgDb()
    const { data: contact, error } = await db
      .from('contacts')
      .select('phone, name, deleted_at')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle()
    if (error) return failed()
    if (!contact?.deleted_at) return notDeleted()
    if (!erasureConfirmed(body?.confirm, contact)) {
      return NextResponse.json(
        { error: 'What you typed does not match this contact.', code: 'confirm_mismatch' },
        { status: 400 },
      )
    }

    const result = await eraseContact(db, { accountId: ctx.accountId, contactId: id, actorId: ctx.userId })
    if (!result.ok) return result.reason === 'not_deleted' ? notDeleted() : failed()
    return NextResponse.json({ erased: true, counts: result.counts, filesPending: result.filesPending })
  } catch (err) {
    return toErrorResponse(err)
  }
}
