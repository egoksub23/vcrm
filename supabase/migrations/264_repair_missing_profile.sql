-- ============================================================
-- 264_repair_missing_profile.sql
--
-- bootstrap_user_profile (256, 257_fix_bootstrap_profile) gives a login that has no profile its own workspace and profile. It never
-- could: profiles.full_name and profiles.email are NOT NULL and the insert left both out, so every call failed with 23502. The Google /
-- Microsoft sign-in (src/auth.ts) had its own copy of the insert with the same gap. Both now call this one function
-- (src/lib/auth/ensure-profile.ts).
--
-- How a login ends up without a profile: handle_new_user (108) creates one for every sign-up with an email, confirmed or not, but it
-- turns any error into a warning and keeps the login. When joining an invited workspace failed there (between 183 and 190 it always did,
-- for a confirmed email with a pending invitation), the workspace and profile were rolled back and the login stayed.
--
--   * The name and email come from the login itself; p_display_name is used only when the login has no name.
--   * Nothing happens when the profile exists. Two calls at once make one workspace.
--   * Refused (22023): a login that does not exist or was deleted, and one with no email (a chat widget visitor, who must not get a
--     workspace).
--   * Joining the invited workspace is left to redeem_invitation, so a failure there cannot undo the repair.
--
-- Same signature and callers as before; p_display_name now defaults to NULL. The search path and privileges are 257's, stated again
-- because CREATE OR REPLACE resets the first. Idempotent. Works with the code before and after it.
-- ============================================================

CREATE OR REPLACE FUNCTION public.bootstrap_user_profile(
  p_user_id      UUID,
  p_display_name TEXT DEFAULT NULL
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email      TEXT;
  v_name       TEXT;
  v_account_id UUID;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('bootstrap_user_profile:' || p_user_id::text, 0));

  IF EXISTS (SELECT 1 FROM public.profiles WHERE user_id = p_user_id) THEN
    RETURN;
  END IF;

  SELECT NULLIF(btrim(u.email), ''),
         COALESCE(NULLIF(btrim(u.raw_user_meta_data ->> 'full_name'), ''), NULLIF(btrim(p_display_name), ''))
    INTO v_email, v_name
    FROM auth.users u
   WHERE u.id = p_user_id
     AND u.deleted_at IS NULL
     AND NOT COALESCE(u.is_anonymous, false);

  IF v_email IS NULL THEN
    RAISE EXCEPTION 'This login cannot have a profile' USING ERRCODE = '22023';
  END IF;

  -- One workspace per owner (idx_accounts_one_per_owner), so an existing one is used again.
  SELECT id INTO v_account_id FROM public.accounts WHERE owner_user_id = p_user_id;
  IF v_account_id IS NULL THEN
    INSERT INTO public.accounts (name, owner_user_id)
    VALUES (COALESCE(v_name, v_email), p_user_id)
    RETURNING id INTO v_account_id;
  END IF;

  -- As in handle_new_user, a login without a name gets an empty one; callers may pass the email as the name.
  INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role)
  VALUES (p_user_id, CASE WHEN lower(v_name) = lower(v_email) THEN '' ELSE COALESCE(v_name, '') END, v_email, v_account_id, 'owner');
END;
$$;

REVOKE ALL ON FUNCTION public.bootstrap_user_profile(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bootstrap_user_profile(uuid, text) TO service_role;
