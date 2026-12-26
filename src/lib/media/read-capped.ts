import { MEDIA_MAX_BYTES } from '@/lib/storage/upload-media'

/**
 * Read a file response, stopping as soon as it passes the size limit, so a
 * huge file is never held in memory. `what` names the file in the error text.
 */
export async function readCapped(
  res: Response,
  what: string,
  maxBytes: number = MEDIA_MAX_BYTES,
): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined)
    throw new Error(`${what} is over the size limit`)
  }

  const reader = res.body?.getReader()
  if (!reader) throw new Error(`${what} has no body`)
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new Error(`${what} is over the size limit`)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}
