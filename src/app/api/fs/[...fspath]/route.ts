// GET /api/fs/<bucket>/<path…>
// Serves files written by the filesystem storage provider (STORAGE_PROVIDER=filesystem).
// Path is validated against STORAGE_FILEPATH to prevent directory traversal.
// Private buckets (not in PUBLIC_BUCKETS) require an authenticated session.

import { NextResponse } from 'next/server'
import { promises as fsPromises } from 'fs'
import path from 'path'
import { auth } from '@/auth'

const PUBLIC_BUCKETS = new Set(['avatars', 'post-media', 'share'])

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
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  amr: 'audio/amr',
  opus: 'audio/ogg',
  ogg: 'audio/ogg',
  webm: 'audio/webm',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  json: 'application/json',
  txt: 'text/plain',
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ fspath: string[] }> },
) {
  const base = (process.env.STORAGE_FILEPATH ?? '/app/storage').replace(/\/$/, '')
  const segments = (await params).fspath
  if (!segments || segments.length < 2) {
    return new NextResponse('Not found', { status: 404 })
  }

  const bucket = segments[0]
  if (!PUBLIC_BUCKETS.has(bucket)) {
    const session = await auth()
    // Image paths skip the proxy, so a sign-in still owing its second step is stopped here.
    if (!session?.user?.id || session.user.mfaPending) {
      return new NextResponse('Unauthorized', { status: 401 })
    }
  }

  const joined = segments.join('/')
  const resolved = path.resolve(base, joined)

  // Guard against path traversal — resolved must stay inside base
  if (!resolved.startsWith(base + path.sep) && resolved !== base) {
    return new NextResponse('Forbidden', { status: 403 })
  }

  try {
    const buf = await fsPromises.readFile(resolved)
    const ext = resolved.split('.').pop()?.toLowerCase() ?? ''
    const ct = MIME[ext] ?? 'application/octet-stream'
    return new NextResponse(buf, {
      headers: {
        'Content-Type': ct,
        'Cache-Control': 'private, max-age=3600',
      },
    })
  } catch {
    return new NextResponse('Not found', { status: 404 })
  }
}
