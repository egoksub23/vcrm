// ============================================================
// POST /api/media/upload — server-side media upload
// DELETE /api/media/upload — server-side media delete
//
// Replaces browser-side Supabase Storage calls in upload-media.ts and
// upload-sembang-file.ts. The client sends multipart/form-data; the
// server resolves the session, looks up the account, and writes to the
// active storage provider (filesystem / MinIO) via appStorage().
//
// POST body fields:
//   file      — the File
//   bucket    — storage bucket name, e.g. "chat-media"
//   subfolder — optional path prefix below account-<id>/
//
// DELETE body fields (JSON):
//   bucket    — storage bucket name
//   path      — the full object path to remove
//
// ============================================================

import { NextRequest, NextResponse } from 'next/server'
import { ForbiddenError, UnauthorizedError, getCurrentAccount } from '@/lib/auth/account'
import { UPLOAD_BUCKETS } from '@/lib/storage/file-access'
import { pathInAccount } from '@/lib/storage/media-urls'
import { appStorage } from '@/lib/storage/provider'
import { buildMediaPath } from '@/lib/storage/upload-media'

/** The workspace the person is in now (the one its files are read from), or the refusal. */
async function currentAccountId(): Promise<string | NextResponse> {
  try {
    return (await getCurrentAccount()).accountId
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) {
      return new NextResponse(err.message, { status: err.status })
    }
    throw err
  }
}

export async function POST(req: NextRequest) {
  const caller = await currentAccountId()
  if (caller instanceof NextResponse) return caller

  let formData: FormData
  try {
    formData = await req.formData()
  } catch {
    return new NextResponse('Invalid form data', { status: 400 })
  }

  const file = formData.get('file') as File | null
  const bucket = formData.get('bucket') as string | null
  const subfolder = (formData.get('subfolder') as string | null) ?? undefined

  if (!file || !bucket) {
    return new NextResponse('Missing file or bucket', { status: 400 })
  }
  if (!UPLOAD_BUCKETS.has(bucket)) {
    return new NextResponse('Unknown bucket', { status: 400 })
  }

  // 260 MB hard cap (above the 250 MB sembang-files limit) — guard against memory
  // exhaustion if a client bypasses the per-caller check.
  const MAX_UPLOAD_BYTES = 260 * 1024 * 1024
  if (file.size > MAX_UPLOAD_BYTES) {
    return new NextResponse('File too large', { status: 413 })
  }

  const objectPath = buildMediaPath(
    caller,
    file.name,
    Date.now(),
    subfolder,
  )

  if (!pathInAccount(objectPath, caller)) {
    return new NextResponse('Invalid subfolder', { status: 400 })
  }

  const bytes = new Uint8Array(await file.arrayBuffer())
  const storage = appStorage()
  const { error } = await storage.from(bucket).upload(objectPath, bytes, {
    contentType: file.type || 'application/octet-stream',
    upsert: false,
    cacheControl: '3600',
  })
  if (error) {
    return new NextResponse(error.message, { status: 500 })
  }

  const { data: { publicUrl } } = storage.from(bucket).getPublicUrl(objectPath)
  return NextResponse.json({ path: objectPath, publicUrl })
}

export async function DELETE(req: NextRequest) {
  const caller = await currentAccountId()
  if (caller instanceof NextResponse) return caller

  let body: { bucket?: string; path?: string }
  try {
    body = await req.json()
  } catch {
    return new NextResponse('Invalid JSON', { status: 400 })
  }

  const { bucket, path: objectPath } = body
  if (!bucket || !objectPath) {
    return new NextResponse('Missing bucket or path', { status: 400 })
  }

  // The file must be the workspace's own, and not reached through a `..`.
  if (!UPLOAD_BUCKETS.has(bucket) || !pathInAccount(objectPath, caller)) {
    return new NextResponse('Forbidden', { status: 403 })
  }

  const { error } = await appStorage().from(bucket).remove([objectPath])
  if (error) {
    return new NextResponse(error.message, { status: 500 })
  }
  return new NextResponse(null, { status: 204 })
}
