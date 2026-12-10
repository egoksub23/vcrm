// ============================================================
// POST /api/platform/accounts/[id]/users/[userId]/delete
//
// Platform admin: fully delete a workspace member.
//   1. Remove them from the workspace via remove_account_member RPC
//      (reassigns open conversations/tickets, moves them to a fresh
//      personal account so their history stays linked).
//   2. Soft-delete their auth.users entry (deleted_at = NOW()) so they
//      can no longer log in and future invites to their email work cleanly.
//
// Body: { reassignTo?: string | null }
// ============================================================

import { NextResponse } from "next/server";

import { toErrorResponse } from "@/lib/auth/account";
import { createAdminPgDb } from "@/lib/postgres/db";
import { getPool } from "@/lib/postgres/client";
import { requirePlatformAdmin } from "@/lib/platform/auth";
import { isUuid } from "@/lib/teams/team-ids";
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; userId: string }> },
) {
  try {
    const ctx = await requirePlatformAdmin();

    const limit = checkRateLimit(`platform:deleteUser:${ctx.userId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);

    const { id: accountId, userId } = await params;

    if (!isUuid(userId)) {
      return NextResponse.json({ error: "Invalid user id" }, { status: 400 });
    }

    const body = (await request.json().catch(() => null)) as { reassignTo?: unknown } | null;
    const reassignTo = body?.reassignTo ?? null;
    if (reassignTo !== null && typeof reassignTo !== "string") {
      return NextResponse.json({ error: "'reassignTo' must be a user id" }, { status: 400 });
    }
    if (reassignTo !== null && !isUuid(reassignTo as string)) {
      return NextResponse.json({ error: "'reassignTo' must be a valid user id" }, { status: 400 });
    }

    const admin = createAdminPgDb();

    // Verify the user actually belongs to this account.
    const { data: profile } = await admin
      .from("profiles")
      .select("account_role")
      .eq("user_id", userId)
      .eq("account_id", accountId)
      .maybeSingle();

    if (!profile) {
      return NextResponse.json({ error: "User not found in this workspace" }, { status: 404 });
    }

    if ((profile as { account_role?: string }).account_role === "owner") {
      return NextResponse.json(
        { error: "Cannot delete the workspace owner. Transfer ownership first." },
        { status: 400 },
      );
    }

    // Step 1: remove from workspace via RPC (reassigns open items,
    // moves the user to a fresh personal account).
    const { error: rpcError } = await admin.rpc("remove_account_member", {
      p_user_id: userId,
      p_reassign_to: reassignTo,
    });

    if (rpcError) {
      console.error("[platform/deleteUser] remove_account_member error:", rpcError);
      return NextResponse.json(
        { error: rpcError.message ?? "Failed to remove member" },
        { status: 500 },
      );
    }

    // Step 2: soft-delete the auth.users entry so the person can no
    // longer log in and their email is free for a fresh invite.
    const sql = getPool();
    await sql`
      UPDATE auth.users
         SET deleted_at = NOW()
       WHERE id = ${userId}
         AND deleted_at IS NULL
    `;

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
