// POST /api/rooms/public/[token]/view
// Records a view event for the data room (duration + items opened).
// Unauthenticated — called from the public room viewer.

import { NextResponse } from "next/server";
import { headers } from "next/headers";

import { createAdminPgDb } from "@/lib/postgres/db";
import { clientIp } from "@/lib/net/client-ip";
import { checkRateLimit } from "@/lib/rate-limit";
import { hashToken, isPlausibleToken } from "@/lib/share/tokens";

const NO_STORE = { "Cache-Control": "no-store" };
function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

interface RouteContext { params: Promise<{ token: string }> }

export async function POST(request: Request, ctx: RouteContext) {
  const { token } = await ctx.params;
  if (!isPlausibleToken(token)) return json({ ok: true });

  const requestHeaders = await headers();
  const ip = clientIp(requestHeaders);
  if (!checkRateLimit(`rooms-view:${ip}`, { limit: 30, windowMs: 60_000 }).success) {
    return json({ ok: true });
  }

  let body: { durationMs?: number; itemsOpened?: string[]; viewerEmail?: string } = {};
  try { body = await request.json(); } catch { /* best effort */ }

  const admin = createAdminPgDb();
  const { data: room } = await admin
    .from("data_rooms")
    .select("id, status, expires_at, first_opened_at")
    .eq("token_hash", hashToken(token))
    .maybeSingle();

  if (!room || room.status !== "active") return json({ ok: true });
  if (room.expires_at && new Date(room.expires_at) <= new Date()) return json({ ok: true });

  const ua = requestHeaders.get("user-agent") ?? null;

  await admin.from("data_room_views").insert({
    data_room_id: room.id,
    viewer_email: body.viewerEmail ?? null,
    ip,
    user_agent:   ua,
    duration_ms:  body.durationMs ?? null,
    items_opened: body.itemsOpened ? JSON.stringify(body.itemsOpened) : null,
  });

  // Increment view count + first_opened_at
  await admin.from("data_rooms").update({
    view_count: (room as { view_count?: number }).view_count ?? 0 + 1,
    ...(room.first_opened_at ? {} : { first_opened_at: new Date().toISOString() }),
  }).eq("id", room.id);

  return json({ ok: true });
}
