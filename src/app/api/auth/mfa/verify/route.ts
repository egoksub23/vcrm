import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getPool } from "@/lib/postgres/client";
import { verifyOtp, generateDeviceToken, storeTrustedDevice } from "@/lib/mfa/otp";
import { verifyTotp, decryptSecret } from "@/lib/mfa/totp";
import { passChallenge } from "@/lib/mfa/challenge";
import { checkSharedRateLimit } from "@/lib/rate-limit-shared";
import { RATE_LIMITS } from "@/lib/rate-limit";
import { cookies } from "next/headers";

export async function POST(request: Request) {
  const session = await auth();
  const challenge = session?.user?.mfaChallenge;
  if (!session?.user?.id || !session.user.mfaPending || !challenge) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { code, method, remember } = (await request.json()) as {
    code?: string;
    method?: "email" | "totp";
    remember?: boolean;
  };

  if (!code || typeof code !== "string" || !/^\d{6}$/.test(code)) {
    return NextResponse.json({ error: "Invalid code format" }, { status: 400 });
  }

  const sql = getPool();
  const userId = session.user.id;

  // Authenticator codes have no attempt counter of their own, and a new email
  // code resets its counter, so bound the guesses per person across both.
  const limit = await checkSharedRateLimit(`mfaVerify:${userId}`, RATE_LIMITS.mfaVerify);
  if (!limit.success) {
    return NextResponse.json({ error: "Too many attempts. Please try again in a few minutes." }, { status: 429 });
  }

  let verified = false;

  if (method === "totp") {
    // Verify against the user's TOTP device.
    const rows = await sql`
      SELECT secret_encrypted, verified_at FROM user_totp
       WHERE user_id    = ${userId}
         AND verified_at IS NOT NULL
       LIMIT 1
    ` as unknown as Array<{ secret_encrypted: string; verified_at: Date }>;

    if (rows.length > 0) {
      const secret = decryptSecret(rows[0].secret_encrypted);
      verified = await verifyTotp(code, secret);
    }
  } else {
    // Verify email OTP.
    const result = await verifyOtp(sql, userId, code, "login");
    if (result.reason === "max_attempts") {
      return NextResponse.json({ error: "Too many attempts. Please request a new code." }, { status: 429 });
    }
    if (result.reason === "expired") {
      return NextResponse.json({ error: "Code has expired. Please request a new one." }, { status: 400 });
    }
    verified = result.ok;
  }

  if (!verified) {
    return NextResponse.json({ error: "Invalid code. Please try again." }, { status: 400 });
  }

  // Unlocks this sign-in, and is the security log entry for it.
  const accountId = session.user.active_account_id;
  await passChallenge(sql, { userId, accountId, challenge, method: method === "totp" ? "totp" : "email" });

  // Set trusted-device cookie if requested.
  if (remember && accountId) {
    const { token, hash } = generateDeviceToken();
    const configRows = await sql`
      SELECT remember_device_days FROM workspace_mfa_config
       WHERE account_id = ${accountId} LIMIT 1
    ` as unknown as Array<{ remember_device_days: number }>;
    const days = configRows[0]?.remember_device_days ?? 30;

    await storeTrustedDevice(sql, userId, accountId, hash, days);

    const cookieStore = await cookies();
    cookieStore.set("halo_trusted_device", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: days * 24 * 60 * 60,
      path: "/",
    });
  }

  return NextResponse.json({ success: true });
}
