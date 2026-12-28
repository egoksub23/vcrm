// ============================================================
// /api/account/invitations
//
//   GET  — list outstanding (un-redeemed, non-expired) invites.
//   POST — create a new invite link.
//
// Both need the `members.invite` capability (admins by default). The list endpoint is what the Members tab uses to
// populate the "Pending invitations" section; create is what the
// "Invite member" dialog calls.
//
// IMPORTANT: the plaintext token is returned exactly ONCE — in
// the POST response. We store only the SHA-256 hash on the row,
// so neither GET nor a future PATCH can ever resurface the
// link. The admin sees it in the creation modal, copies it, and
// shares it via WhatsApp/Slack/whatever they like. If they
// dismiss the modal without copying, the only recourse is to
// revoke and re-issue.
//
// When `email` is set, POST also emails the link to that address and
// stamps `email_sent_at` (migration 109) on success — via Resend
// (RESEND_API_KEY, see src/lib/email/resend.ts) when configured,
// otherwise falling back to the account's own connected Microsoft 365
// mailbox if one is connected, enabled, and not needing reauth (see
// src/lib/email/invitation-email.ts). Best-effort: neither sender
// being usable never fails invite creation — the admin still gets the
// link back to share manually, same as before this existed.
// ============================================================

import { NextResponse } from "next/server";

import { requireCapability, toErrorResponse } from "@/lib/auth/account";
import { parseAddonRoleIds } from "@/lib/auth/addon-roles";
import {
  clampExpiryDays,
  generateInviteToken,
  inviteExpiresAt,
  inviteUrl,
} from "@/lib/auth/invitations";
import { isAccountRole, roleRank } from "@/lib/auth/roles";
import { sendInvitationEmail } from "@/lib/email/invitation-email";
import { limitFor } from "@/lib/platform/features";
import { parseInviteTeamIds } from "@/lib/teams/team-ids";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";

// Resolve the base URL we publish invite links under.
//
// Resolution order, first match wins:
//
//   1. `NEXT_PUBLIC_SITE_URL` — admin's explicit config. Trumps
//      everything; if you set this, that's where links point.
//   2. `X-Forwarded-Host` (+ `X-Forwarded-Proto`) — set by every
//      reverse proxy in front of the app: Hostinger Managed
//      Node.js, Vercel, Cloudflare, nginx. This is what makes
//      invite links Just Work in production without forcing the
//      operator to set an env var.
//   3. `Host` header + the protocol the request arrived on —
//      bare deployments without a proxy.
//   4. Last-resort marketing-site fallback. Only hit if the
//      request has no Host header at all, which is essentially
//      impossible from a real browser. Logs a warning so the
//      operator can spot the misconfig.
//
// Defense-in-depth: `ALLOWED_INVITE_HOSTS`
//
//   The request-header path (#2 and #3 above) trusts whatever
//   hostname the client (or proxy) puts in the header. On a
//   typical proxied deploy (Vercel / Hostinger / Cloudflare) the
//   proxy overwrites these so they're trustworthy. On a bare
//   deployment exposed to the public internet, an attacker could
//   POST directly with a crafted `Host: phishing.example` and
//   receive an invite URL pointing at their site.
//
//   When `ALLOWED_INVITE_HOSTS` is set (comma-separated hostnames),
//   we validate the derived host against the list. Anything not
//   on the list falls through to the first allow-listed host with a
//   loud console.warn. Operators who care about this attack
//   surface should set this to their canonical hostnames; everyone
//   else gets today's permissive behavior.
//
// An older version hard-defaulted to a fixed marketing domain, which
// 404s on `/join/<token>` and is wrong for every other deployment. This
// resolution chain never names a domain that is not the deployment's own.
function parseAllowedHosts(): readonly string[] | null {
  const raw = process.env.ALLOWED_INVITE_HOSTS?.trim();
  if (!raw) return null;
  const list = raw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return list.length > 0 ? list : null;
}

