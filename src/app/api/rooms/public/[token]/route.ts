// ============================================================
// GET /api/rooms/public/[token]
// Public manifest for a data room — returns room title, branding,
// and the list of documents (share_links). No file contents here;
// each document is opened via its own /v/[shareToken] URL.
// ============================================================

import { NextResponse } from "next/server";
import { cookies, headers } from "next/headers";

import { createAdminPgDb } from "@/lib/postgres/db";
import { clientIp } from "@/lib/net/client-ip";
import { checkRateLimit } from "@/lib/rate-limit";
import { shareEnabled } from "@/lib/share/feature";
import { hashToken, isPlausibleToken, verifySession } from "@/lib/share/tokens";

const NO_STORE = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

function sessionCookieName(roomId: string) {
  return `shr-${roomId}`;
}

interface RouteContext { params: Promise<{ token: string }> }

export async function GET(request: Request, ctx: RouteContext) {
  const { token } = await ctx.params;
  if (!isPlausibleToken(token)) return json({ error: "Not found.", code: "not_found" }, 404);

  const requestHeaders = await headers();
  const ip = clientIp(requestHeaders);
  if (!checkRateLimit(`rooms-public:${ip}`, { limit: 60, windowMs: 60_000 }).success) {
    return json({ error: "Too many requests.", code: "rate_limited" }, 429);
  }

  const admin = createAdminPgDb();
  const { data: room } = await admin
    .from("data_rooms")
    .select("id, account_id, title, description, status, gate_type, download_enabled, expires_at, view_count")
    .eq("token_hash", hashToken(token))
    .maybeSingle();

  if (!room) return json({ error: "Not found.", code: "not_found" }, 404);
  if (room.status !== "active") return json({ error: "Not found.", code: "not_found" }, 404);
  if (room.expires_at && new Date(room.expires_at) <= new Date()) {
    return json({ error: "This link has expired.", code: "expired" }, 410);
  }
  if (!(await shareEnabled(admin, room.account_id))) {
    return json({ error: "Not found.", code: "not_found" }, 404);
  }

  // Check gate
  const gateType = room.gate_type as "none" | "email" | "otp";
  let gateCleared = gateType === "none";
  if (!gateCleared) {
    const cookieStore = await cookies();
    const cookieVal = cookieStore.get(sessionCookieName(room.id))?.value ?? null;
    gateCleared = verifySession(decodeURIComponent(cookieVal ?? ""), room.id);
  }

  // Branding
  const { data: acct } = await admin
    .from("accounts")
    .select("name, brand_name, brand_logo_url")
    .eq("id", room.account_id)
    .maybeSingle();

  const productName = process.env.NEXT_PUBLIC_APP_NAME?.trim() || "Halo";
  const branding = {
    name: (acct as { brand_name?: string | null; name?: string } | null)?.brand_name
      || (acct as { name?: string } | null)?.name
      || productName,
    logoUrl: (acct as { brand_logo_url?: string | null } | null)?.brand_logo_url ?? null,
  };

  if (!gateCleared) {
    return json({
      gateRequired: true,
      gateType,
      title: room.title,
      branding,
    });
  }

  // Fetch items (share_links)
  const { data: items } = await admin
    .from("data_room_items")
    .select("id, sort_order, share_link_id, share_links(id, title, file_name, file_size, content_type, token, download_enabled)")
    .eq("data_room_id", room.id)
    .order("sort_order", { ascending: true });

  return json({
    gateRequired: false,
    id: room.id,
    title: room.title,
    description: room.description,
    downloadEnabled: room.download_enabled,
    branding,
    items: (items ?? []).map((item: Record<string, unknown>) => {
      const sl = item.share_links as {
        id: string; title: string; file_name: string; file_size: number;
        content_type: string; token: string; download_enabled: boolean;
      } | null;
      return {
        id: item.id,
        shareId: sl?.id,
        title: sl?.title ?? "Untitled",
        fileName: sl?.file_name ?? "",
        fileSize: sl?.file_size ?? 0,
        contentType: sl?.content_type ?? "application/pdf",
        token: sl?.token ?? "",
        downloadEnabled: sl?.download_enabled ?? room.download_enabled,
      };
    }),
  });
}
