-- 243_telegram_line_channels.sql
--
-- Adds Telegram and LINE as inbound/outbound channels:
--   1. telegram_config — one bot per workspace
--   2. line_config — one LINE Official Account per workspace
--   3. contacts.telegram_chat_id — Telegram chat/user id
--   4. contacts.line_uid — LINE user id
--   5. Widen messages.channel_type and conversations.last_channel_type
--      CHECK constraints to include 'telegram' and 'line'

-- ── Telegram config ──────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.telegram_config (
  id                   UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id           UUID        NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  bot_token_enc        TEXT        NOT NULL,
  webhook_secret_enc   TEXT        NOT NULL,
  bot_username         TEXT,
  enabled              BOOLEAN     NOT NULL DEFAULT TRUE,
  connected_by_user_id UUID        REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT telegram_config_account_id_key UNIQUE (account_id)
);

ALTER TABLE public.telegram_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS telegram_config_select ON public.telegram_config;
DROP POLICY IF EXISTS telegram_config_insert ON public.telegram_config;
DROP POLICY IF EXISTS telegram_config_update ON public.telegram_config;
DROP POLICY IF EXISTS telegram_config_delete ON public.telegram_config;

CREATE POLICY telegram_config_select ON public.telegram_config
  FOR SELECT USING (has_capability(account_id, 'channels.manage'));
CREATE POLICY telegram_config_insert ON public.telegram_config
  FOR INSERT WITH CHECK (has_capability(account_id, 'channels.manage'));
CREATE POLICY telegram_config_update ON public.telegram_config
  FOR UPDATE USING (has_capability(account_id, 'channels.manage'));
CREATE POLICY telegram_config_delete ON public.telegram_config
  FOR DELETE USING (has_capability(account_id, 'channels.manage'));

-- ── LINE config ───────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.line_config (
  id                        UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id                UUID        NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  channel_access_token_enc  TEXT        NOT NULL,
  channel_secret_enc        TEXT        NOT NULL,
  enabled                   BOOLEAN     NOT NULL DEFAULT TRUE,
  connected_by_user_id      UUID        REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT line_config_account_id_key UNIQUE (account_id)
);

ALTER TABLE public.line_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS line_config_select ON public.line_config;
DROP POLICY IF EXISTS line_config_insert ON public.line_config;
DROP POLICY IF EXISTS line_config_update ON public.line_config;
DROP POLICY IF EXISTS line_config_delete ON public.line_config;

CREATE POLICY line_config_select ON public.line_config
  FOR SELECT USING (has_capability(account_id, 'channels.manage'));
CREATE POLICY line_config_insert ON public.line_config
  FOR INSERT WITH CHECK (has_capability(account_id, 'channels.manage'));
CREATE POLICY line_config_update ON public.line_config
  FOR UPDATE USING (has_capability(account_id, 'channels.manage'));
CREATE POLICY line_config_delete ON public.line_config
  FOR DELETE USING (has_capability(account_id, 'channels.manage'));

-- ── Contact columns ───────────────────────────────────────────────────────────

ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS telegram_chat_id TEXT;
ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS line_uid TEXT;

-- Partial unique indexes so each chat / user maps to one contact per account
CREATE UNIQUE INDEX IF NOT EXISTS contacts_telegram_chat_id_account_idx
  ON public.contacts (account_id, telegram_chat_id)
  WHERE telegram_chat_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS contacts_line_uid_account_idx
  ON public.contacts (account_id, line_uid)
  WHERE line_uid IS NOT NULL;

-- ── Widen CHECK constraints ───────────────────────────────────────────────────

ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_channel_type_check;
ALTER TABLE public.messages ADD CONSTRAINT messages_channel_type_check
  CHECK (channel_type IN (
    'whatsapp', 'web_widget', 'messenger', 'instagram',
    'email', 'gmail', 'vircle_chat', 'telegram', 'line'
  ));

ALTER TABLE public.conversations DROP CONSTRAINT IF EXISTS conversations_last_channel_type_check;
ALTER TABLE public.conversations ADD CONSTRAINT conversations_last_channel_type_check
  CHECK (last_channel_type IN (
    'whatsapp', 'web_widget', 'messenger', 'instagram',
    'email', 'gmail', 'vircle_chat', 'telegram', 'line'
  ));