function isHostAllowed(
  hostname: string,
  allowList: readonly string[] | null,
): boolean {
  if (!allowList) return true; // No allow-list → permissive (legacy behavior).
  return allowList.includes(hostname.toLowerCase());
}

function getBaseUrl(request: Request): string {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");

  const allowList = parseAllowedHosts();
  const forwardedHost = request.headers
    .get("x-forwarded-host")
    ?.split(",")[0]
    ?.trim();
  const forwardedProto = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim();
  if (forwardedHost && isHostAllowed(forwardedHost, allowList)) {
    return `${forwardedProto || "https"}://${forwardedHost}`;
  }

  const host = request.headers.get("host")?.trim();
  if (host && isHostAllowed(host, allowList)) {
    // The protocol on `request.url` is whatever the framework saw —
    // reliable for bare deployments where no proxy is rewriting it.
    const reqProto = new URL(request.url).protocol.replace(":", "");
    return `${reqProto}://${host}`;
  }

  // We fall through here when EITHER no Host header was present at
  // all (essentially impossible from a real browser) OR an
  // ALLOWED_INVITE_HOSTS list was set and neither candidate matched
  // it. The warning is the operator's signal that someone is
  // probing the API with a spoofed Host header.
  if (allowList && (forwardedHost || host)) {
    console.warn(
      "[POST /api/account/invitations] rejected non-allow-listed host:",
      { forwardedHost, host, allowList },
    );
  } else {
    console.warn(
      "[POST /api/account/invitations] could not derive base URL from request; falling back to marketing domain",
    );
  }
  // Last resort. With an allow-list the first canonical host is the safe
  // answer (a spoofed Host header must not be able to steer the link);
  // without one this request's own origin is the only thing left. Never
  // a third party's domain.
  if (allowList && allowList.length > 0) return `https://${allowList[0]}`;
  return new URL(request.url).origin;
}

const MAX_LABEL_LEN = 80;

