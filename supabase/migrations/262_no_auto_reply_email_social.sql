-- Hard policy: AI may never auto-send on email or social channels.
-- Those channels are draft-only; a human must always hit Send.
--
-- Migration 261 seeded auto_reply_email/social from auto_reply_enabled,
-- which turned them on for accounts that had chat auto-reply enabled.
-- Reset them to false unconditionally. The runtime already enforces this
-- (auto-reply.ts returns early for category != 'chat'), so this is a
-- belt-and-suspenders data fix.

UPDATE ai_configs SET
  auto_reply_email  = false,
  auto_reply_social = false;
