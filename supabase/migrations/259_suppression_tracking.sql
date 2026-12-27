-- Track where each suppression rule came from (settings panel vs. inbox quick-add)
ALTER TABLE email_suppression_rules
  ADD COLUMN IF NOT EXISTS added_from       text NOT NULL DEFAULT 'settings',
  ADD COLUMN IF NOT EXISTS added_from_description text;

-- Track which conversations were auto-closed by a soft suppression rule.
-- ON DELETE SET NULL: deleting the rule reopens conversations handled in the API layer,
-- but the FK is still cleaned up safely if a row is deleted outside the API.
ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS suppressed_by_rule_id uuid
    REFERENCES email_suppression_rules(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS conversations_suppressed_by_rule_idx
  ON conversations(suppressed_by_rule_id)
  WHERE suppressed_by_rule_id IS NOT NULL;
