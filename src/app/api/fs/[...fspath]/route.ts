// GET /api/fs/<bucket>/<path…>
// Serves files written by the filesystem storage provider (STORAGE_PROVIDER=filesystem).
//
// A file opens in one of three ways, and in no other:
//   1. a signed link (?exp=&sig=, see lib/storage/file-link): no login, until it expires
//   2. an open bucket (profile pictures)
//   3. a signed-in person whose current workspace owns the file (lib/storage/file-access)

import { NextResponse } from 'next/server'
import { promises as fsPromises } from 'fs'
import path from 'path'
import { ForbiddenError, UnauthorizedError, getCurrentAccount } from '@/lib/auth/account'
import { OPEN_BUCKETS, memberMayOpen } from '@/lib/storage/file-access'
import { isSafeObjectPath, isSignedRequest, signedSecondsLeft } from '@/lib/storage/file-link'
import { serveFile, webmContentType } from '@/lib/storage/serve-file'

/** How long a browser may keep the bytes; never longer than the link that opened them. */
const MAX_AGE_SECONDS = 3600

const MIME: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  mp4: 'video/mp4',
  '3gp': 'video/3gpp',
  mov: 'video/quicktime',
  m4v: 'video/mp4',
  wav: 'audio/wav',
  weba: 'audio/webm',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  amr: 'audio/amr',
  opus: 'audio/ogg',
  ogg: 'audio/ogg',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  json: 'application/json',
  txt: 'text/plain',
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ fspath: string[] }> },
) {
  const base = path.resolve(process.env.STORAGE_FILEPATH ?? '/app/storage')
  const segments = (await params).fspath
  if (!segments || segments.length < 2) {
    return new NextResponse('Not found', { status: 404 })
  }

  const [bucket, ...rest] = segments
  // Checked before anything else: a `..` must not turn an open bucket into a way into a private one.
  if (!isSafeObjectPath(bucket, rest)) {
    return new NextResponse('Forbidden', { status: 403 })
  }
  const objectPath = rest.join('/')

  let maxAge = MAX_AGE_SECONDS
  const query = new URL(request.url).searchParams
  if (isSignedRequest(query)) {
    const left = signedSecondsLeft(bucket, objectPath, query)
    if (left === null) return new NextResponse('This link has expired or is not valid', { status: 403 })
    maxAge = Math.min(maxAge, left)
  } else if (!OPEN_BUCKETS.has(bucket)) {
    try {
      const ctx = await getCurrentAccount()
      if (!(await memberMayOpen(ctx, bucket, objectPath))) {
        return new NextResponse('Forbidden', { status: 403 })
      }
    } catch (err) {
      if (err instanceof UnauthorizedError || err instanceof ForbiddenError) {
        return new NextResponse(err.message, { status: err.status })
      }
      throw err
    }
  }

  const resolved = path.resolve(base, bucket, ...rest)

  // Second guard against path traversal — resolved must stay inside base
  if (!resolved.startsWith(base + path.sep) && resolved !== base) {
    return new NextResponse('Forbidden', { status: 403 })
  }

  try {
    const stat = await fsPromises.stat(resolved)
    if (!stat.isFile()) return new NextResponse('Not found', { status: 404 })
    const ext = resolved.split('.').pop()?.toLowerCase() ?? ''
    const ct = ext === 'webm' ? await webmContentType(resolved) : (MIME[ext] ?? 'application/octet-stream')
    return serveFile(request, resolved, stat.size, {
      'Content-Type': ct,
      'Cache-Control': `private, max-age=${maxAge}`,
    })
  } catch {
    return new NextResponse('Not found', { status: 404 })
  }
}
