// ============================================================
// GET /api/platform/accounts/[id]/users
//
// Lists all members of a workspace for the platform console.
// Platform admin only. Uses the admin client to bypass RLS.
// ============================================================

import { NextResponse } from "next/server";

import { toErrorResponse } from "@/lib/auth/account";
import { createAdminPgDb } from "@/lib/postgres/db";
import { requirePlatformAdmin } from "@/lib/platform/auth";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requirePlatformAdmin();

    const { id: accountId } = await params;
    const admin = createAdminPgDb();

    const { data, error } = await admin
      .from("profiles")
      .select("user_id, full_name, email, account_role")
      .eq("account_id", accountId)
      .order("account_role", { ascending: true });

    if (error) {
      console.error("[GET /api/platform/accounts/[id]/users] query error:", error);
      return NextResponse.json({ error: "Failed to load members" }, { status: 500 });
    }

    return NextResponse.json({ users: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}
