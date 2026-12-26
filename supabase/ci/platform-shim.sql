-- What the migrations expect from the hosted platform they were first written for, for a plain Postgres.
--
-- CI runs scripts/bootstrap-pg.sql first (the file production was set up with: the auth schema, the API roles and their default
-- grants) and then this one. It holds only what that file leaves out, and it is for a throwaway database: never run it on production.
--
-- Written so that a mistake in a migration still fails. The storage tables have the columns, the key and the row level security the
-- real ones had, so a policy or an upsert that would not work there does not work here either.

-- Older migrations end with "ALTER FUNCTION ... OWNER TO postgres". Production has no such role: those lines are refused there and the
-- function stays with the role that created it. Here the role exists while the migrations run, so that every other error can stop the
-- run, and replay-migrations.sh hands everything back to the database's own role afterwards.
CREATE ROLE postgres SUPERUSER NOLOGIN;

-- Migrations add tables to this publication. Nothing subscribes to it any more (207 sends the notifications).
CREATE PUBLICATION supabase_realtime;

CREATE SCHEMA storage;

CREATE TABLE storage.buckets (
  id                 text PRIMARY KEY,
  name               text NOT NULL UNIQUE,
  owner              uuid,
  public             boolean DEFAULT false,
  file_size_limit    bigint,
  allowed_mime_types text[],
  created_at         timestamptz DEFAULT now(),
  updated_at         timestamptz DEFAULT now()
);

CREATE TABLE storage.objects (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id  text REFERENCES storage.buckets (id),
  name       text,
  owner      uuid,
  metadata   jsonb,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  UNIQUE (bucket_id, name)
);

ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

-- 'account-1/kb/a.png' -> {account-1,kb}
CREATE FUNCTION storage.foldername(name text) RETURNS text[]
LANGUAGE sql IMMUTABLE
AS $$ SELECT (string_to_array(name, '/'))[1:cardinality(string_to_array(name, '/')) - 1] $$;

GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
GRANT ALL ON storage.buckets, storage.objects TO anon, authenticated, service_role;
