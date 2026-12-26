-- Migration 254: Email sender suppression rules
--
-- Allows accounts to suppress incoming emails from specific senders,
-- domains, or wildcard domain patterns. Two modes:
--   hard  = never create a conversation (swallowed at ingest)
--   soft  = create conversation but immediately close it (hidden from inbox)

CREATE TABLE email_suppression_rules (
  id              UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID        NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  pattern         TEXT        NOT NULL,
  pattern_type    TEXT        NOT NULL CHECK (pattern_type IN ('email', 'domain', 'wildcard')),
  mode            TEXT        NOT NULL CHECK (mode IN ('hard', 'soft')),
  reason          TEXT,
  created_by      UUID        REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ON email_suppression_rules(account_id);
CREATE UNIQUE INDEX ON email_suppression_rules(account_id, lower(pattern));

ALTER TABLE email_suppression_rules ENABLE ROW LEVEL SECURITY;

CREATE POLICY "account members can manage email suppression rules"
  ON email_suppression_rules FOR ALL
  USING (
    account_id = (SELECT account_id FROM profiles WHERE user_id = auth.uid())
  );
