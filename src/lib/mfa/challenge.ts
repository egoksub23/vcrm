/**
 * Proof that a sign-in passed its second step.
 *
 * Each password sign-in that needs one gets a random challenge id in its signed
 * session token. When the server accepts a code (or a trusted device) it writes
 * that id to security_events; the session is unlocked only if the row is there.
 */

import type { Sql } from "postgres";
import { getPool } from "@/lib/postgres/client";

const PASSED_EVENT = "mfa_verified";

/** Record that this sign-in passed. Throws if it cannot be saved: without the row nobody gets in. */
export async function passChallenge(
  sql: Sql,
  args: { userId: string; accountId: string | null; challenge: string; method: "email" | "totp" | "trusted_device" },
): Promise<void> {
  await sql`
    INSERT INTO security_events (user_id, account_id, event_type, metadata)
    VALUES (${args.userId}, ${args.accountId}, ${PASSED_EVENT},
            jsonb_build_object('challenge', ${args.challenge}::text, 'method', ${args.method}::text))
  `;
}

/** Whether this user passed this very sign-in. False on any error, so a failure never lets anyone in. */
export async function hasPassedChallenge(userId: string, challenge: string): Promise<boolean> {
  try {
    const rows = await getPool()`
      SELECT 1 FROM security_events
       WHERE user_id = ${userId}
         AND event_type = ${PASSED_EVENT}
         AND metadata->>'challenge' = ${challenge}
         AND created_at > NOW() - INTERVAL '15 minutes'
       LIMIT 1
    `;
    return rows.length > 0;
  } catch (err) {
    console.error("[mfa] could not check the challenge:", err);
    return false;
  }
}
