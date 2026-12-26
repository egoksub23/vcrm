import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getPool } from "@/lib/postgres/client";
import { sendSecurityAlertEmail } from "@/lib/email/mfa-email";

/** DELETE — remove the user's TOTP device. */
export async function DELETE() {
  const session = await auth();
  // Not while the second step is still owed: a password alone must not be able to change it.
  if (!session?.user?.id || !session.user.email || session.user.mfaPending) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sql = getPool();
  const userId = session.user.id;
  const accountId = session.user.active_account_id;
  if (!accountId) return NextResponse.json({ error: "No active workspace" }, { status: 400 });

  await sql`
    DELETE FROM user_totp WHERE user_id = ${userId} AND account_id = ${accountId}
  `;

  await sql`
    INSERT INTO security_events (user_id, account_id, event_type)
    VALUES (${userId}, ${accountId}, 'totp_removed')
  `.catch(() => null);

  await sendSecurityAlertEmail({
    to: session.user.email,
    event: "totp_removed",
  }).catch(() => null);

  return NextResponse.json({ success: true });
}
