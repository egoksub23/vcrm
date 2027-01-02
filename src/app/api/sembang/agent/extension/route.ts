// GET /api/sembang/agent/extension — the Claude Desktop extension, built for this site. Holds no key.
import JSZip from 'jszip'
import { NextResponse } from 'next/server'

import { requireCapability, toErrorResponse } from '@/lib/auth/account'
import { extensionManifest, extensionServer } from '@/lib/sembang/desktop-extension'

export async function GET(request: Request) {
  try {
    await requireCapability('menu.sembang')
    // The configured address, never one taken from request headers when it is set: the extension sends the key there.
    const site = (process.env.NEXT_PUBLIC_SITE_URL?.trim() || new URL(request.url).origin).replace(/\/+$/, '')
    const zip = new JSZip()
    zip.file('manifest.json', JSON.stringify(extensionManifest(), null, 2))
    zip.file('server/index.js', extensionServer(`${site}/api/sembang/agent/mcp`))
    const file = await zip.generateAsync({ type: 'uint8array' })
    return new NextResponse(file as BodyInit, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="halo-sembang.mcpb"',
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
