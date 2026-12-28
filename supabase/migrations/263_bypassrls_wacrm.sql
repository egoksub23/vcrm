-- Allow the wacrm application role to bypass row-level security.
-- Server-side code (createAdminPgDb) runs as this role and must be
-- able to read and write rows without RLS filtering — the same
-- privilege that Supabase's service-role key provided before the
-- Supabase→Postgres migration. Without this, admin inserts into
-- accounts and profiles are blocked by default-deny RLS, causing
-- the invitation bootstrap to fail for users whose profile was
-- deleted (e.g. removed from a workspace then re-invited).
ALTER ROLE wacrm BYPASSRLS;
