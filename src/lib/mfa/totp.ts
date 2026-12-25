/**
 * TOTP (Time-based One-Time Password) utilities.
 * Uses otplib for RFC 6238 compliance and crypto for secret encryption.
 * Secrets are stored encrypted in the DB (AES-256-GCM, key = AUTH_SECRET).
 */

import { generate, verify, generateSecret, generateURI } from "otplib";
import { createCipheriv, createDecipheriv, randomBytes, createHash } from "crypto";

// ── Secret generation ──────────────────────────────────────────────────────

export function generateTotpSecret(): string {
  return generateSecret({ length: 20 });
}

/** Build the otpauth:// URI consumed by authenticator apps. */
export function totpUri(secret: string, email: string, issuer = "Halo by Vircle"): string {
  return generateURI({ strategy: "totp", secret, label: email, issuer });
}

/** Verify a 6-digit token against a secret. Returns true if valid. */
export async function verifyTotp(token: string, secret: string): Promise<boolean> {
  try {
    const result = await verify({ strategy: "totp", token, secret });
    return typeof result === "object" ? result.valid : !!result;
  } catch {
    return false;
  }
}

// ── Secret encryption/decryption ─────────────────────────────────────────
// AES-256-GCM. The key is derived from AUTH_SECRET (must be ≥32 chars).
// Stored format: hex(iv):hex(authTag):hex(ciphertext)

function getEncKey(): Buffer {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET not set — cannot encrypt TOTP secret");
  return createHash("sha256").update(secret).digest();
}

export function encryptSecret(plaintext: string): string {
  const key = getEncKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${enc.toString("hex")}`;
}

export function decryptSecret(stored: string): string {
  const parts = stored.split(":");
  if (parts.length !== 3) throw new Error("Invalid encrypted TOTP secret format");
  const [ivHex, tagHex, encHex] = parts;
  const key = getEncKey();
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([
    decipher.update(Buffer.from(encHex, "hex")),
    decipher.final(),
  ]).toString("utf8");
}
