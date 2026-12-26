#!/usr/bin/env bash
# Build Halo's database from nothing: the bootstrap production used, then every file in supabase/migrations in name order, stopping at
# the first statement Postgres refuses.
#
#   PGHOST=... PGUSER=wacrm PGPASSWORD=... PGDATABASE=wacrm bash supabase/ci/replay-migrations.sh
#
# The database must be empty and disposable, on Postgres 16 with pgvector available, and PGUSER must be a superuser called wacrm (the
# role production uses, which scripts/bootstrap-pg.sql and migration 235 name).
set -euo pipefail

ci="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$ci/../.." && pwd)"
export PGOPTIONS="${PGOPTIONS:-} -c client_min_messages=warning"

run() { psql -X -q -v ON_ERROR_STOP=1 "$@"; }

if [ "$(run -At -c "SELECT count(*) FROM pg_tables WHERE schemaname IN ('public', 'auth')")" != "0" ]; then
  echo "::error::the database already has tables; this script only builds an empty one"
  exit 1
fi

run -f "$root/scripts/bootstrap-pg.sql"
run -f "$ci/platform-shim.sql"

count=0
for f in "$root"/supabase/migrations/*.sql; do
  # Statement by statement, not in one transaction: that is how DEPLOY.md applies a migration to production.
  if ! run -o /dev/null -f "$f"; then
    echo "::error file=supabase/migrations/$(basename "$f")::$(basename "$f") did not apply"
    exit 1
  fi
  count=$((count + 1))
done

# Same owner for every table and function, as on production (see platform-shim.sql). The guards on workspace deletion compare the two.
run -c 'REASSIGN OWNED BY postgres TO CURRENT_USER'

echo "applied $count migrations"
