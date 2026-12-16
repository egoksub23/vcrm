import { technicalOfDetail } from './send-reason';
import { realWorkspaceMailDeps, sendWorkspaceEmail, type WorkspaceMailDeps } from './workspace-mail';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ROLE_LABEL: Record<string, string> = {
  admin: 'admin',
  agent: 'agent',
  viewer: 'viewer',
};

// Google "G" logo as inline SVG (base64) — no external fetch needed in email clients
const GOOGLE_LOGO_B64 =
  'PHN2ZyB3aWR0aD0iMTgiIGhlaWdodD0iMTgiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PGcgZmlsbD0ibm9uZSIgZmlsbC1ydWxlPSJldmVub2RkIj48cGF0aCBkPSJNMTcuNiA5LjJsLS4xLTEuOEg5djMuNGg0LjhDMTMuNiAxMiAxMyAxMyAxMiAxMy42djIuMmgzYTguOCA4LjggMCAwIDAgMi42LTYuNnoiIGZpbGw9IiM0Mjg1RjQiIGZpbGwtcnVsZT0ibm9uemVybyIvPjxwYXRoIGQ9Ik05IDE4YzIuNCAwIDQuNS0uOCA2LTIuMmwtMy0yLjJhNS40IDUuNCAwIDAgMS04LTIuOUgxVjEzYTkgOSAwIDAgMCA4IDV6IiBmaWxsPSIjMzRBODUzIiBmaWxsLXJ1bGU9Im5vbnplcm8iLz48cGF0aCBkPSJNNCAxMC43YTUuNCA1LjQgMCAwIDEgMC0zLjRWNUgxYTkgOSAwIDAgMCAwIDhsMy0yLjN6IiBmaWxsPSIjRkJCQzA1IiBmaWxsLXJ1bGU9Im5vbnplcm8iLz48cGF0aCBkPSJNOSAzLjZjMS4zIDAgMi41LjQgMy40IDEuM0wxNSAyLjNBOSA5IDAgMCAwIDEgNWwzIDIuNGE1LjQgNS40IDAgMCAxIDUtMy44eiIgZmlsbD0iI0VBNDMzNSIgZmlsbC1ydWxlPSJub256ZXJvIi8+PHBhdGggZD0iTTAgMGgxOHYxOEgweiIvPjwvZz48L3N2Zz4=';

// Microsoft four-square logo as inline SVG (base64)
const MICROSOFT_LOGO_B64 =
  'PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxOCIgaGVpZ2h0PSIxOCI+PHJlY3QgeD0iMSIgeT0iMSIgd2lkdGg9IjciIGhlaWdodD0iNyIgZmlsbD0iI0YyNTAyMiIvPjxyZWN0IHg9IjEwIiB5PSIxIiB3aWR0aD0iNyIgaGVpZ2h0PSI3IiBmaWxsPSIjN0ZCQTAwIi8+PHJlY3QgeD0iMSIgeT0iMTAiIHdpZHRoPSI3IiBoZWlnaHQ9IjciIGZpbGw9IiMwMEEzRUUiLz48cmVjdCB4PSIxMCIgeT0iMTAiIHdpZHRoPSI3IiBoZWlnaHQ9IjciIGZpbGw9IiNGRkI5MDAiLz48L3N2Zz4=';

