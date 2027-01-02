import { isResendConfigured, sendEmail } from "./resend";

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

interface LinkEmail {
  subject: string;
  html: string;
  text: string;
}

function linkEmail(m: { subject: string; intro: string; action: string; button: string; note: string; url: string }): LinkEmail {
  const text = [m.intro, "", m.url, "", m.note].join("\n");
  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:480px;margin:0 auto;color:#1a1a1a;">
      <p style="font-size:15px;line-height:1.5;">${escapeHtml(m.intro)} ${escapeHtml(m.action)}</p>
      <p style="margin:24px 0;">
        <a href="${escapeHtml(m.url)}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;padding:10px 20px;border-radius:6px;font-size:14px;font-weight:600;">${escapeHtml(m.button)}</a>
      </p>
      <p style="font-size:13px;color:#666;line-height:1.5;">${escapeHtml(m.note)}</p>
    </div>
  `.trim();
  return { subject: m.subject, html, text };
}

export function buildPasswordResetEmail(url: string): LinkEmail {
  return linkEmail({
    subject: "Reset your password",
    intro: "You requested a password reset.",
    action: "Click below to choose a new password:",
    button: "Reset password",
    note: "This link can be used once and expires after 1 hour. If you did not request this, you can safely ignore it.",
    url,
  });
}

/** Sign-up: the link opens the sign-in page, where the password finishes it. */
export function buildConfirmEmail(url: string): LinkEmail {
  return linkEmail({
    subject: "Confirm your email",
    intro: "An account was created on Halo with this email address.",
    action: "To confirm it is yours, open the link and sign in with the password you chose:",
    button: "Confirm and sign in",
    note: "This link can be used once and expires after 24 hours. If you did not create an account, you can safely ignore it.",
    url,
  });
}

/** Change of sign-in email: goes to the new address. */
export function buildChangeEmail(url: string): LinkEmail {
  return linkEmail({
    subject: "Confirm your new email",
    intro: "Someone asked to use this address to sign in to Halo.",
    action: "If it was you, open the link in the browser where you are signed in:",
    button: "Confirm new email",
    note: "This link can be used once and expires after 24 hours. If you did not ask for this, you can safely ignore it.",
    url,
  });
}

/** Goes to the old address once the change is made. */
export function buildEmailChangedNotice(newEmail: string): LinkEmail {
  const lines = [
    `Your Halo sign-in email was changed to ${newEmail}. This address no longer signs in.`,
    "If you did not do this, tell your workspace administrator straight away.",
  ];
  return {
    subject: "Your sign-in email was changed",
    html: lines.map((l) => `<p style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a;">${escapeHtml(l)}</p>`).join(""),
    text: lines.join("\n\n"),
  };
}

/** Returns true when the email was handed to the provider. Never throws. */
export async function sendPasswordResetEmail(args: {
  to: string;
  url: string;
}): Promise<boolean> {
  if (!isResendConfigured()) return false;
  try {
    const { subject, html, text } = buildPasswordResetEmail(args.url);
    await sendEmail({ to: args.to, subject, html, text });
    return true;
  } catch (err) {
    console.error(
      "[password-reset-email] send failed:",
      err instanceof Error ? err.message : err,
    );
    return false;
  }
}
