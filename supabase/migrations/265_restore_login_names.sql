-- ============================================================
-- 265_restore_login_names.sql
--
-- Password, Google and Microsoft sign-up saved raw_user_meta_data as one JSON string instead of an object, so handle_new_user read no
-- name and the profile's name stayed empty. Turns those values back into objects and fills the empty names. Names that were set since
-- are left alone. Idempotent. The code is fixed separately (src/auth.ts, src/app/api/auth/signup/route.ts).
-- ============================================================

UPDATE auth.users
   SET raw_user_meta_data = (raw_user_meta_data #>> '{}')::jsonb
 WHERE jsonb_typeof(raw_user_meta_data) = 'string'
   AND (raw_user_meta_data #>> '{}') LIKE '{%}';

UPDATE public.profiles p
   SET full_name = btrim(u.raw_user_meta_data ->> 'full_name')
  FROM auth.users u
 WHERE u.id = p.user_id
   AND btrim(COALESCE(p.full_name, '')) = ''
   AND btrim(COALESCE(u.raw_user_meta_data ->> 'full_name', '')) <> ''
   AND lower(btrim(u.raw_user_meta_data ->> 'full_name')) <> lower(COALESCE(u.email, ''));
