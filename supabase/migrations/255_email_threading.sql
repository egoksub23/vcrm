-- Email threading: store RFC2822 Message-ID and Gmail threadId on messages
-- so inbound emails can be matched to existing conversations by reply chain.

ALTER TABLE messages ADD COLUMN IF NOT EXISTS email_message_id TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS email_thread_id  TEXT;

CREATE INDEX IF NOT EXISTS idx_messages_email_message_id
  ON messages (email_message_id)
  WHERE email_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_messages_email_thread_id
  ON messages (email_thread_id)
  WHERE email_thread_id IS NOT NULL;

-- Scalar helper: given an account and either a Gmail thread ID or a
-- RFC2822 Message-ID (from In-Reply-To), return the conversation that
-- already holds that thread's messages — or NULL when no match.
CREATE OR REPLACE FUNCTION find_email_thread_conversation(
  p_account_id      UUID,
  p_email_thread_id TEXT DEFAULT NULL,
  p_email_message_id TEXT DEFAULT NULL
) RETURNS UUID
LANGUAGE sql
STABLE
AS $$
  SELECT m.conversation_id
  FROM   messages m
  JOIN   conversations c ON c.id = m.conversation_id
  WHERE  c.account_id = p_account_id
    AND (
      (p_email_thread_id  IS NOT NULL AND m.email_thread_id  = p_email_thread_id)
      OR
      (p_email_message_id IS NOT NULL AND m.email_message_id = p_email_message_id)
    )
  ORDER BY m.created_at DESC
  LIMIT  1
$$;
