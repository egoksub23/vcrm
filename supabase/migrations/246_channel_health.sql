-- Migration 246: channel_webhook_events — per-channel health tracking
-- Records inbound webhook events (ok / error) so the Channel Health
-- dashboard can show 24-hour event counts and error rates per channel.
-- Rows are written via after() so they never block message delivery.

CREATE TABLE IF NOT EXISTS channel_webhook_events (
  id          uuid        DEFAULT gen_random_uuid() PRIMARY KEY,
  account_id  uuid        NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  channel     text        NOT NULL, -- 'whatsapp' | 'telegram' | 'line' | 'messenger' | 'instagram' | 'email' | etc.
  event_type  text        NOT NULL, -- 'message' | 'status' | 'error' | 'other'
  status      text        NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'error')),
  error_code  text,
  error_msg   text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Hot path: account + channel + time (health query filters on all three)
CREATE INDEX idx_channel_health_lookup
  ON channel_webhook_events (account_id, channel, created_at DESC);

-- Prune old events automatically — health only needs the last 24 hours.
-- A cron job can drop rows older than 7 days; for now we just cap the
-- SELECT in the query so the table stays small without a job.

-- RLS: users see only their own account's events.
ALTER TABLE channel_webhook_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY channel_health_select
  ON channel_webhook_events FOR SELECT
  USING (account_id IN (
    SELECT account_id FROM user_account_memberships WHERE user_id = auth.uid()
  ));

-- Inserts come from server-side admin client only (no user auth in webhook).
-- No INSERT policy needed — the app uses the admin client to write rows.
