-- ============================================================
-- 268_macros_viewers_policies.sql
--
-- The rules migration 244 put on macros and conversation_viewers looked the person up by profiles.id instead of profiles.user_id, so they matched nobody:
-- saving a macro failed, editing or deleting one changed nothing, and "Also viewing" could never record who has a chat open.
--
-- Replaced by the same permissions the routes ask for. Idempotent. Works with the code before and after it.
-- ============================================================

DROP POLICY IF EXISTS "account members can manage macros" ON public.macros;

DROP POLICY IF EXISTS macros_select ON public.macros;
CREATE POLICY macros_select ON public.macros FOR SELECT
  USING (account_id = ANY ((SELECT public.capability_account_ids('messages.send'))::uuid[]));

DROP POLICY IF EXISTS macros_insert ON public.macros;
CREATE POLICY macros_insert ON public.macros FOR INSERT
  WITH CHECK (account_id = ANY ((SELECT public.capability_account_ids('conversations.manage'))::uuid[]));

DROP POLICY IF EXISTS macros_update ON public.macros;
CREATE POLICY macros_update ON public.macros FOR UPDATE
  USING (account_id = ANY ((SELECT public.capability_account_ids('conversations.manage'))::uuid[]))
  WITH CHECK (account_id = ANY ((SELECT public.capability_account_ids('conversations.manage'))::uuid[]));

DROP POLICY IF EXISTS macros_delete ON public.macros;
CREATE POLICY macros_delete ON public.macros FOR DELETE
  USING (account_id = ANY ((SELECT public.capability_account_ids('conversations.manage'))::uuid[]));

-- A person keeps only their own row, and only for a chat they can read. Listing everybody's rows stays with the route, which uses the service role.
DROP POLICY IF EXISTS "account members can manage viewers" ON public.conversation_viewers;

DROP POLICY IF EXISTS conversation_viewers_own ON public.conversation_viewers;
CREATE POLICY conversation_viewers_own ON public.conversation_viewers FOR ALL
  USING (user_id = auth.uid())
  WITH CHECK (
    user_id = auth.uid()
    AND account_id = ANY ((SELECT public.capability_account_ids('messages.send'))::uuid[])
    AND EXISTS (
      SELECT 1 FROM public.conversations c
       WHERE c.id = conversation_viewers.conversation_id
         AND c.account_id = conversation_viewers.account_id
    )
  );
