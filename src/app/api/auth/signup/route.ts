import { NextResponse } from "next/server";
import bcrypt from "bcryptjs";
import { hashInviteToken } from "@/lib/auth/invitations";
import { storeConfirmationToken } from "@/lib/auth/tokens";
import { buildConfirmEmail } from "@/lib/email/password-reset-email";
import { sendWorkspaceEmail } from "@/lib/email/workspace-mail";
import { clientIp } from "@/lib/net/client-ip";
import { getPool } from "@/lib/postgres/client";
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from "@/lib/rate-limit";

function getBaseUrl(request: Request): string {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  if (forwardedHost) return `${forwardedProto || "https"}://${forwardedHost}`;
  return new URL(request.url).origin;
}

/** The workspace whose mailbox sends the mail: the one that invited them, else their own new one (which has none yet, so the platform sender). */
async function sendingAccount(userId: string, email: string, inviteToken: string | null): Promise<string | null> {
  const sql = getPool();
  const rows = await sql`
    SELECT COALESCE(
      (SELECT i.account_id
         FROM public.account_invitations i
        WHERE i.accepted_at IS NULL
          AND i.expires_at > NOW()
          AND (i.token_hash = ${inviteToken ? hashInviteToken(inviteToken) : ""} OR i.id = public.find_pending_email_invitation(${email}))
        LIMIT 1),
      (SELECT p.account_id FROM public.profiles p WHERE p.user_id = ${userId})) AS account_id
  ` as unknown as Array<{ account_id: string | null }>;
  return rows[0]?.account_id ?? null;
}

// Creates a login in our own auth.users table with a bcrypt password; the
// handle_new_user trigger creates the profile. The email starts unconfirmed:
// the login cannot be used, and joins no workspace that invited the address,
// until its owner opens the link we mail and signs in with the password.
export async function POST(request: Request) {
  const byIp = checkRateLimit(`signup:${clientIp(request.headers)}`, RATE_LIMITS.signup);
  if (!byIp.success) return rateLimitResponse(byIp);

  try {
    const body = (await request.json().catch(() => null)) as {
      email?: unknown;
      password?: unknown;
      fullName?: unknown;
      inviteToken?: unknown;
    } | null;
    const email = typeof body?.email === "string" ? body.email.trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    const fullName = typeof body?.fullName === "string" ? body.fullName : "";
    const inviteToken = typeof body?.inviteToken === "string" && body.inviteToken ? body.inviteToken : null;
    if (!email || !password) {
      return NextResponse.json({ error: "Email and password required" }, { status: 400 });
    }
    const byEmail = checkRateLimit(`signup-email:${email.toLowerCase()}`, RATE_LIMITS.signup);
    if (!byEmail.success) return rateLimitResponse(byEmail);

    const sql = getPool();
    const existing = await sql`
      SELECT id, email_confirmed_at IS NOT NULL AS confirmed FROM auth.users
       WHERE LOWER(email) = LOWER(${email})
         AND deleted_at IS NULL
       LIMIT 1
    ` as unknown as Array<{ id: string; confirmed: boolean }>;
    // A login in use: answer as for a new one, so as not to tell that it exists.
    if (existing[0]?.confirmed) return NextResponse.json({ success: true });

    const encryptedPassword = await bcrypt.hash(password, 10);
    // sql.json, not JSON.stringify + ::jsonb: that stores a JSON string, and the
    // sign-up triggers then find neither the name nor the invitation in it.
    const meta = sql.json({ full_name: fullName, ...(inviteToken ? { invite_token: inviteToken } : {}) });

    let userId: string;
    if (existing.length > 0) {
      // Signed up before and never confirmed: start again with this password. The new link replaces the old one.
      userId = existing[0].id;
      await sql`
        UPDATE auth.users
           SET encrypted_password = ${encryptedPassword}, raw_user_meta_data = ${meta}, updated_at = NOW()
         WHERE id = ${userId}
           AND email_confirmed_at IS NULL
      `;
    } else {
      const created = await sql`
        INSERT INTO auth.users (
          id, instance_id, aud, role, email, encrypted_password,
          email_confirmed_at, raw_user_meta_data, raw_app_meta_data,
          created_at, updated_at, is_anonymous, is_sso_user
        ) VALUES (
          gen_random_uuid(),
          '00000000-0000-0000-0000-000000000000',
          'authenticated', 'authenticated',
          ${email}, ${encryptedPassword},
          NULL, ${meta}, '{}'::jsonb,
          NOW(), NOW(), false, false
        )
        RETURNING id
      ` as unknown as Array<{ id: string }>;
      userId = created[0].id;
    }

    const query = new URLSearchParams({ confirm: await storeConfirmationToken(userId) });
    if (inviteToken) query.set("invite", inviteToken);
    const url = `${getBaseUrl(request)}/login?${query}`;

    const accountId = await sendingAccount(userId, email, inviteToken);
    const result = accountId ? await sendWorkspaceEmail(accountId, { to: email, ...buildConfirmEmail(url) }) : null;
    if (result?.status !== "sent") {
      // The link is useless without the password, so an operator may pass it on from the log.
      console.warn("[POST /api/auth/signup] confirmation email not sent:", result?.detail ?? "no workspace", "— link for", email, "→", url);
      return NextResponse.json(
        { error: "We could not send the confirmation email. Try again later, or ask your administrator.", code: "email_not_sent" },
        { status: 503 },
      );
    }
    return NextResponse.json({ success: true });
  } catch (err) {
    // enforce_invite_only_signup (migration 134)
    if ((err as { code?: string } | null)?.code === "42501") {
      return NextResponse.json({ error: "Sign-up is by invitation only", code: "invite_only" }, { status: 403 });
    }
    console.error("[POST /api/auth/signup] error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
