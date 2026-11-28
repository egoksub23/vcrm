// ============================================================
// POST /api/rooms/public/[token]/gate
// Gate verification for Data Room links. Same three actions as
// the share gate: submit_email, request_otp, verify_otp.
// Cookie prefix: shr- (vs shs- for share links).
// ============================================================

import { headers } from "next/headers";
import { NextResponse } from "next/server";

import { createAdminPgDb } from "@/lib/postgres/db";
import { realWorkspaceMailDeps, sendWorkspaceEmail } from "@/lib/email/workspace-mail";
import { clientIp } from "@/lib/net/client-ip";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";
import { shareEnabled } from "@/lib/share/feature";
import {
  createSession,
  generateOtp,
  hashOtp,
  hashToken,
  isPlausibleToken,
  otpMatches,
  OTP_MAX_ATTEMPTS,
  OTP_TTL_MS,
} from "@/lib/share/tokens";

const VALID_EMAIL = /^[^@\s]{1,64}@[^@\s]{1,255}$/;
const COOKIE_PREFIX = "shr-";

function roomCookieName(roomId: string) { return `${COOKIE_PREFIX}${roomId}`; }

function issueSession(roomId: string): NextResponse {
  const session = createSession(roomId);
  if (!session) return NextResponse.json({ error: "Server configuration error." }, { status: 500 });
  const cookieName = roomCookieName(roomId);
  const secure = process.env.NODE_ENV === "production";
  const cookieVal =
    `${cookieName}=${encodeURIComponent(session.value)}; ` +
    `Max-Age=${session.maxAgeSeconds}; Path=/; HttpOnly; SameSite=Lax` +
    (secure ? "; Secure" : "");
  return NextResponse.json({ ok: true }, { status: 200, headers: { "Set-Cookie": cookieVal } });
}

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const requestHeaders = await headers();
  const ip = clientIp(requestHeaders);
  const rate = checkRateLimit(`rooms-gate:${ip}`, { limit: 20, windowMs: 60_000 });
  if (!rate.success) return rateLimitResponse(rate);

  const { token } = await params;
  if (!isPlausibleToken(token)) return NextResponse.json({ error: "Not found." }, { status: 404 });

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  if (!body || typeof body !== "object") return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  const { action, email, code } = body as Record<string, unknown>;
  if (typeof action !== "string") return NextResponse.json({ error: "action is required." }, { status: 400 });

  const admin = createAdminPgDb();
  const { data: room } = await admin
    .from("data_rooms")
    .select("id, account_id, title, gate_type, status, expires_at")
    .eq("token_hash", hashToken(token))
    .maybeSingle();

  if (!room || room.status !== "active") return NextResponse.json({ error: "Not found." }, { status: 404 });
  if (room.expires_at && new Date(room.expires_at) <= new Date()) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }
  if (!(await shareEnabled(admin, room.account_id))) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  if (action === "submit_email") {
    if (room.gate_type !== "email") return NextResponse.json({ error: "This room does not use an email gate." }, { status: 400 });
    if (typeof email !== "string" || !VALID_EMAIL.test(email)) {
      return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
    }
    await admin.from("data_room_secrets")
      .update({ gate_email: email.toLowerCase(), gate_email_at: new Date().toISOString() })
      .eq("data_room_id", room.id);
    return issueSession(room.id);
  }

  if (action === "request_otp") {
    if (room.gate_type !== "otp") return NextResponse.json({ error: "This room does not use an OTP gate." }, { status: 400 });
    if (typeof email !== "string" || !VALID_EMAIL.test(email)) {
      return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
    }
    const otp = generateOtp();
    const otpHash = hashOtp(otp, room.id);
    const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();
    await admin.from("data_room_secrets")
      .update({ otp_hash: otpHash, otp_expires_at: expiresAt, otp_attempts: 0, gate_email: email.toLowerCase() })
      .eq("data_room_id", room.id);
    void sendRoomOtpEmail({ to: email, otp, roomTitle: room.title, accountId: room.account_id }).catch(() => {});
    return NextResponse.json({ ok: true });
  }

  if (action === "verify_otp") {
    if (room.gate_type !== "otp") return NextResponse.json({ error: "This room does not use an OTP gate." }, { status: 400 });
    if (typeof code !== "string" || !/^\d{6}$/.test(code)) {
      return NextResponse.json({ error: "Enter the 6-digit code." }, { status: 400 });
    }
    const { data: secrets } = await admin.from("data_room_secrets")
      .select("otp_hash, otp_expires_at, otp_attempts")
      .eq("data_room_id", room.id)
      .maybeSingle();
    if (!secrets?.otp_hash) return NextResponse.json({ error: "Request a new code." }, { status: 400 });
    if (secrets.otp_expires_at && new Date(secrets.otp_expires_at) <= new Date()) {
      return NextResponse.json({ error: "The code has expired. Request a new one." }, { status: 400 });
    }
    if ((secrets.otp_attempts ?? 0) >= OTP_MAX_ATTEMPTS) {
      return NextResponse.json({ error: "Too many attempts. Request a new code." }, { status: 400 });
    }
    if (!otpMatches(secrets.otp_hash, code, room.id)) {
      await admin.from("data_room_secrets")
        .update({ otp_attempts: (secrets.otp_attempts ?? 0) + 1 })
        .eq("data_room_id", room.id);
      return NextResponse.json({ error: "Incorrect code. Try again." }, { status: 400 });
    }
    await admin.from("data_room_secrets")
      .update({ otp_hash: null, otp_expires_at: null, otp_attempts: 0 })
      .eq("data_room_id", room.id);
    return issueSession(room.id);
  }

  return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
}

async function sendRoomOtpEmail({ to, otp, roomTitle, accountId }: { to: string; otp: string; roomTitle: string; accountId: string }) {
  const productName = process.env.NEXT_PUBLIC_APP_NAME?.trim() || "Halo";
  function esc(s: string) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  const html = `<p>Your verification code for <strong>${esc(roomTitle)}</strong>:</p>
<p style="font-size:32px;font-weight:bold;letter-spacing:6px;font-family:monospace">${otp}</p>
<p>This code expires in 10 minutes.</p>
<p style="color:#666;font-size:12px">Sent via ${esc(productName)}</p>`;
  const text = `Your verification code for "${roomTitle}": ${otp}\n\nExpires in 10 minutes.`;
  await sendWorkspaceEmail(
    accountId,
    () => ({ subject: `Your access code: ${otp}`, html, text, to }),
    realWorkspaceMailDeps,
  );
}
