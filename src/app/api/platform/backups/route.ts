// ============================================================
// /api/platform/backups — Settings > Platform > Backups (migration 260).
//
//   GET   — settings, the backups that exist, recent activity, and which
//           backups each workspace is in. Counts and dates, no customer data.
//   PATCH — { run_at, keep_days, alerts_enabled }
//   POST  — ask for something: { kind: 'manual' }, { kind: 'check' | 'remove',
//           snapshot_id } or { kind: 'keep_newest', keep_count }. It is only
//           written down here; scripts/halo-backup.sh does it within a minute.
//
// Operator only (requirePlatformAdmin); the platform_backup_* functions check
// it again in the database. Restoring is not offered: it stays a command on the
// server.
// ============================================================
import { NextResponse } from "next/server";

import { toErrorResponse } from "@/lib/auth/account";
import { isResendConfigured } from "@/lib/email/resend";
import { requirePlatformAdmin } from "@/lib/platform/auth";
import { parseBackupAsk, parseBackupSettings } from "@/lib/platform/backups";
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";

const NO_STORE = { "Cache-Control": "no-store" };

function refusal(where: string, error: { code?: string | null; message: string }): NextResponse {
  if (error.code === "42501") return NextResponse.json({ error: "Platform administrator access required" }, { status: 403 });
  if (error.code === "22023") return NextResponse.json({ error: error.message }, { status: 400 });
  if (error.code === "23505") return NextResponse.json({ error: error.message }, { status: 409 });
  console.error(`[${where}] rpc failed:`, error);
  return NextResponse.json({ error: "Backups are not available" }, { status: 500 });
}

export async function GET() {
  try {
    const ctx = await requirePlatformAdmin();
    const { data, error } = await ctx.supabase.rpc("platform_backup_overview");
    if (error) return refusal("GET /api/platform/backups", error);
    return NextResponse.json({ ...(data as object), email_ready: isResendConfigured() }, { headers: NO_STORE });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await requirePlatformAdmin();
    const limit = checkRateLimit(`platform:backups:${ctx.userId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);

    const settings = parseBackupSettings(await request.json().catch(() => null));
    if (!settings) {
      return NextResponse.json({ error: "A time, 7 to 30 days and an email choice are required" }, { status: 400 });
    }
    const { error } = await ctx.supabase.rpc("platform_backup_configure", {
      p_run_at: settings.run_at,
      p_keep_days: settings.keep_days,
      p_alerts: settings.alerts_enabled,
    });
    if (error) return refusal("PATCH /api/platform/backups", error);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requirePlatformAdmin();
    const limit = checkRateLimit(`platform:backups:${ctx.userId}`, RATE_LIMITS.adminAction);
    if (!limit.success) return rateLimitResponse(limit);

    const ask = parseBackupAsk(await request.json().catch(() => null));
    if (!ask) return NextResponse.json({ error: "Unknown request" }, { status: 400 });
    const { data, error } = await ctx.supabase.rpc("platform_backup_request", {
      p_kind: ask.kind,
      p_snapshot: "snapshot_id" in ask ? ask.snapshot_id : null,
      p_keep: "keep_count" in ask ? ask.keep_count : null,
    });
    if (error) return refusal("POST /api/platform/backups", error);
    return NextResponse.json({ id: data }, { status: 202 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
