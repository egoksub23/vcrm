// ============================================================
// Invitation email sent when the platform operator creates a new workspace
// and an admin email is specified. Sent via the platform sender (Resend).
// ============================================================
import { isResendConfigured, sendEmail } from './resend';

function e(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildPlatformAdminInviteEmail(args: {
  companyName: string;
  inviteeName?: string | null;
  url: string;
  expiresInDays: number;
}): { subject: string; html: string; text: string } {
  const greeting = args.inviteeName ? `Hi ${e(args.inviteeName)},` : 'Hi there,';
  const subject = `You're invited to manage ${args.companyName} on Halo`;

  const text = [
    `${greeting}`,
    '',
    `You've been invited to join ${args.companyName} as a Workspace Admin on Halo.`,
    '',
    `Accept the invite here: ${args.url}`,
    '',
    `This link expires in ${args.expiresInDays} day${args.expiresInDays === 1 ? '' : 's'}.`,
    '',
    'Tip: signing in with Google or Microsoft is the quickest way to get started — no password needed.',
    '',
    'If you didn\'t expect this invite, you can safely ignore this email.',
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${e(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">

  <!-- Outer wrapper -->
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%"
         style="background:#f4f4f7;padding:40px 16px;">
    <tr><td align="center">

      <!-- Card -->
      <table role="presentation" cellpadding="0" cellspacing="0" width="560"
             style="max-width:560px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.08);">

        <!-- Purple header band -->
        <tr>
          <td style="background:linear-gradient(135deg,#4f46e5 0%,#6d28d9 100%);padding:36px 40px 32px;text-align:center;">
            <!-- Logo mark -->
            <div style="display:inline-flex;align-items:center;justify-content:center;
                        width:48px;height:48px;background:rgba(255,255,255,.18);
                        border-radius:12px;margin-bottom:16px;">
              <span style="color:#ffffff;font-size:24px;line-height:1;">💬</span>
            </div>
            <h1 style="margin:0;color:#ffffff;font-size:22px;font-weight:700;line-height:1.3;">
              You're invited to Halo
            </h1>
            <p style="margin:8px 0 0;color:rgba(255,255,255,.8);font-size:14px;">
              Workspace Admin · ${e(args.companyName)}
            </p>
          </td>
        </tr>

        <!-- Body -->
        <tr>
          <td style="padding:36px 40px;">

            <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#374151;">
              ${greeting}
            </p>
            <p style="margin:0 0 28px;font-size:15px;line-height:1.6;color:#374151;">
              <strong>${e(args.companyName)}</strong> has set up a workspace on Halo —
              a customer communications platform. You've been given
              <strong>Admin</strong> access, so you can configure channels, invite
              teammates and manage conversations once you're in.
            </p>

            <!-- CTA button -->
            <table role="presentation" cellpadding="0" cellspacing="0" width="100%"
                   style="margin-bottom:32px;">
              <tr>
                <td align="center">
                  <a href="${e(args.url)}"
                     style="display:inline-block;background:#4f46e5;color:#ffffff;
                            text-decoration:none;padding:14px 32px;border-radius:8px;
                            font-size:15px;font-weight:600;letter-spacing:.01em;">
                    Accept invitation →
                  </a>
                </td>
              </tr>
            </table>

            <!-- SSO hint box -->
            <table role="presentation" cellpadding="0" cellspacing="0" width="100%"
                   style="background:#f0f0ff;border-radius:8px;margin-bottom:28px;">
              <tr>
                <td style="padding:16px 20px;">
                  <p style="margin:0;font-size:13px;line-height:1.6;color:#4338ca;font-weight:600;">
                    ✨ Quickest way in: Google or Microsoft SSO
                  </p>
                  <p style="margin:4px 0 0;font-size:13px;line-height:1.6;color:#4338ca;">
                    Click the button above, then choose <em>Continue with Google</em> or
                    <em>Continue with Microsoft</em>. No password required.
                  </p>
                </td>
              </tr>
            </table>

            <!-- Expiry note -->
            <p style="margin:0 0 8px;font-size:13px;color:#6b7280;line-height:1.5;">
              This invitation expires in
              <strong>${args.expiresInDays} day${args.expiresInDays === 1 ? '' : 's'}</strong>.
              If you don't act in time, ask the workspace owner to resend it.
            </p>
            <p style="margin:0;font-size:13px;color:#6b7280;line-height:1.5;">
              Didn't expect this? You can safely ignore this email — your account won't
              be created until you click the link above.
            </p>

          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="background:#f9fafb;padding:20px 40px;border-top:1px solid #e5e7eb;">
            <p style="margin:0;font-size:12px;color:#9ca3af;text-align:center;line-height:1.5;">
              Halo by Vircle &nbsp;·&nbsp;
              <a href="${e(args.url)}" style="color:#9ca3af;">View invite</a>
            </p>
          </td>
        </tr>

      </table>

    </td></tr>
  </table>

</body>
</html>`.trim();

  return { subject, html, text };
}

/** Returns true when the email was handed to the provider. Never throws. */
export async function sendPlatformAdminInviteEmail(args: {
  to: string;
  companyName: string;
  inviteeName?: string | null;
  url: string;
  expiresInDays: number;
}): Promise<boolean> {
  if (!isResendConfigured()) return false;
  try {
    const { subject, html, text } = buildPlatformAdminInviteEmail(args);
    await sendEmail({ to: args.to, subject, html, text });
    return true;
  } catch (err) {
    console.error('[platform-admin-invite-email] send failed:', err instanceof Error ? err.message : err);
    return false;
  }
}