// Same shape the DB CHECK (migration 108) enforces — checked here too
// so a malformed email gets a clear 400 instead of a raw constraint
// violation.
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export async function GET() {
  try {
    const ctx = await requireCapability("members.invite");

    const { data, error } = await ctx.supabase
      .from("account_invitations")
      .select(
        "id, role, custom_role_id, label, email, email_sent_at, team_ids, addon_role_ids, created_by_user_id, created_at, expires_at, accepted_at, accepted_by_user_id",
      )
      .eq("account_id", ctx.accountId)
      .is("accepted_at", null)
      .gt("expires_at", new Date().toISOString())
      .order("created_at", { ascending: false });

    if (error) {
      console.error("[GET /api/account/invitations] fetch error:", error);
      return NextResponse.json(
        { error: "Failed to load invitations" },
        { status: 500 },
      );
    }

    return NextResponse.json({ invitations: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireCapability("members.invite");

    // 30/min per user. The Members tab is a clicks-only UI so any
    // legitimate admin is far below this; the cap exists to keep
    // a script run in a loop or a compromised admin session from
    // flooding `account_invitations` with rows.
    const limit = checkRateLimit(
      `admin:inviteCreate:${ctx.userId}`,
      RATE_LIMITS.adminAction,
    );
    if (!limit.success) return rateLimitResponse(limit);

    const body = (await request.json().catch(() => null)) as
      | {
          role?: unknown;
          customRoleId?: unknown;
          expiresInDays?: unknown;
          label?: unknown;
          teamIds?: unknown;
          email?: unknown;
          addonRoleIds?: unknown;
        }
      | null;

    const role = body?.role;
    if (!isAccountRole(role) || role === "owner") {
      // The DB CHECK already rejects 'owner', but failing fast
      // here gives a clearer 400 than the eventual constraint
      // violation surfaced as a 500.
      return NextResponse.json(
        { error: "'role' must be one of admin, agent, viewer" },
        { status: 400 },
      );
    }

    // Nobody may invite someone to a role at or above their own (an
    // Admin can invite agent/viewer, an Owner admin/agent/viewer). The
    // database trigger on account_invitations is the backstop; this
    // gives a clear 403 before the insert.
    if (roleRank(role) >= roleRank(ctx.role)) {
      return NextResponse.json(
        {
          error: `You cannot invite someone to the '${role}' role: it is at or above your own role ('${ctx.role}')`,
        },
        { status: 403 },
      );
    }

    // Optional (migration 112): the invite carries a custom role
    // instead of a bare built-in one. Its base_role must match `role`
    // exactly — the enforce_invitation_role_below_inviter trigger
    // re-checks this too (defense in depth), but failing fast here
    // gives a clearer 400.
    let customRoleId: string | null = null;
    if (typeof body?.customRoleId === "string" && body.customRoleId.trim() !== "") {
      const { data: customRole } = await ctx.supabase
        .from("account_roles")
        .select("id, base_role")
        .eq("id", body.customRoleId)
        .eq("account_id", ctx.accountId)
        .maybeSingle();
      if (!customRole || customRole.base_role !== role) {
        return NextResponse.json({ error: "That role could not be found" }, { status: 400 });
      }
      customRoleId = customRole.id;
    }

    const expiresInDaysRaw = body?.expiresInDays;
    // `clampExpiryDays` tolerates undefined / NaN / negatives by
    // collapsing to the safe default, so we just pass the raw
    // value through after a type narrow.
    const expiresInDays =
      typeof expiresInDaysRaw === "number" ? expiresInDaysRaw : undefined;
    const expiryDays = clampExpiryDays(expiresInDays);
    const expiresAt = inviteExpiresAt(expiryDays);

    let label: string | null = null;
    if (typeof body?.label === "string") {
      const trimmed = body.label.trim();
      if (trimmed.length > MAX_LABEL_LEN) {
        return NextResponse.json(
          { error: `Label must be ${MAX_LABEL_LEN} characters or fewer` },
          { status: 400 },
        );
      }
      label = trimmed === "" ? null : trimmed;
    }

    // Teams the new member joins when they redeem the link. Only the
    // shape is checked here; the database trigger keeps just the teams of
    // this account, and the redeem function ignores any deleted since.
    const teams = parseInviteTeamIds(body?.teamIds);
    if (!teams.ok) {
      return NextResponse.json({ error: teams.error }, { status: 400 });
    }

    // Add-on roles (migration 191) the new member gets when they accept. Only the shape is checked here; the database trigger keeps just this
    // workspace's roles and refuses one that holds a permission the inviter does not hold themselves.
    const addons = parseAddonRoleIds(body?.addonRoleIds);
    if (!addons.ok) {
      return NextResponse.json({ error: addons.error }, { status: 400 });
    }

    // Optional (migration 108) — when set, this invite auto-joins that
    // exact, verified email the moment it signs in (including via
    // Google/Microsoft SSO — no link click needed), and the link itself
    // is additionally scoped to it. Normalized to lowercase; matching is
    // already case-insensitive at the DB layer, but a consistent stored
    // casing keeps the Members list readable.
    let email: string | null = null;
    if (typeof body?.email === "string" && body.email.trim() !== "") {
      const trimmed = body.email.trim().toLowerCase();
      if (!EMAIL_RE.test(trimmed)) {
        return NextResponse.json(
          { error: "That doesn't look like a valid email address" },
          { status: 400 },
        );
      }
      email = trimmed;
    }

    // Seat limit set by the platform operator (migration 132, `limits.seats`).
    // Members plus still-open invitations count, so a burst of invites
    // cannot be redeemed past the cap. No limit = no extra queries.
    const seatLimit = limitFor(ctx.platform, "seats");
    if (seatLimit !== null) {
      const [{ count: members }, { count: pending }] = await Promise.all([
        ctx.supabase
          .from("profiles")
          .select("id", { count: "exact", head: true })
          .eq("account_id", ctx.accountId),
        ctx.supabase
          .from("account_invitations")
          .select("id", { count: "exact", head: true })
          .eq("account_id", ctx.accountId)
          .is("accepted_at", null)
          .gt("expires_at", new Date().toISOString()),
      ]);
      const used = (members ?? 0) + (pending ?? 0);
      if (used >= seatLimit) {
        return NextResponse.json(
          {
            error: `Seat limit reached: ${used} of ${seatLimit} seats are in use (members plus pending invitations). Contact support to add more.`,
            code: "seat_limit_reached",
          },
          { status: 409 },
        );
      }
    }

    // The one-pending-invite-per-email index (migration 108) has no expiry
    // condition, and the pending list hides expired rows, so a dead invite
    // would block a new one with nothing on screen to revoke. Clear it first.
    if (email) {
      const { error: staleError } = await ctx.supabase
        .from("account_invitations")
        .delete()
        .eq("account_id", ctx.accountId)
        .eq("email", email)
        .is("accepted_at", null)
        .lte("expires_at", new Date().toISOString());
      if (staleError) {
        console.error("[POST /api/account/invitations] expired invite cleanup error:", staleError);
      }
    }

    const { token, hash } = generateInviteToken();

    const { data, error } = await ctx.supabase
      .from("account_invitations")
      .insert({
        account_id: ctx.accountId,
        token_hash: hash,
        role,
        custom_role_id: customRoleId,
        created_by_user_id: ctx.userId,
        label,
        email,
        team_ids: teams.ids,
        addon_role_ids: addons.value,
        expires_at: expiresAt.toISOString(),
      })
      .select("id, role, custom_role_id, label, email, team_ids, addon_role_ids, expires_at, created_at")
      .single();

    if (error || !data) {
      if (error?.code === "23505") {
        return NextResponse.json(
          { error: "There is already a pending invitation for this email" },
          { status: 409 },
        );
      }
      // the add-on rules in the database (migration 191): another workspace's role, or one with a permission the inviter does not hold
      if (error?.code === "22023" || error?.code === "42501") {
        return NextResponse.json({ error: error.message }, { status: error.code === "42501" ? 403 : 400 });
      }
      console.error("[POST /api/account/invitations] insert error:", error);
      return NextResponse.json(
        { error: "Failed to create invitation" },
        { status: 500 },
      );
    }

    const url = inviteUrl(token, getBaseUrl(request));

    // Best-effort — an email-delivery hiccup must never fail invite
    // creation, since the admin can always fall back to sharing `url`
    // themselves (unchanged from before this feature existed). Awaited
    // (not `after()`) because the result — sent, or not, and why —
    // feeds directly into what the create-invite dialog shows next.
    let emailSent = false;
    let emailError: string | null = null;
    let emailSentAt: string | null = null;
    if (email) {
      try {
        emailSent = await sendInvitationEmail({
          to: email,
          accountId: ctx.accountId,
          accountName: ctx.account.name,
          role,
          url,
          expiresInDays: expiryDays,
        });
        if (emailSent) {
          emailSentAt = new Date().toISOString();
          const { error: stampError } = await ctx.supabase
            .from("account_invitations")
            .update({ email_sent_at: emailSentAt })
            .eq("id", data.id);
          if (stampError) {
            console.error(
              "[POST /api/account/invitations] email_sent_at stamp error:",
              stampError,
            );
          }
        }
      } catch (err) {
        console.error("[POST /api/account/invitations] email send error:", err);
        emailError = err instanceof Error ? err.message : "Failed to send email";
      }
    }

    return NextResponse.json(
      {
        invitation: { ...data, email_sent_at: emailSentAt },
        // Plaintext payload — visible to the admin exactly once.
        token,
        url,
        expiresInDays: expiryDays,
        emailSent,
        emailError,
      },
      { status: 201 },
    );
  } catch (err) {
    return toErrorResponse(err);
  }
}
