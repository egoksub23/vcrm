-- Replace bootstrap_user_profile: drop the UPDATE auth.users step which
-- requires superuser/owner rights that the wacrm role does not have.
-- Email confirmation is handled by the OAuth sign-in path; we only need
-- to ensure the account + profile rows exist.

CREATE OR REPLACE FUNCTION bootstrap_user_profile(
  p_user_id     UUID,
  p_display_name TEXT DEFAULT 'My Account'
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_account_id UUID;
BEGIN
  -- Create personal account if none exists for this owner.
  -- Use INSERT ... ON CONFLICT to be idempotent.
  INSERT INTO public.accounts (name, owner_user_id)
  VALUES (p_display_name, p_user_id)
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_account_id;

  -- If the account already existed, look it up.
  IF v_account_id IS NULL THEN
    SELECT id INTO v_account_id
      FROM public.accounts
     WHERE owner_user_id = p_user_id
     LIMIT 1;
  END IF;

  -- Create profile; no-op if already present.
  IF v_account_id IS NOT NULL THEN
    INSERT INTO public.profiles (user_id, account_id, account_role)
    VALUES (p_user_id, v_account_id, 'owner')
    ON CONFLICT (user_id) DO NOTHING;
  END IF;
END;
$$;
