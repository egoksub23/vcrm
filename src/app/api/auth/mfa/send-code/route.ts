import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getPool } from "@/lib/postgres/client";
import { generateOtp, storeOtp } from "@/lib/mfa/otp";
import { sendOtpEmail } from "@/lib/email/mfa-email";
import { checkSharedRateLimit } from "@/lib/rate-limit-shared";
import { RATE_LIMITS } from "@/lib/rate-limit";

export async function POST() {
  const session = await auth();
  // Only valid for a session that is mid-MFA flow.
  if (!session?.user?.id || !session.user.email) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!session.user.mfaPending) {
    return NextResponse.json({ error: "MFA not required for this session" }, { status: 400 });
  }

  const limit = await checkSharedRateLimit(`mfaSendCode:${session.user.id}`, RATE_LIMITS.mfaSendCode);
  if (!limit.success) {
    return NextResponse.json({ error: "Too many codes requested. Please try again in a few minutes." }, { status: 429 });
  }

  const sql = getPool();

  // Get OTP TTL from workspace config (default 10 min)
  const rows = await sql`
    SELECT otp_ttl_seconds FROM workspace_mfa_config
     WHERE account_id = (
       SELECT account_id FROM profiles WHERE user_id = ${session.user.id} LIMIT 1
     )
     LIMIT 1
  ` as unknown as Array<{ otp_ttl_seconds: number }>;
  const ttl = rows[0]?.otp_ttl_seconds ?? 600;

  const code = generateOtp();
  await storeOtp(sql, session.user.id, code, ttl, "login");

  await sendOtpEmail({
    to: session.user.email,
    code,
    expiryMinutes: Math.ceil(ttl / 60),
  });

  return NextResponse.json({ success: true });
}
