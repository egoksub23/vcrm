// ============================================================
// GET  /api/rooms/[id] — room detail + items + view analytics
// PATCH /api/rooms/[id] — revoke, rename, change gate
// ============================================================

import { NextResponse } from "next/server";

import { requireCapability, toErrorResponse } from "@/lib/auth/account";
import { createAdminPgDb } from "@/lib/postgres/db";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";

const NO_STORE = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

interface RouteContext { params: Promise<{ id: string }> }

export async function GET(request: Request, ctx: RouteContext) {
  try {
    const auth = await requireCapability("share.send");
    const { id } = await ctx.params;
    const rate = checkRateLimit(`rooms-get:${auth.userId}`, { limit: 60, windowMs: 60_000 });
    if (!rate.success) return rateLimitResponse(rate);

    const admin = createAdminPgDb();

    const { data: room, error: roomErr } = await admin
      .from("data_rooms")
      .select("*")
      .eq("id", id)
      .eq("account_id", auth.accountId)
      .maybeSingle();

    if (roomErr || !room) return json({ error: "Room not found.", code: "not_found" }, 404);

    const { data: items } = await admin
      .from("data_room_items")
      .select("id, sort_order, added_at, share_link_id, share_links(id, title, file_name, file_size, content_type, status, view_count, first_opened_at)")
      .eq("data_room_id", id)
      .order("sort_order", { ascending: true });

    const { data: views } = await admin
      .from("data_room_views")
      .select("id, viewer_email, ip, viewed_at, duration_ms, items_opened")
      .eq("data_room_id", id)
      .order("viewed_at", { ascending: false })
      .limit(100);

    return json({ room, items: items ?? [], views: views ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: Request, ctx: RouteContext) {
  try {
    const auth = await requireCapability("share.send");
    const { id } = await ctx.params;

    const admin = createAdminPgDb();
    const { data: room } = await admin
      .from("data_rooms")
      .select("id, account_id")
      .eq("id", id)
      .eq("account_id", auth.accountId)
      .maybeSingle();

    if (!room) return json({ error: "Room not found.", code: "not_found" }, 404);

    let body: Record<string, unknown>;
    try { body = await request.json(); } catch {
      return json({ error: "Could not read JSON body.", code: "bad_request" }, 400);
    }

    const updates: Record<string, unknown> = {};
    if ("status" in body && ["active", "revoked"].includes(String(body.status))) updates.status = body.status;
    if ("title" in body && String(body.title).trim()) updates.title = String(body.title).trim();
    if ("description" in body) updates.description = String(body.description ?? "").trim() || null;
    if ("downloadEnabled" in body) updates.download_enabled = body.downloadEnabled !== false;
    if ("gateType" in body && ["none", "email", "otp"].includes(String(body.gateType))) {
      updates.gate_type = body.gateType;
    }
    if ("expiresAt" in body) {
      const raw = String(body.expiresAt ?? "").trim();
      updates.expires_at = raw ? new Date(raw).toISOString() : null;
    }

    if (Object.keys(updates).length === 0) return json({ error: "No valid fields to update.", code: "bad_request" }, 400);

    const { error: updateErr } = await admin.from("data_rooms").update(updates).eq("id", id);
    if (updateErr) return json({ error: "Failed to update room.", code: "db_error" }, 500);

    // Handle items reordering / addition / removal
    if (Array.isArray(body.itemIds)) {
      const itemIds = (body.itemIds as unknown[]).map(String).filter(Boolean);
      // Delete existing items
      await admin.from("data_room_items").delete().eq("data_room_id", id);
      if (itemIds.length > 0) {
        const items = itemIds.map((shareId, i) => ({
          data_room_id:  id,
          share_link_id: shareId,
          sort_order:    i,
        }));
        await admin.from("data_room_items").insert(items);
      }
    }

    return json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
