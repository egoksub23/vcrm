-- ============================================================
-- 247_whatsapp_multi_number
--
-- Allow multiple WhatsApp phone numbers per account.
--
-- Previously: UNIQUE(account_id) → one number per workspace.
-- After:      UNIQUE(account_id, phone_number_id) → many numbers,
--             each globally unique by phone_number_id (migration 013).
--
-- New columns:
--   is_primary   — one per account should be true (the main inbound number).
--                  Existing rows are marked primary automatically.
--   display_name — Meta verified_name (e.g. "Acme Support") stored at
--                  connect time so we can show it without a live Meta call.
--   phone_number — E.164 phone string ("+601234567890") from Meta's
--                  phone object; stored for display, not routing.
-- ============================================================

-- 1. Drop the one-per-account unique constraint
ALTER TABLE whatsapp_config
  DROP CONSTRAINT IF EXISTS whatsapp_config_account_id_key;

-- 2. Add per-account-per-number unique constraint
--    (phone_number_id is already globally unique via migration 013;
--     this lets the same account reconnect the same number by updating
--     instead of inserting a duplicate.)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE tablename = 'whatsapp_config'
      AND indexname = 'whatsapp_config_account_phone_key'
  ) THEN
    CREATE UNIQUE INDEX whatsapp_config_account_phone_key
      ON whatsapp_config(account_id, phone_number_id);
  END IF;
END $$;

-- 3. New display columns
ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS is_primary   BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS display_name TEXT,
  ADD COLUMN IF NOT EXISTS phone_number TEXT;

-- 4. Mark all existing rows as primary (there was at most one per account)
UPDATE whatsapp_config SET is_primary = true WHERE is_primary = false;