function buildInvitationEmail(args: {
  accountName: string;
  role: string;
  url: string;
  expiresInDays: number;
}): { subject: string; html: string; text: string } {
  const roleLabel = ROLE_LABEL[args.role] ?? args.role;
  const name = escapeHtml(args.accountName);
  const role = escapeHtml(roleLabel);
  const url = escapeHtml(args.url);
  const expiry = `${args.expiresInDays} day${args.expiresInDays === 1 ? '' : 's'}`;

  const subject = `You've been invited to join ${args.accountName}`;

  const text = [
    `You've been invited to join ${args.accountName} as ${roleLabel}.`,
    '',
    `Accept the invite: ${args.url}`,
    '',
    `This link expires in ${expiry}.`,
    '',
    'Sign in with your Google or Microsoft work account on that page to be placed into the workspace automatically.',
  ].join('\n');

  const ssoButtonStyle =
    'display:inline-block;background:#ffffff;border:1.5px solid #d1d5db;color:#374151;text-decoration:none;padding:11px 18px;border-radius:8px;font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:13px;font-weight:500;';

  const html = `
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html>
<body style="margin:0;padding:0;background:#f3f4f8;">
<table width="100%" cellpadding="0" cellspacing="0" bgcolor="#f3f4f8">
  <tr><td align="center" style="padding:40px 16px;">

    <table width="560" cellpadding="0" cellspacing="0" bgcolor="#ffffff" style="border-radius:12px;overflow:hidden;box-shadow:0 2px 16px rgba(0,0,0,0.08);">

      <!-- Header -->
      <tr>
        <td align="center" bgcolor="#6366f1" style="padding:32px 48px 28px;">
          <p style="margin:0;font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:24px;font-weight:700;color:#ffffff;letter-spacing:-0.5px;">Halo</p>
          <p style="margin:6px 0 0;font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:12px;color:rgba(255,255,255,0.7);text-transform:uppercase;letter-spacing:1px;">Workspace Invitation</p>
        </td>
      </tr>

      <!-- Body -->
      <tr>
        <td style="padding:40px 48px 8px;">
          <p style="margin:0 0 8px;font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:22px;font-weight:700;color:#111827;line-height:1.3;">
            You're invited to join ${name}
          </p>
          <p style="margin:0 0 32px;font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:15px;color:#6b7280;line-height:1.6;">
            You've been invited as a <strong style="color:#374151;">${role}</strong>. Click the button below to accept your invitation and get started.
          </p>

          <!-- Primary CTA -->
          <table width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td align="center" style="padding-bottom:32px;">
                <a href="${url}" style="display:inline-block;background:#6366f1;color:#ffffff;text-decoration:none;padding:14px 40px;border-radius:8px;font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:15px;font-weight:600;letter-spacing:0.1px;">
                  Accept Invitation
                </a>
              </td>
            </tr>
          </table>

          <!-- Divider with label -->
          <table width="100%" cellpadding="0" cellspacing="0">
            <tr>
              <td width="44%" style="border-top:1px solid #e5e7eb;"></td>
              <td align="center" style="padding:0 12px;white-space:nowrap;font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:12px;color:#9ca3af;">or sign in with</td>
              <td width="44%" style="border-top:1px solid #e5e7eb;"></td>
            </tr>
          </table>

          <!-- SSO buttons -->
          <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:20px;">
            <tr>
              <td width="49%" align="center">
                <a href="${url}" style="${ssoButtonStyle}">
                  <img src="data:image/svg+xml;base64,${GOOGLE_LOGO_B64}" width="18" height="18" alt="Google" style="vertical-align:middle;margin-right:8px;">
                  <span style="vertical-align:middle;">Google</span>
                </a>
              </td>
              <td width="2%"></td>
              <td width="49%" align="center">
                <a href="${url}" style="${ssoButtonStyle}">
                  <img src="data:image/svg+xml;base64,${MICROSOFT_LOGO_B64}" width="18" height="18" alt="Microsoft" style="vertical-align:middle;margin-right:8px;">
                  <span style="vertical-align:middle;">Microsoft</span>
                </a>
              </td>
            </tr>
          </table>
        </td>
      </tr>

      <!-- Footer -->
      <tr>
        <td style="padding:28px 48px 36px;">
          <p style="margin:0;font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:12px;color:#9ca3af;line-height:1.6;">
            This invitation expires in <strong>${expiry}</strong>. If you weren't expecting this email, you can safely ignore it.
          </p>
          <p style="margin:8px 0 0;font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:11px;color:#d1d5db;word-break:break-all;">
            ${url}
          </p>
        </td>
      </tr>

    </table>
  </td></tr>
</table>
</body>
</html>
  `.trim();

  return { subject, html, text };
}

/**
 * Sends the invite email as the workspace, by the shared workspace sender (lib/email/workspace-mail.ts): through the workspace's own connected mailbox
 * (Settings > Channels > Email or Gmail) when it has one that can send, from that mailbox's address under the workspace's name; otherwise through the
 * platform sender (Resend). Whether the mailbox is also used for the customer care inbox is not asked: a mailbox switched off as an inbox still sends
 * this; only the master pause ("Pause this mailbox completely") stops it.
 *
 * Returns `false` (never throws) when NO way of sending is usable (no mailbox that can send and no platform sender): the caller falls back to the
 * "share the link yourself" flow rather than failing invite creation over an optional feature. Throws if a way IS usable but the send itself fails,
 * so the caller can tell "no mail sender set up" apart from "sender set up but broken right now".
 */
export async function sendInvitationEmail(
  args: {
    to: string;
    accountId: string;
    accountName: string;
    role: string;
    url: string;
    expiresInDays: number;
  },
  deps: WorkspaceMailDeps = realWorkspaceMailDeps,
): Promise<boolean> {
  const { subject, html, text } = buildInvitationEmail(args);
  const result = await sendWorkspaceEmail(args.accountId, { to: args.to, subject, html, text }, deps);
  if (result.status === 'sent') return true;
  if (result.via === 'none') return false;
  throw new Error(technicalOfDetail(result.detail) || result.detail || 'Failed to send email');
}
