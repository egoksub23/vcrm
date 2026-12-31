// GET  /api/whatsapp/config/settings — the whatsapp_config row for the form, without its keys
// PATCH /api/whatsapp/config/settings — update simple boolean settings (mirror_inbound_media)
import { NextResponse } from "next/server";
import { requireCapability, toErrorResponse } from "@/lib/auth/account";
import { loadNumberById } from "@/lib/whatsapp/numbers";

const ALLOWED_PATCH = ["mirror_inbound_media"] as const;

export async function GET(request: Request) {
  try {
    const ctx = await requireCapability("channels.manage");
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");

    // When a specific number id is provided (multi-number), load that row.
    // Otherwise fall back to the first/primary number for this account.
    const { data, error } = await loadNumberById(ctx.supabase, ctx.accountId, id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ config: null });
    // The stored keys stay on the server, even encrypted; the form only needs to know that one is set.
    const config: Record<string, unknown> = { ...data, has_verify_token: Boolean(data.verify_token) };
    for (const key of ["access_token", "app_secret_enc", "verify_token"]) delete config[key];
    return NextResponse.json({ config });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await requireCapability("channels.manage");
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) return NextResponse.json({ error: "body required" }, { status: 400 });
    const patch: Record<string, unknown> = {};
    for (const key of ALLOWED_PATCH) {
      if (key in body) patch[key] = body[key];
    }
    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ error: "no updatable fields" }, { status: 400 });
    }
    // One number only: ?id=, or the primary.
    const id = new URL(request.url).searchParams.get("id");
    const { data: target, error: readError } = await loadNumberById(ctx.supabase, ctx.accountId, id);
    if (readError) return NextResponse.json({ error: readError.message }, { status: 500 });
    if (!target) return NextResponse.json({ error: "Number not found" }, { status: 404 });
    const { error } = await ctx.supabase
      .from("whatsapp_config")
      .update(patch)
      .eq("id", target.id)
      .eq("account_id", ctx.accountId);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
