// Sends a stored file as a stream, honouring Range requests so video and audio can seek
// (and play at all on Safari) without loading the whole file into memory.

import { createReadStream, promises as fsPromises, type ReadStream } from 'node:fs'

export type ByteRange = { start: number; end: number }

/** `null` = send the whole file (no header, or one we don't support); 'unsatisfiable' = 416. */
export function parseRange(header: string | null, size: number): ByteRange | 'unsatisfiable' | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '')
  if (!match || (match[1] === '' && match[2] === '')) return null
  if (match[1] === '') {
    const suffix = Number(match[2])
    if (suffix === 0 || size === 0) return 'unsatisfiable'
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(match[1])
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
  if (match[2] !== '' && Number(match[2]) < start) return null
  if (start >= size) return 'unsatisfiable'
  return { start, end }
}

/** A .webm can be a voice note or a video; the codec ids near the start of the file say which. */
export async function webmContentType(file: string): Promise<'video/webm' | 'audio/webm'> {
  const handle = await fsPromises.open(file, 'r')
  try {
    const head = Buffer.alloc(64 * 1024)
    const { bytesRead } = await handle.read(head, 0, head.length, 0)
    const text = head.subarray(0, bytesRead).toString('latin1')
    return /V_(VP8|VP9|AV1|MPEG)/.test(text) ? 'video/webm' : 'audio/webm'
  } finally {
    await handle.close()
  }
}

// The file is opened on first read, so a response nobody consumes holds no descriptor.
function streamFile(file: string, range: ByteRange): ReadableStream<Uint8Array> {
  let source: ReadStream | undefined
  let chunks: AsyncIterator<Buffer> | undefined
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!chunks) {
        source = createReadStream(file, range)
        chunks = source[Symbol.asyncIterator]()
      }
      const { value, done } = await chunks.next()
      if (done) controller.close()
      else controller.enqueue(new Uint8Array(value))
    },
    cancel() {
      source?.destroy()
    },
  })
}

export function serveFile(
  request: Request,
  file: string,
  size: number,
  headers: Record<string, string>,
): Response {
  const base = { ...headers, 'Accept-Ranges': 'bytes' }
  const range = parseRange(request.headers.get('range'), size)
  if (range === 'unsatisfiable') {
    return new Response(null, { status: 416, headers: { ...base, 'Content-Range': `bytes */${size}` } })
  }

  const slice = range ?? { start: 0, end: size - 1 }
  const length = slice.end - slice.start + 1
  const body = request.method === 'HEAD' || length === 0 ? null : streamFile(file, slice)
  return new Response(body, {
    status: range ? 206 : 200,
    headers: {
      ...base,
      'Content-Length': String(length),
      ...(range ? { 'Content-Range': `bytes ${slice.start}-${slice.end}/${size}` } : {}),
    },
  })
}
