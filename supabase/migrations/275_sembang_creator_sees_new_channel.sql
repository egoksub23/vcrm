-- ============================================================
-- 275_sembang_creator_sees_new_channel.sql
--
-- Someone with Sembang but no admin or "sembang.manage" rights could not
-- create a private channel or start a direct message. The app inserts the
-- channel and asks for the row back (INSERT ... RETURNING), which the
-- select rule checks before the AFTER trigger has made the creator a
-- member, so the whole insert was refused.
--
-- The creator may now see a channel of theirs that is still empty: no
-- members and no messages. That is the instant of creation; a channel
-- that has been used stays with its members. Reading content is still
-- members only (272).
--
-- Idempotent.
-- ============================================================

-- SECURITY DEFINER: a rule on channels that queried members directly
-- would recurse, as the members' rule queries channels.
CREATE OR REPLACE FUNCTION public.sembang_channel_is_empty(p_channel_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.sembang_channel_members WHERE channel_id = p_channel_id)
     AND NOT EXISTS (SELECT 1 FROM public.sembang_messages WHERE channel_id = p_channel_id);
$$;
REVOKE ALL ON FUNCTION public.sembang_channel_is_empty(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sembang_channel_is_empty(UUID) TO authenticated, service_role;

DROP POLICY IF EXISTS sembang_channels_select ON public.sembang_channels;
CREATE POLICY sembang_channels_select ON public.sembang_channels FOR SELECT USING (
  public.has_capability(account_id, 'menu.sembang')
  AND (
    NOT is_private
    OR public.is_sembang_channel_member(id)
    OR public.is_sembang_manager(account_id)
    OR (created_by = auth.uid() AND public.sembang_channel_is_empty(id))
  )
);
