// ============================================================
// POST /api/rooms  — create a data room
// GET  /api/rooms  — list data rooms for the workspace
// ============================================================

import { NextResponse } from "next/server";

import { requireCapability, toErrorResponse } from "@/lib/auth/account";
import { createAdminPgDb } from "@/lib/postgres/db";
import { clientIp } from "@/lib/net/client-ip";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { publicOrigin } from "@/lib/site-url";
import { shareEnabled } from "@/lib/share/feature";

const NO_STORE = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export async function POST(request: Request) {
  try {
    const auth = await requireCapability("share.send");
    const rate = checkRateLimit(`rooms-create:${auth.userId}`, { limit: 20, windowMs: 60_000 });
    if (!rate.success) return rateLimitResponse(rate);

    const admin = createAdminPgDb();
    if (!(await shareEnabled(admin, auth.accountId))) {
      return json({ error: "Secure Share is not enabled for this workspace.", code: "share_disabled" }, 403);
    }

    let body: Record<string, unknown>;
    try { body = await request.json(); } catch {
      return json({ error: "Could not read JSON body.", code: "bad_request" }, 400);
    }

    const title = String(body.title ?? "").trim();
    if (!title) return json({ error: "title is required.", code: "bad_request" }, 400);

    const description  = String(body.description ?? "").trim() || null;
    const gateType     = ["none", "email", "otp"].includes(String(body.gateType)) ? String(body.gateType) : "none";
    const downloadEnabled = body.downloadEnabled !== false;
    const expiresAtRaw = String(body.expiresAt ?? "").trim();
    const expiresAt    = expiresAtRaw ? new Date(expiresAtRaw) : null;
    if (expiresAt && isNaN(expiresAt.getTime())) {
      return json({ error: "expiresAt is not a valid date.", code: "bad_request" }, 400);
    }
    const itemIds: string[] = Array.isArray(body.itemIds)
      ? (body.itemIds as unknown[]).map(String).filter(Boolean)
      : [];

    const issued = await admin.rpc("data_room_issue_token", {
      p_account_id:       auth.accountId,
      p_created_by:       auth.userId,
      p_title:            title,
      p_description:      description,
      p_gate_type:        gateType,
      p_download_enabled: downloadEnabled,
      p_expires_at:       expiresAt?.toISOString() ?? null,
    });

    const { data: issuedData, error: issueErr } = issued as { data: unknown; error: unknown };
    const roomRow = Array.isArray(issuedData) ? issuedData[0] : (issuedData as { id: string; token: string } | null);
    if (issueErr || !roomRow?.id || !roomRow?.token) {
      console.error("[rooms] issue token error:", issueErr);
      return json({ error: "Could not create the data room.", code: "internal_error" }, 500);
    }
    const { id: roomId, token } = roomRow;

    // Add items if provided
    if (itemIds.length > 0) {
      const items = itemIds.map((shareId, i) => ({
        data_room_id:  roomId,
        share_link_id: shareId,
        sort_order:    i,
      }));
      await admin.from("data_room_items").insert(items);
    }

    const origin = publicOrigin() || new URL(request.url).origin;
    return json({ id: roomId, token, roomUrl: `${origin}/rooms/${token}` }, 201);
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function GET(request: Request) {
  try {
    const auth = await requireCapability("share.send");
    const ip = clientIp(request.headers);
    const rate = checkRateLimit(`rooms-list:${ip}:${auth.accountId}`, { limit: 120, windowMs: 60_000 });
    if (!rate.success) return rateLimitResponse(rate);

    const admin = createAdminPgDb();
    const { data: rooms, error } = await admin
      .from("data_rooms")
      .select("id, title, description, token, status, gate_type, download_enabled, expires_at, view_count, first_opened_at, created_at, updated_at")
      .eq("account_id", auth.accountId)
      .order("created_at", { ascending: false });

    if (error) return json({ error: "Failed to fetch data rooms.", code: "db_error" }, 500);

    return json({ rooms: rooms ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}
