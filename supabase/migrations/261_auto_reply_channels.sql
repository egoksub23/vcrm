-- Split auto-reply into per-channel toggles (chat / email / social).
-- The old auto_reply_enabled column is kept as a computed OR for
-- backward-compat (ai-thread-banner reads it; migration 261 seeds the 3
-- new columns from it so existing accounts keep their setting).

ALTER TABLE ai_configs
  ADD COLUMN IF NOT EXISTS auto_reply_chat   boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_reply_email  boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_reply_social boolean NOT NULL DEFAULT false;

-- Seed chat from the existing master switch. Email and social are always
-- seeded false — those channels are draft-only (humans must hit Send).
UPDATE ai_configs SET
  auto_reply_chat   = auto_reply_enabled,
  auto_reply_email  = false,
  auto_reply_social = false;
