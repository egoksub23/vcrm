import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { applyEmailChange, requestEmailChange } from '@/lib/auth/tokens'
import { buildChangeEmail, buildEmailChangedNotice } from '@/lib/email/password-reset-email'
import { sendWorkspaceEmail } from '@/lib/email/workspace-mail'
import { getBaseUrl } from '@/lib/net/base-url'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Ask for a new sign-in email. The current one stays until the link mailed to the new address is used (POST below).
export async function PATCH(request: Request) {
  try {
    const ctx = await getCurrentAccount()
    const body = (await request.json().catch(() => null)) as { email?: unknown } | null
    const newEmail = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
    if (!EMAIL_RE.test(newEmail)) {
      return NextResponse.json({ error: 'Invalid email address' }, { status: 400 })
    }

    for (const key of [`email-change:${ctx.userId}`, `email-change-to:${newEmail}`]) {
      const limit = checkRateLimit(key, RATE_LIMITS.emailChange)
      if (!limit.success) return rateLimitResponse(limit)
    }

    const change = await requestEmailChange(ctx.userId, newEmail)
    if (change.status === 'unchanged') return NextResponse.json({ pending: false })
    // Another login uses it: answer as if the link went out, so as not to tell.
    if (change.status === 'taken') return NextResponse.json({ pending: true })

    const url = `${getBaseUrl(request)}/confirm-email?${new URLSearchParams({ token: change.token })}`
    const result = await sendWorkspaceEmail(ctx.accountId, { to: newEmail, ...buildChangeEmail(url) })
    if (result.status !== 'sent') {
      console.warn('[PATCH /api/account/me/email] link not sent:', result.detail)
      return NextResponse.json(
        { error: 'We could not send the confirmation email. Try again later, or ask your administrator.', code: 'email_not_sent' },
        { status: 503 },
      )
    }
    return NextResponse.json({ pending: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

// Make the change, with the token from that link. Only the login that asked can use it: a mail scanner, or someone the link was sent to by
// mistake, cannot put this address on another person's login.
export async function POST(request: Request) {
  try {
    const ctx = await getCurrentAccount()
    const body = (await request.json().catch(() => null)) as { token?: unknown } | null
    const change = typeof body?.token === 'string' ? await applyEmailChange(ctx.userId, body.token) : null
    if (!change) {
      return NextResponse.json({ error: 'This link has expired or cannot be used', code: 'link_invalid' }, { status: 400 })
    }

    if (change.oldEmail) {
      const result = await sendWorkspaceEmail(ctx.accountId, { to: change.oldEmail, ...buildEmailChangedNotice(change.newEmail) })
      if (result.status !== 'sent') console.warn('[POST /api/account/me/email] old address not told:', result.detail)
    }
    return NextResponse.json({ email: change.newEmail })
  } catch (err) {
    return toErrorResponse(err)
  }
}
