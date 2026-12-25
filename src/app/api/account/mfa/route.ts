import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getPool } from "@/lib/postgres/client";

/** GET — workspace MFA config. */
export async function GET() {
  const session = await auth();
  if (!session?.user?.id || !session.user.active_account_id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sql = getPool();
  const rows = await sql`
    SELECT mfa_required, allow_totp, otp_ttl_seconds, remember_device_days
      FROM workspace_mfa_config
     WHERE account_id = ${session.user.active_account_id}
     LIMIT 1
  ` as unknown as Array<{
    mfa_required: boolean;
    allow_totp: boolean;
    otp_ttl_seconds: number;
    remember_device_days: number;
  }>;

  return NextResponse.json(
    rows[0] ?? { mfa_required: false, allow_totp: true, otp_ttl_seconds: 600, remember_device_days: 30 }
  );
}

/** PATCH — update workspace MFA config (admin only). */
export async function PATCH(request: Request) {
  const session = await auth();
  if (!session?.user?.id || !session.user.active_account_id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Check the user is an admin for this workspace.
  const sql = getPool();
  const memberRows = await sql`
    SELECT role FROM profiles
     WHERE user_id    = ${session.user.id}
       AND account_id = ${session.user.active_account_id}
     LIMIT 1
  ` as unknown as Array<{ role: string }>;

  const role = memberRows[0]?.role;
  if (role !== "admin" && role !== "owner") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const body = (await request.json()) as {
    mfa_required?: boolean;
    allow_totp?: boolean;
    otp_ttl_seconds?: number;
    remember_device_days?: number;
  };

  await sql`
    INSERT INTO workspace_mfa_config (account_id, mfa_required, allow_totp, otp_ttl_seconds, remember_device_days)
    VALUES (
      ${session.user.active_account_id},
      ${body.mfa_required ?? false},
      ${body.allow_totp ?? true},
      ${body.otp_ttl_seconds ?? 600},
      ${body.remember_device_days ?? 30}
    )
    ON CONFLICT (account_id) DO UPDATE SET
      mfa_required        = COALESCE(${body.mfa_required ?? null}, workspace_mfa_config.mfa_required),
      allow_totp          = COALESCE(${body.allow_totp ?? null}, workspace_mfa_config.allow_totp),
      otp_ttl_seconds     = COALESCE(${body.otp_ttl_seconds ?? null}, workspace_mfa_config.otp_ttl_seconds),
      remember_device_days = COALESCE(${body.remember_device_days ?? null}, workspace_mfa_config.remember_device_days),
      updated_at          = NOW()
  `;

  return NextResponse.json({ success: true });
}
