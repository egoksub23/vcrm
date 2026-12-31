-- ============================================================
-- 266_reviewer_visibility.sql
--
-- Two read-only permissions, held by every role by default, so nothing changes for anyone until one is switched off on Roles & permissions:
--
--   members.view       see the other people in the workspace. Off: the server returns only the caller's own record.
--   channels.view-all  see every channel in Settings. Off: WhatsApp only.
--
-- Made for an outside reviewer's custom role. Mirrors src/lib/auth/capabilities.ts. Idempotent. Works with the code before and after it.
-- ============================================================

INSERT INTO public.capability_catalogue (capability, min_grant_role, enforced_by) VALUES
  ('members.view', 'viewer', 'app'),
  ('channels.view-all', 'viewer', 'app')
ON CONFLICT (capability) DO UPDATE
  SET min_grant_role = EXCLUDED.min_grant_role,
      enforced_by    = EXCLUDED.enforced_by;

INSERT INTO public.role_capability_defaults (role, capability) VALUES
  ('owner', 'members.view'),
  ('admin', 'members.view'),
  ('agent', 'members.view'),
  ('viewer', 'members.view'),
  ('owner', 'channels.view-all'),
  ('admin', 'channels.view-all'),
  ('agent', 'channels.view-all'),
  ('viewer', 'channels.view-all')
ON CONFLICT (role, capability) DO NOTHING;
