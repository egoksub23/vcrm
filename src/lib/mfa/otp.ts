/**
 * Email OTP utilities.
 * Generates, hashes, and verifies 6-digit one-time codes stored in mfa_otp_codes.
 */

import { randomInt, randomBytes, createHash } from "crypto";
import bcrypt from "bcryptjs";
import type { Sql } from "postgres";

const MAX_ATTEMPTS = 5;
const CODE_DIGITS = 6;

/** Generate a cryptographically random 6-digit OTP string. */
export function generateOtp(): string {
  return String(randomInt(0, 1_000_000)).padStart(CODE_DIGITS, "0");
}

/** Store a new OTP code for the user. Invalidates any existing unused codes. */
export async function storeOtp(
  sql: Sql,
  userId: string,
  code: string,
  ttlSeconds: number,
  purpose = "login",
): Promise<string> {
  const hash = await bcrypt.hash(code, 10);
  // Expire any previous unused codes for this user+purpose
  await sql`
    UPDATE mfa_otp_codes
       SET used_at = NOW()
     WHERE user_id  = ${userId}
       AND purpose  = ${purpose}
       AND used_at  IS NULL
       AND expires_at > NOW()
  `;
  const rows = await sql`
    INSERT INTO mfa_otp_codes (user_id, code_hash, purpose, expires_at)
    VALUES (${userId}, ${hash}, ${purpose}, ${new Date(Date.now() + ttlSeconds * 1000)})
    RETURNING id
  ` as unknown as Array<{ id: string }>;
  return rows[0].id;
}

/** Verify a submitted code. Returns true and marks it used, or false if invalid/expired. */
export async function verifyOtp(
  sql: Sql,
  userId: string,
  submitted: string,
  purpose = "login",
): Promise<{ ok: boolean; reason?: "expired" | "wrong" | "max_attempts" }> {
  // Find the most recent unused code
  const rows = await sql`
    SELECT id, code_hash, attempts, expires_at
      FROM mfa_otp_codes
     WHERE user_id  = ${userId}
       AND purpose  = ${purpose}
       AND used_at  IS NULL
     ORDER BY created_at DESC
     LIMIT 1
  ` as unknown as Array<{ id: string; code_hash: string; attempts: number; expires_at: Date }>;

  if (rows.length === 0) return { ok: false, reason: "expired" };
  const row = rows[0];

  if (new Date() > row.expires_at) return { ok: false, reason: "expired" };
  if (row.attempts >= MAX_ATTEMPTS) return { ok: false, reason: "max_attempts" };

  const match = await bcrypt.compare(submitted, row.code_hash);
  if (!match) {
    await sql`
      UPDATE mfa_otp_codes SET attempts = attempts + 1 WHERE id = ${row.id}
    `;
    return { ok: false, reason: "wrong" };
  }

  await sql`UPDATE mfa_otp_codes SET used_at = NOW() WHERE id = ${row.id}`;
  return { ok: true };
}

// ── Trusted device tokens ──────────────────────────────────────────────────

/** Generate a random trusted-device token. Returns [token, hash] where token
 *  goes in the cookie and hash is stored in the DB. */
export function generateDeviceToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("hex");
  const hash = createHash("sha256").update(token).digest("hex");
  return { token, hash };
}

/** Check if a device token is trusted. Returns the account_id it's valid for. */
export async function verifyDeviceToken(
  sql: Sql,
  userId: string,
  token: string,
): Promise<{ valid: boolean; accountId?: string }> {
  const hash = createHash("sha256").update(token).digest("hex");
  const rows = await sql`
    SELECT account_id FROM mfa_trusted_devices
     WHERE user_id    = ${userId}
       AND token_hash = ${hash}
       AND expires_at > NOW()
     LIMIT 1
  ` as unknown as Array<{ account_id: string }>;

  if (rows.length === 0) return { valid: false };
  return { valid: true, accountId: rows[0].account_id };
}

/** Store a trusted device token in the DB. */
export async function storeTrustedDevice(
  sql: Sql,
  userId: string,
  accountId: string,
  hash: string,
  days: number,
): Promise<void> {
  await sql`
    INSERT INTO mfa_trusted_devices (user_id, account_id, token_hash, expires_at)
    VALUES (${userId}, ${accountId}, ${hash}, NOW() + (${days} || ' days')::interval)
    ON CONFLICT (token_hash) DO NOTHING
  `;
}

/** Clear all trusted devices for a user (force-logout from all trusted computers). */
export async function clearTrustedDevices(sql: Sql, userId: string, accountId?: string): Promise<void> {
  if (accountId) {
    await sql`DELETE FROM mfa_trusted_devices WHERE user_id = ${userId} AND account_id = ${accountId}`;
  } else {
    await sql`DELETE FROM mfa_trusted_devices WHERE user_id = ${userId}`;
  }
}
