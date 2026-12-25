-- Migration 249: Multi-factor Authentication (MFA)
-- Adds workspace-level MFA config, per-user TOTP devices, email OTP codes,
-- trusted-device tokens, and a security event log.

-- ── Workspace MFA policy ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS workspace_mfa_config (
  account_id          UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  mfa_required        BOOLEAN NOT NULL DEFAULT false,
  allow_totp          BOOLEAN NOT NULL DEFAULT true,
  otp_ttl_seconds     INT     NOT NULL DEFAULT 600,   -- 10 minutes
  remember_device_days INT    NOT NULL DEFAULT 30,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ── Per-user TOTP device (one per workspace-user pair) ───────────────────
CREATE TABLE IF NOT EXISTS user_totp (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id       UUID NOT NULL REFERENCES accounts(id)   ON DELETE CASCADE,
  device_name      TEXT NOT NULL DEFAULT 'My phone',
  secret_encrypted TEXT NOT NULL,          -- AES-256-GCM encrypted base32 secret
  verified_at      TIMESTAMPTZ,            -- NULL until user confirms first code
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, account_id)
);

CREATE INDEX IF NOT EXISTS idx_user_totp_user ON user_totp(user_id);

-- ── Email OTP codes (short-lived) ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS mfa_otp_codes (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,               -- bcrypt hash of the 6-digit code
  purpose    TEXT NOT NULL DEFAULT 'login',
  attempts   INT  NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mfa_otp_user ON mfa_otp_codes(user_id);

-- ── Trusted devices ("Remember this computer") ───────────────────────────
CREATE TABLE IF NOT EXISTS mfa_trusted_devices (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES accounts(id)   ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,         -- SHA-256 of the random cookie token
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mfa_trusted_user ON mfa_trusted_devices(user_id, account_id);

-- ── Security events log ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS security_events (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id UUID REFERENCES accounts(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  metadata   JSONB,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_security_events_user ON security_events(user_id, created_at DESC);

-- ── Auto-update timestamp helper ────────────────────────────────────────
CREATE OR REPLACE FUNCTION update_workspace_mfa_config_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$;

DROP TRIGGER IF EXISTS trg_workspace_mfa_config_updated_at ON workspace_mfa_config;
CREATE TRIGGER trg_workspace_mfa_config_updated_at
  BEFORE UPDATE ON workspace_mfa_config
  FOR EACH ROW EXECUTE FUNCTION update_workspace_mfa_config_updated_at();
