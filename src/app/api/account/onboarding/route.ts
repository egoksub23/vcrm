import { NextResponse } from "next/server";
import { requireCapability, toErrorResponse } from "@/lib/auth/account";

/** POST /api/account/onboarding — mark onboarding complete for the caller's account. */
export async function POST() {
  try {
    const ctx = await requireCapability("settings.workspace");
    const { error } = await ctx.supabase.rpc("complete_account_onboarding", {
      p_account_id: ctx.accountId,
    });
    if (error) {
      console.error("[POST /api/account/onboarding] rpc error:", error);
      return NextResponse.json({ error: "Failed to complete onboarding" }, { status: 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
