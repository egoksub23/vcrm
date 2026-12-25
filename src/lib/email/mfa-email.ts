/**
 * Email templates for MFA security events.
 * Uses the Resend client already configured for the app.
 */

import { sendEmail, isResendConfigured } from "@/lib/email/resend";

export async function sendOtpEmail(args: {
  to: string;
  code: string;
  expiryMinutes?: number;
  fromName?: string;
}): Promise<void> {
  if (!isResendConfigured()) return;

  const expiry = args.expiryMinutes ?? 10;
  const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family:sans-serif;background:#f5f5f5;padding:32px 0;margin:0">
  <div style="max-width:480px;margin:0 auto;background:#fff;border-radius:8px;overflow:hidden">
    <div style="background:#1a1a2e;padding:24px 32px">
      <p style="color:#fff;font-size:20px;font-weight:600;margin:0">Halo by Vircle</p>
    </div>
    <div style="padding:32px">
      <h1 style="font-size:22px;color:#111;margin:0 0 8px">Your sign-in code</h1>
      <p style="color:#555;margin:0 0 24px">Use the code below to complete your sign-in. It expires in ${expiry} minutes.</p>
      <div style="background:#f0f4ff;border-radius:8px;padding:20px 32px;text-align:center;margin:0 0 24px">
        <span style="font-size:36px;font-weight:700;letter-spacing:8px;color:#2d3cf5;font-family:monospace">${args.code}</span>
      </div>
      <p style="color:#888;font-size:13px;margin:0">If you did not try to sign in, you can safely ignore this email.</p>
    </div>
  </div>
</body>
</html>`;

  const text = `Your Halo sign-in code is: ${args.code}\n\nThis code expires in ${expiry} minutes.\n\nIf you did not try to sign in, ignore this email.`;

  await sendEmail({
    to: args.to,
    subject: `${args.code} — Your Halo sign-in code`,
    html,
    text,
    fromName: args.fromName,
  });
}

export async function sendSecurityAlertEmail(args: {
  to: string;
  event: "new_device" | "password_changed" | "totp_added" | "totp_removed" | "admin_reset";
  fromName?: string;
  thisWasntMeUrl?: string;
}): Promise<void> {
  if (!isResendConfigured()) return;

  const messages: Record<typeof args.event, { subject: string; body: string }> = {
    new_device: {
      subject: "New sign-in to your Halo account",
      body: "We noticed a sign-in to your Halo account from a new device.",
    },
    password_changed: {
      subject: "Your Halo password was changed",
      body: "Your Halo account password was just changed.",
    },
    totp_added: {
      subject: "Authenticator app added to your Halo account",
      body: "An authenticator app was just added to your Halo account.",
    },
    totp_removed: {
      subject: "Authenticator app removed from your Halo account",
      body: "An authenticator app was removed from your Halo account.",
    },
    admin_reset: {
      subject: "Your Halo two-step verification was reset",
      body: "An administrator reset your two-step verification. You will receive a code by email on your next sign-in.",
    },
  };

  const { subject, body } = messages[args.event];
  const wasntMeSection = args.thisWasntMeUrl
    ? `<div style="margin:24px 0">
        <a href="${args.thisWasntMeUrl}" style="display:inline-block;background:#ef4444;color:#fff;text-decoration:none;padding:10px 20px;border-radius:6px;font-weight:600;font-size:14px">This wasn't me — secure my account</a>
      </div>`
    : "";
  const wasntMeText = args.thisWasntMeUrl
    ? `\n\nIf this wasn't you, secure your account: ${args.thisWasntMeUrl}`
    : "";

  const html = `
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"></head>
<body style="font-family:sans-serif;background:#f5f5f5;padding:32px 0;margin:0">
  <div style="max-width:480px;margin:0 auto;background:#fff;border-radius:8px;overflow:hidden">
    <div style="background:#1a1a2e;padding:24px 32px">
      <p style="color:#fff;font-size:20px;font-weight:600;margin:0">Halo by Vircle</p>
    </div>
    <div style="padding:32px">
      <h1 style="font-size:20px;color:#111;margin:0 0 12px">${subject}</h1>
      <p style="color:#555;margin:0 0 16px">${body}</p>
      ${wasntMeSection}
      <p style="color:#888;font-size:13px;margin:0">If you did this yourself, no action is needed.</p>
    </div>
  </div>
</body>
</html>`;

  await sendEmail({
    to: args.to,
    subject,
    html,
    text: `${body}${wasntMeText}\n\nIf you did this yourself, no action is needed.`,
    fromName: args.fromName,
  });
}
