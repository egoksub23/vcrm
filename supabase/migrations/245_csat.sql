-- Migration 245: AI behavioral flags + CSAT schema

-- AI triage + multi-language reply flags on ai_configs
ALTER TABLE ai_configs
  ADD COLUMN IF NOT EXISTS triage_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS reply_in_customer_language boolean NOT NULL DEFAULT true;

-- CSAT columns on accounts
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS csat_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS csat_message text,
  ADD COLUMN IF NOT EXISTS csat_scale smallint NOT NULL DEFAULT 5;

-- CSAT responses table
CREATE TABLE IF NOT EXISTS csat_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  score smallint NOT NULL CHECK (score >= 1 AND score <= 10),
  comment text,
  responded_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS csat_responses_account_id_idx ON csat_responses(account_id);
CREATE INDEX IF NOT EXISTS csat_responses_conversation_id_idx ON csat_responses(conversation_id);
CREATE INDEX IF NOT EXISTS csat_responses_responded_at_idx ON csat_responses(responded_at DESC);

ALTER TABLE csat_responses ENABLE ROW LEVEL SECURITY;

CREATE POLICY "account members can read csat responses"
  ON csat_responses FOR SELECT
  USING (
    account_id IN (
      SELECT account_id FROM profiles WHERE user_id = auth.uid()
    )
  );

-- Public endpoint (closing-survey link) can insert; account_id is validated by the route
CREATE POLICY "csat insert open"
  ON csat_responses FOR INSERT
  WITH CHECK (true);
