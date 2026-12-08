// ============================================================
// "Your workspace is ready, set your password" email, sent by the
// platform operator console when it creates a customer workspace.
// Always via the platform sender (Resend) — the workspace has just been
// created and cannot have a connected mailbox yet.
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

export function buildTenantWelcomeEmail(args: {
  companyName: string;
  ownerName: string | null;
  url: string;
}): { subject: string; html: string; text: string } {
  const firstName = args.ownerName?.split(' ')[0] ?? null;
  const greeting = firstName ? `Hi ${e(firstName)},` : 'Hello,';
  const subject = `Your ${args.companyName} workspace is ready on Halo`;

  const text = [
    `${greeting}`,
    '',
    `Your workspace for ${args.companyName} is live on Halo. Set a password to sign in:`,
    '',
    args.url,
    '',
    'This link works once and expires shortly. If it has expired, use "Forgot password" on the sign-in page.',
    '',
    'Tip: once you\'ve set your password, you can also enable Google or Microsoft SSO under Settings → Security.',
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${e(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">

  <table role="presentation" cellpadding="0" cellspacing="0" width="100%"
         style="background:#f4f4f7;padding:40px 16px;">
    <tr><td align="center">

      <table role="presentation" cellpadding="0" cellspacing="0" width="560"
             style="max-width:560px;width:100%;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.08);">

        <!-- Header -->
        <tr>
          <td style="background:linear-gradient(135deg,#4f46e5 0%,#6d28d9 100%);padding:36px 40px 32px;text-align:center;">
            <div style="display:inline-flex;align-items:center;justify-content:center;
                        width:48px;height:48px;background:rgba(255,255,255,.18);
                        border-radius:12px;margin-bottom:16px;">
              <span style="color:#ffffff;font-size:24px;line-height:1;">💬</span>
            </div>
            <h1 style="margin:0;color:#ffffff;font-size:22px;font-weight:700;line-height:1.3;">
              Your workspace is ready
            </h1>
            <p style="margin:8px 0 0;color:rgba(255,255,255,.8);font-size:14px;">
              ${e(args.companyName)} · Halo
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
              Your Halo workspace for <strong>${e(args.companyName)}</strong> is live.
              You're the workspace owner — set your password below to sign in and get started.
            </p>

            <!-- CTA -->
            <table role="presentation" cellpadding="0" cellspacing="0" width="100%"
                   style="margin-bottom:32px;">
              <tr>
                <td align="center">
                  <a href="${e(args.url)}"
                     style="display:inline-block;background:#4f46e5;color:#ffffff;
                            text-decoration:none;padding:14px 32px;border-radius:8px;
                            font-size:15px;font-weight:600;letter-spacing:.01em;">
                    Set your password →
                  </a>
                </td>
              </tr>
            </table>

            <!-- What's next -->
            <table role="presentation" cellpadding="0" cellspacing="0" width="100%"
                   style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;margin-bottom:28px;">
              <tr>
                <td style="padding:20px;">
                  <p style="margin:0 0 12px;font-size:13px;font-weight:600;color:#374151;">
                    What to do after you sign in
                  </p>
                  <table role="presentation" cellpadding="0" cellspacing="0">
                    <tr>
                      <td style="padding:4px 0;vertical-align:top;font-size:20px;line-height:1.4;padding-right:10px;">📱</td>
                      <td style="padding:4px 0;font-size:13px;color:#6b7280;line-height:1.5;">
                        <strong style="color:#374151;">Connect a channel</strong> — WhatsApp, web chat, Instagram, and more
                      </td>
                    </tr>
                    <tr>
                      <td style="padding:4px 0;vertical-align:top;font-size:20px;line-height:1.4;padding-right:10px;">👥</td>
                      <td style="padding:4px 0;font-size:13px;color:#6b7280;line-height:1.5;">
                        <strong style="color:#374151;">Invite your team</strong> — add agents and assign roles
                      </td>
                    </tr>
                    <tr>
                      <td style="padding:4px 0;vertical-align:top;font-size:20px;line-height:1.4;padding-right:10px;">⚡</td>
                      <td style="padding:4px 0;font-size:13px;color:#6b7280;line-height:1.5;">
                        <strong style="color:#374151;">Set up automation</strong> — routing rules, auto-replies, and SLAs
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
            </table>

            <p style="margin:0 0 8px;font-size:13px;color:#6b7280;line-height:1.5;">
              The password link above works <strong>once</strong> and expires shortly.
              If it's expired, click <em>Forgot password</em> on the sign-in page.
            </p>

          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="background:#f9fafb;padding:20px 40px;border-top:1px solid #e5e7eb;">
            <p style="margin:0;font-size:12px;color:#9ca3af;text-align:center;line-height:1.5;">
              Halo by Vircle &nbsp;·&nbsp;
              <a href="${e(args.url)}" style="color:#9ca3af;">Set password</a>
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
export async function sendTenantWelcomeEmail(args: {
  to: string;
  companyName: string;
  ownerName: string | null;
  url: string;
}): Promise<boolean> {
  if (!isResendConfigured()) return false;
  try {
    const { subject, html, text } = buildTenantWelcomeEmail(args);
    await sendEmail({ to: args.to, subject, html, text });
    return true;
  } catch (err) {
    console.error('[tenant-welcome-email] send failed:', err instanceof Error ? err.message : err);
    return false;
  }
}
