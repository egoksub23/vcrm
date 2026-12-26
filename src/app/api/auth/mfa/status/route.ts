import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getPool } from "@/lib/postgres/client";
import { cookies } from "next/headers";
import { verifyDeviceToken } from "@/lib/mfa/otp";
import { passChallenge } from "@/lib/mfa/challenge";

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sql = getPool();
  const userId = session.user.id;

  // Check trusted device cookie first (auto-bypass).
  const cookieStore = await cookies();
  const deviceToken = cookieStore.get("halo_trusted_device")?.value;
  if (deviceToken) {
    const result = await verifyDeviceToken(sql, userId, deviceToken);
    if (result.valid) {
      const { mfaPending, mfaChallenge: challenge, active_account_id: accountId } = session.user;
      if (mfaPending && challenge) {
        await passChallenge(sql, { userId, accountId, challenge, method: "trusted_device" });
      }
      return NextResponse.json({ hasTotp: false, trustedDevice: true });
    }
  }

  const rows = await sql`
    SELECT id FROM user_totp
     WHERE user_id    = ${userId}
       AND verified_at IS NOT NULL
     LIMIT 1
  ` as unknown as Array<{ id: string }>;

  return NextResponse.json({ hasTotp: rows.length > 0, trustedDevice: false });
}
