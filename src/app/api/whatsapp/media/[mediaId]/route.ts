import { NextResponse } from 'next/server'
import { getCurrentAccount, UnauthorizedError } from '@/lib/auth/account'
import { getMediaUrl, downloadMedia } from '@/lib/whatsapp/meta-api'
import { withAnyNumberToken } from '@/lib/whatsapp/numbers'

export async function GET(
  request: Request,
  { params }: { params: Promise<{ mediaId: string }> }
) {
  try {
    const { mediaId } = await params

    if (!mediaId) {
      return NextResponse.json(
        { error: 'Media ID is required' },
        { status: 400 }
      )
    }

    let ctx: Awaited<ReturnType<typeof getCurrentAccount>>
    try {
      ctx = await getCurrentAccount()
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
      }
      return NextResponse.json(
        { error: 'Your profile is not linked to an account.' },
        { status: 403 },
      )
    }
    const { accountId, supabase } = ctx

    // Meta serves a media id only to the number that received it.
    const media = await withAnyNumberToken(supabase, accountId, async (accessToken) => {
      const mediaInfo = await getMediaUrl({ mediaId, accessToken })
      const file = await downloadMedia({ downloadUrl: mediaInfo.url, accessToken })
      return { ...file, mimeType: mediaInfo.mimeType }
    })

    if (!media) {
      return NextResponse.json(
        { error: 'WhatsApp not configured' },
        { status: 400 }
      )
    }

    return new Response(new Uint8Array(media.buffer), {
      status: 200,
      headers: {
        'Content-Type': media.contentType || media.mimeType || 'application/octet-stream',
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (error) {
    console.error('Error in WhatsApp media GET:', error)
    return NextResponse.json(
      { error: 'Failed to fetch media' },
      { status: 500 }
    )
  }
}
