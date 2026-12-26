-- Idempotent helper called by the redeem route when a user exists in auth.users
-- but has no profile row (e.g. password signup that was never email-confirmed).
-- ON CONFLICT guards make all three steps safe to call more than once.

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
  -- Confirm the email (safe even if already confirmed)
  UPDATE auth.users
     SET email_confirmed_at = COALESCE(email_confirmed_at, NOW()),
         updated_at          = NOW()
   WHERE id = p_user_id
     AND email_confirmed_at IS NULL;

  -- Create personal account if none exists for this owner
  INSERT INTO public.accounts (name, owner_user_id)
  VALUES (p_display_name, p_user_id)
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_account_id;

  -- If the account already existed, find its id
  IF v_account_id IS NULL THEN
    SELECT id INTO v_account_id FROM public.accounts WHERE owner_user_id = p_user_id LIMIT 1;
  END IF;

  -- Create profile; skip if it already exists
  IF v_account_id IS NOT NULL THEN
    INSERT INTO public.profiles (user_id, account_id, account_role)
    VALUES (p_user_id, v_account_id, 'owner')
    ON CONFLICT (user_id) DO NOTHING;
  END IF;
END;
$$;
