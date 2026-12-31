import { NextResponse } from "next/server";
import { getCurrentAccount, loadCapabilities, toErrorResponse } from "@/lib/auth/account";

// GET /api/account/profiles — lightweight member list for pickers and avatars.
// Without members.view, only the caller's own row.
export async function GET() {
  try {
    const ctx = await getCurrentAccount();
    const seesOthers = (await loadCapabilities(ctx)).has("members.view");
    let query = ctx.supabase.from("profiles").select("*").eq("account_id", ctx.accountId);
    if (!seesOthers) query = query.eq("user_id", ctx.userId);
    const { data, error } = await query.order("full_name");
    if (error) {
      console.error("[GET /api/account/profiles] fetch error:", error);
      return NextResponse.json({ error: "Failed to load profiles" }, { status: 500 });
    }
    return NextResponse.json({ profiles: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}
