// Server-side load for a Data Room public link.

import { cache } from "react";
import { cookies, headers } from "next/headers";

import { createAdminPgDb } from "@/lib/postgres/db";
import { clientIp } from "@/lib/net/client-ip";
import { checkRateLimit } from "@/lib/rate-limit";
import { shareEnabled } from "@/lib/share/feature";
import { hashToken, isPlausibleToken, verifySession } from "@/lib/share/tokens";

export interface RoomBranding { name: string; logoUrl: string | null }

export interface RoomItem {
  id: string;
  shareId: string;
  title: string;
  fileName: string;
  fileSize: number;
  contentType: string;
  token: string;
  downloadEnabled: boolean;
}

export interface RoomInfo {
  id: string;
  title: string;
  description: string | null;
  downloadEnabled: boolean;
  gateType: "none" | "email" | "otp";
  gateCleared: boolean;
  branding: RoomBranding;
  items: RoomItem[];
}

export type RoomLoad =
  | { kind: "invalid" }
  | { kind: "busy" }
  | { kind: "ok"; room: RoomInfo };

function roomCookieName(roomId: string) { return `shr-${roomId}`; }

export const loadRoom = cache(async (token: string): Promise<RoomLoad> => {
  const requestHeaders = await headers();
  const ip = clientIp(requestHeaders);
  if (!checkRateLimit(`rooms-load:${ip}`, { limit: 60, windowMs: 60_000 }).success) return { kind: "busy" };
  if (!isPlausibleToken(token)) return { kind: "invalid" };

  const admin = createAdminPgDb();
  const { data: room } = await admin
    .from("data_rooms")
    .select("id, account_id, title, description, status, gate_type, download_enabled, expires_at")
    .eq("token_hash", hashToken(token))
    .maybeSingle();

  if (!room || room.status !== "active") return { kind: "invalid" };
  if (room.expires_at && new Date(room.expires_at) <= new Date()) return { kind: "invalid" };
  if (!(await shareEnabled(admin, room.account_id))) return { kind: "invalid" };

  const gateType = room.gate_type as "none" | "email" | "otp";
  let gateCleared = gateType === "none";
  if (!gateCleared) {
    const cookieStore = await cookies();
    const cookieVal = cookieStore.get(roomCookieName(room.id))?.value ?? null;
    gateCleared = verifySession(decodeURIComponent(cookieVal ?? ""), room.id);
  }

  // Branding
  const { data: acct } = await admin
    .from("accounts")
    .select("name, brand_name, brand_logo_url")
    .eq("id", room.account_id)
    .maybeSingle();

  const productName = process.env.NEXT_PUBLIC_APP_NAME?.trim() || "Halo";
  const branding: RoomBranding = {
    name: (acct as { brand_name?: string | null } | null)?.brand_name
      || (acct as { name?: string } | null)?.name
      || productName,
    logoUrl: (acct as { brand_logo_url?: string | null } | null)?.brand_logo_url ?? null,
  };

  let items: RoomItem[] = [];
  if (gateCleared) {
    const { data: itemRows } = await admin
      .from("data_room_items")
      .select("id, share_link_id, sort_order, share_links(id, title, file_name, file_size, content_type, token, download_enabled)")
      .eq("data_room_id", room.id)
      .order("sort_order", { ascending: true });

    items = (itemRows ?? []).map((row: Record<string, unknown>) => {
      const sl = row.share_links as {
        id: string; title: string; file_name: string; file_size: number;
        content_type: string; token: string; download_enabled: boolean;
      } | null;
      return {
        id: row.id,
        shareId: sl?.id ?? "",
        title: sl?.title ?? "Untitled",
        fileName: sl?.file_name ?? "",
        fileSize: sl?.file_size ?? 0,
        contentType: sl?.content_type ?? "application/pdf",
        token: sl?.token ?? "",
        downloadEnabled: sl?.download_enabled ?? room.download_enabled,
      };
    });
  }

  return {
    kind: "ok",
    room: {
      id: room.id,
      title: room.title,
      description: room.description ?? null,
      downloadEnabled: room.download_enabled,
      gateType,
      gateCleared,
      branding,
      items,
    },
  };
});
