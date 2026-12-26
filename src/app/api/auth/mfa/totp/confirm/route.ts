import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getPool } from "@/lib/postgres/client";
import { decryptSecret, verifyTotp } from "@/lib/mfa/totp";
import { sendSecurityAlertEmail } from "@/lib/email/mfa-email";

/** POST — confirm a TOTP setup by verifying the first code from the app. */
export async function POST(request: Request) {
  const session = await auth();
  // Not while the second step is still owed: a password alone must not be able to change it.
  if (!session?.user?.id || !session.user.email || session.user.mfaPending) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { code } = (await request.json()) as { code?: string };
  if (!code || !/^\d{6}$/.test(code)) {
    return NextResponse.json({ error: "Invalid code format" }, { status: 400 });
  }

  const sql = getPool();
  const userId = session.user.id;
  const accountId = session.user.active_account_id;
  if (!accountId) return NextResponse.json({ error: "No active workspace" }, { status: 400 });

  // Find the unverified TOTP row.
  const rows = await sql`
    SELECT id, secret_encrypted FROM user_totp
     WHERE user_id    = ${userId}
       AND account_id = ${accountId}
       AND verified_at IS NULL
     LIMIT 1
  ` as unknown as Array<{ id: string; secret_encrypted: string }>;

  if (rows.length === 0) {
    return NextResponse.json({ error: "No pending TOTP setup found. Please restart setup." }, { status: 400 });
  }

  const secret = decryptSecret(rows[0].secret_encrypted);
  if (!(await verifyTotp(code, secret))) {
    return NextResponse.json({ error: "Code did not match. Please try again." }, { status: 400 });
  }

  // Mark as verified.
  await sql`
    UPDATE user_totp SET verified_at = NOW() WHERE id = ${rows[0].id}
  `;

  // Log security event and send alert.
  await sql`
    INSERT INTO security_events (user_id, account_id, event_type)
    VALUES (${userId}, ${accountId}, 'totp_added')
  `.catch(() => null);

  await sendSecurityAlertEmail({
    to: session.user.email,
    event: "totp_added",
  }).catch(() => null);

  return NextResponse.json({ success: true });
}
