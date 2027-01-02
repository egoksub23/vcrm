// ============================================================
// POST /api/platform/accounts/[id]/users/[userId]/delete
//
// Platform admin: delete a person's login. platform_delete_login()
// (migration 274) decides who may be deleted and does it in one step:
// a current member is first removed from the workspace (open work
// reassigned, history kept), then auth.users.deleted_at is set so
// they can no longer sign in and their email is free again.
//
// Body: { reassignTo?: string | null }
// ============================================================

import { NextResponse } from "next/server";

import { toErrorResponse } from "@/lib/auth/account";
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

    if (!isUuid(accountId)) {
      return NextResponse.json({ error: "Invalid workspace id" }, { status: 400 });
    }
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

    // The operator's own session: the database checks they are a platform administrator.
    const { error } = await ctx.supabase.rpc("platform_delete_login", {
      p_account_id: accountId,
      p_user_id: userId,
      p_reassign_to: reassignTo,
    });

    if (error) {
      // The function's own refusals are worded for the operator; anything else is ours to log.
      const status = { "42501": 403, P0002: 404, "22023": 400 }[error.code ?? ""];
      if (status) return NextResponse.json({ error: error.message }, { status });
      console.error("[platform/deleteUser] platform_delete_login error:", error);
      return NextResponse.json({ error: "Failed to delete login" }, { status: 500 });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
