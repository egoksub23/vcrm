// ============================================================
// Signed links to files on our own disk (STORAGE_PROVIDER=filesystem).
//
//   /api/fs/<bucket>/<path>?exp=<unix seconds>&sig=<HMAC-SHA256, base64url>
//
// The signature covers the bucket, the path and the expiry, so a link opens one
// file until one moment and nothing in it can be changed. It is a bearer
// credential: the route asks for no login (Meta and widget visitors have none),
// so whoever makes a link must first check the file may be handed out.
//
// Secret: STORAGE_SIGNING_SECRET, or AUTH_SECRET when that is not set. With
// neither, no link is made and none is accepted. Changing it ends open links.
// ============================================================

import { createHmac, timingSafeEqual } from 'node:crypto'

const LABEL = 'halo-file-link:v1:'

const signingSecret = () => process.env.STORAGE_SIGNING_SECRET || process.env.AUTH_SECRET || ''

const mac = (secret: string, bucket: string, path: string, exp: number) =>
  createHmac('sha256', secret).update(LABEL + JSON.stringify([bucket, path, exp])).digest()

/** True for a bucket name and an object path that stay where they say: no empty, `.` or `..` part, no slash or null byte hidden in one. */
export function isSafeObjectPath(bucket: string, segments: readonly string[]): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(bucket) &&
    segments.length > 0 &&
    segments.every((s) => s !== '' && s !== '.' && s !== '..' && !/[/\\\0]/.test(s))
  )
}

/** The `exp=…&sig=…` that opens this file for `ttlSeconds`. Throws when no secret is set or the request makes no sense. */
export function signFileQuery(bucket: string, path: string, ttlSeconds: number): string {
  const secret = signingSecret()
  if (!secret) throw new Error('Set STORAGE_SIGNING_SECRET (or AUTH_SECRET) to make file links')
  if (!isSafeObjectPath(bucket, path.split('/'))) throw new Error('Invalid path')
  if (!Number.isFinite(ttlSeconds) || ttlSeconds < 1) throw new Error('A file link needs a lifetime')
  const exp = Math.floor(Date.now() / 1000) + Math.floor(ttlSeconds)
  return `exp=${exp}&sig=${mac(secret, bucket, path, exp).toString('base64url')}`
}

/** True when the address claims to be a signed link, whole or not. */
export function isSignedRequest(query: URLSearchParams): boolean {
  return query.has('sig') || query.has('exp')
}

/** How many seconds the link still has, or null when it is expired, altered or not one of ours. */
export function signedSecondsLeft(bucket: string, path: string, query: URLSearchParams): number | null {
  const secret = signingSecret()
  const rawExp = query.get('exp') ?? ''
  if (!secret || !/^\d{1,12}$/.test(rawExp)) return null
  const exp = Number(rawExp)
  const given = Buffer.from(query.get('sig') ?? '', 'base64url')
  const expected = mac(secret, bucket, path, exp)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  const left = exp - Math.floor(Date.now() / 1000)
  return left > 0 ? left : null
}
