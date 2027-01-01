-- ============================================================
-- 267_inbox_whatsapp_only.sql
--
-- "See all channels" (channels.view-all, migration 266) now covers the Inbox as well as Settings. A person whose role has it switched off reads WhatsApp
-- only: WhatsApp conversations, the WhatsApp messages inside them, and no comments on posts.
--
-- Written as RESTRICTIVE policies: each is added to the table's existing rules and can only take away. For everybody who holds the permission (every role
-- by default), for website visitors and for the service role, they always pass. Policies that reach a conversation or a message through a subquery (events,
-- labels, reactions) follow by themselves.
--
-- Idempotent. Works with the code before and after it.
-- ============================================================

-- True only for a member of a workspace whose role has channels.view-all switched off. False when the permission is not in the catalogue, so a database
-- without migration 266 limits nobody.
CREATE OR REPLACE FUNCTION public.sees_whatsapp_only()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM capability_catalogue WHERE capability = 'channels.view-all')
     AND EXISTS (
           SELECT 1 FROM profiles p
            WHERE p.user_id = auth.uid()
              AND p.account_id IS NOT NULL
              AND NOT (p.account_id = ANY (capability_account_ids('channels.view-all')))
         );
$$;
GRANT EXECUTE ON FUNCTION public.sees_whatsapp_only() TO PUBLIC;

DROP POLICY IF EXISTS conversations_channel_limit ON public.conversations;
CREATE POLICY conversations_channel_limit ON public.conversations AS RESTRICTIVE FOR ALL
  USING (last_channel_type = 'whatsapp' OR NOT (SELECT sees_whatsapp_only()));

-- One conversation can hold messages from several channels
DROP POLICY IF EXISTS messages_channel_limit ON public.messages;
CREATE POLICY messages_channel_limit ON public.messages AS RESTRICTIVE FOR ALL
  USING (channel_type = 'whatsapp' OR NOT (SELECT sees_whatsapp_only()));

DROP POLICY IF EXISTS comments_channel_limit ON public.comments;
CREATE POLICY comments_channel_limit ON public.comments AS RESTRICTIVE FOR ALL
  USING (NOT (SELECT sees_whatsapp_only()));

DROP POLICY IF EXISTS comment_posts_channel_limit ON public.comment_posts;
CREATE POLICY comment_posts_channel_limit ON public.comment_posts AS RESTRICTIVE FOR ALL
  USING (NOT (SELECT sees_whatsapp_only()));

DROP POLICY IF EXISTS comment_actions_channel_limit ON public.comment_actions;
CREATE POLICY comment_actions_channel_limit ON public.comment_actions AS RESTRICTIVE FOR ALL
  USING (NOT (SELECT sees_whatsapp_only()));

-- A notification quotes the message it is about
DROP POLICY IF EXISTS notifications_channel_limit ON public.notifications;
CREATE POLICY notifications_channel_limit ON public.notifications AS RESTRICTIVE FOR SELECT
  USING (
    NOT (SELECT sees_whatsapp_only())
    OR conversation_id IS NULL
    OR EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = notifications.conversation_id)
  );

-- These two run as their owner, so the rules above do not reach them. Bodies are the current ones plus the channel check.
CREATE OR REPLACE FUNCTION public.reopen_conversation(p_conversation_id uuid, p_note text DEFAULT NULL::text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_account_id UUID;
  v_channel    TEXT;
BEGIN
  SELECT account_id, last_channel_type INTO v_account_id, v_channel FROM conversations WHERE id = p_conversation_id;
  IF v_account_id IS NULL OR (v_channel <> 'whatsapp' AND sees_whatsapp_only()) THEN
    RAISE EXCEPTION 'Conversation % not found', p_conversation_id;
  END IF;
  IF auth.uid() IS NOT NULL AND NOT has_capability(v_account_id, 'conversations.manage') THEN
    RAISE EXCEPTION 'This action requires the ''conversations.manage'' permission'
      USING ERRCODE = '42501';
  END IF;

  UPDATE conversations SET status = 'open', closed_at = NULL WHERE id = p_conversation_id;

  INSERT INTO conversation_events (conversation_id, event_type, actor_user_id, note)
  VALUES (p_conversation_id, 'reopened', auth.uid(), NULLIF(trim(p_note), ''));
END;
$function$;

CREATE OR REPLACE FUNCTION public.close_conversation_with_note(p_conversation_id uuid, p_note text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_account_id UUID;
  v_channel    TEXT;
BEGIN
  SELECT account_id, last_channel_type INTO v_account_id, v_channel FROM conversations WHERE id = p_conversation_id;
  IF v_account_id IS NULL OR (v_channel <> 'whatsapp' AND sees_whatsapp_only()) THEN
    RAISE EXCEPTION 'Conversation % not found', p_conversation_id;
  END IF;
  IF auth.uid() IS NOT NULL AND NOT has_capability(v_account_id, 'conversations.manage') THEN
    RAISE EXCEPTION 'This action requires the ''conversations.manage'' permission'
      USING ERRCODE = '42501';
  END IF;

  UPDATE conversations SET status = 'closed', closed_at = NOW() WHERE id = p_conversation_id;

  -- an empty note is no note
  INSERT INTO conversation_events (conversation_id, event_type, actor_user_id, note)
  VALUES (p_conversation_id, 'closed', auth.uid(), NULLIF(trim(p_note), ''));
END;
$function$;
