// POST /api/media/sign — server-side signed URL generation
//
// Replaces browser-side createClient().storage.from(bucket).createSignedUrls().
// The browser sends { bucket, paths, ttl } and the server calls appStorage()
// to generate signed URLs for the active provider.
//
// A signed link opens a file without a login, so only files the person may open
// are signed. Any other path is left out of the answer, not an error.

import { NextRequest, NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse, type AccountContext } from '@/lib/auth/account'
import { memberMayOpen } from '@/lib/storage/file-access'
import { VIEW_URL_TTL_SECONDS } from '@/lib/storage/media-urls'
import { appStorage } from '@/lib/storage/provider'

export async function POST(req: NextRequest) {
  let ctx: AccountContext
  try {
    ctx = await getCurrentAccount()
  } catch (err) {
    return toErrorResponse(err)
  }

  let body: { bucket?: unknown; paths?: unknown; ttl?: unknown } | null
  try {
    body = await req.json()
  } catch {
    return new NextResponse('Invalid JSON', { status: 400 })
  }

  const { bucket, paths, ttl = 3600 } = body ?? {}
  if (typeof bucket !== 'string' || !bucket || !Array.isArray(paths) || paths.length === 0) {
    return new NextResponse('Missing bucket or paths', { status: 400 })
  }

  if (typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl < 1) {
    return new NextResponse('Invalid ttl', { status: 400 })
  }

  const allowed: string[] = []
  for (const p of new Set(paths)) {
    if (typeof p === 'string' && (await memberMayOpen(ctx, bucket, p))) allowed.push(p)
  }
  if (allowed.length === 0) return NextResponse.json({ urls: {} })

  const { data, error } = await appStorage()
    .from(bucket)
    .createSignedUrls(allowed, Math.min(ttl, VIEW_URL_TTL_SECONDS))
  if (error) {
    return new NextResponse(error.message, { status: 500 })
  }

  const urls: Record<string, string> = {}
  for (const row of data ?? []) {
    if (row.path && row.signedUrl) urls[row.path] = row.signedUrl
  }
  return NextResponse.json({ urls })
}
