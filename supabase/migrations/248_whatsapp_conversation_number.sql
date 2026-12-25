-- ============================================================
-- 248_whatsapp_conversation_number
--
-- 247 let a workspace connect several WhatsApp numbers, but nothing
-- recorded WHICH number a customer wrote to, so a reply could leave from
-- another one. This adds that record. Apply 247 first.
--
--   conversations.whatsapp_phone_number_id  the number to reply from
--   messages.whatsapp_phone_number_id       the number a customer's
--                                           message arrived on (inbound only)
--   message_templates.waba_id               the WhatsApp Business Account
--                                           that owns the template
--
-- The first two hold Meta's phone_number_id, not a foreign key to
-- whatsapp_config: removing and reconnecting a number creates a new row,
-- and the conversations must still find it.
--
-- Safe to run twice.
-- ============================================================

BEGIN;

-- 1. Exactly one primary number per workspace. The first version of the
--    multi-number screen marked every added number primary: keep the oldest.
UPDATE whatsapp_config w
   SET is_primary = false
 WHERE w.is_primary
   AND w.id <> (
     SELECT k.id FROM whatsapp_config k
      WHERE k.account_id = w.account_id AND k.is_primary
      ORDER BY k.created_at, k.id
      LIMIT 1
   );

UPDATE whatsapp_config w
   SET is_primary = true
 WHERE NOT EXISTS (
     SELECT 1 FROM whatsapp_config p
      WHERE p.account_id = w.account_id AND p.is_primary
   )
   AND w.id = (
     SELECT k.id FROM whatsapp_config k
      WHERE k.account_id = w.account_id
      ORDER BY k.created_at, k.id
      LIMIT 1
   );

CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_config_one_primary_key
  ON whatsapp_config (account_id) WHERE is_primary;

-- 2. New columns
ALTER TABLE conversations     ADD COLUMN IF NOT EXISTS whatsapp_phone_number_id TEXT;
ALTER TABLE messages          ADD COLUMN IF NOT EXISTS whatsapp_phone_number_id TEXT;
ALTER TABLE message_templates ADD COLUMN IF NOT EXISTS waba_id TEXT;

-- 3. Existing WhatsApp conversations: where the workspace has one number,
--    that is the one they used. With several there is no way to tell, so
--    they stay empty (= the primary number) until the customer writes again.
--    Triggers are off so this does not touch updated_at or notify every
--    open inbox.
ALTER TABLE conversations DISABLE TRIGGER USER;

UPDATE conversations c
   SET whatsapp_phone_number_id = w.phone_number_id
  FROM whatsapp_config w
 WHERE w.account_id = c.account_id
   AND c.whatsapp_phone_number_id IS NULL
   AND (SELECT count(*) FROM whatsapp_config n WHERE n.account_id = c.account_id) = 1
   AND (
     c.last_channel_type = 'whatsapp'
     OR EXISTS (
       SELECT 1 FROM messages m
        WHERE m.conversation_id = c.id AND m.channel_type = 'whatsapp'
     )
   );

ALTER TABLE conversations ENABLE TRIGGER USER;

-- 4. Same for templates already synced from, or submitted to, Meta.
UPDATE message_templates t
   SET waba_id = w.waba_id
  FROM whatsapp_config w
 WHERE w.account_id = t.account_id
   AND t.waba_id IS NULL
   AND t.meta_template_id IS NOT NULL
   AND (SELECT count(*) FROM whatsapp_config n WHERE n.account_id = t.account_id) = 1;

COMMIT;
