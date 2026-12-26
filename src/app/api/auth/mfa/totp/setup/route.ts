import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getPool } from "@/lib/postgres/client";
import { generateTotpSecret, encryptSecret, totpUri } from "@/lib/mfa/totp";
import QRCode from "qrcode";

/** GET — returns a new TOTP setup (secret + QR code data URL).
 *  Stores an unverified secret in the DB (overwrites any previous unverified one). */
export async function GET() {
  const session = await auth();
  // Not while the second step is still owed: a password alone must not be able to change it.
  if (!session?.user?.id || !session.user.email || session.user.mfaPending) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sql = getPool();
  const userId = session.user.id;
  const accountId = session.user.active_account_id;
  if (!accountId) {
    return NextResponse.json({ error: "No active workspace" }, { status: 400 });
  }

  const secret = generateTotpSecret();
  const encrypted = encryptSecret(secret);
  const uri = totpUri(secret, session.user.email);

  // Store the unverified secret (upsert by user+account).
  await sql`
    INSERT INTO user_totp (user_id, account_id, secret_encrypted, verified_at)
    VALUES (${userId}, ${accountId}, ${encrypted}, NULL)
    ON CONFLICT (user_id, account_id)
    DO UPDATE SET secret_encrypted = ${encrypted}, verified_at = NULL, created_at = NOW()
  `;

  // Generate QR code as a data URL for display in the UI.
  const qrDataUrl = await QRCode.toDataURL(uri, { width: 200, margin: 2 });

  return NextResponse.json({ secret, qrDataUrl });
}
