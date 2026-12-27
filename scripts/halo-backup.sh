#!/usr/bin/env bash
# Nightly backup of Halo: the database, the uploaded files and .env.local, encrypted, kept 30 days (or fewer, set on the screen).
# Runs on the VPS as root. Full guide: docs/halo-backup.md
#
#   scripts/halo-backup.sh setup              once: makes the password file and the backup store
#   scripts/halo-backup.sh run                one backup now
#   scripts/halo-backup.sh list               the backups that exist
#   scripts/halo-backup.sh verify  [id]       loads a backup into a throwaway database and counts it; nothing live changes
#   scripts/halo-backup.sh extract <id> <dir> unpacks a backup into a new folder; nothing live changes
#   scripts/halo-backup.sh restore <id>       REPLACES the live database; asks first
#   scripts/halo-backup.sh agent              every minute from cron: the schedule and the requests of Settings > Backups
#   scripts/halo-backup.sh alert              every hour from cron: has the app email the operators when a night failed
#
# Needs restic (apt install restic). Exits non-zero when anything is wrong.
set -euo pipefail
umask 077

SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
APP_DIR="${APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
BACKUP_DIR="${BACKUP_DIR:-/opt/backups/halo}"
PASS_FILE="${PASS_FILE:-/etc/halo-backup.pass}"
DB_CONTAINER="${DB_CONTAINER:-wacrm-postgres-1}"
DB_USER="${DB_USER:-wacrm}"
DB_NAME="${DB_NAME:-wacrm}"
MIN_FREE_MB="${MIN_FREE_MB:-5000}"
# The run that finds a backup older than this removes it, so with one run a night nothing outlives 30 days.
# Empty: one day less than the days set on the screen, or 29d where there is no screen yet.
KEEP_WITHIN="${KEEP_WITHIN:-}"
APP_URL="${APP_URL:-http://127.0.0.1:3000}"
TAG=halo-nightly
WORK="$BACKUP_DIR/work"

export RESTIC_REPOSITORY="${RESTIC_REPOSITORY:-$BACKUP_DIR/store}"
export RESTIC_PASSWORD_FILE="$PASS_FILE"

say() { echo "$(date -Is) $*"; }
die() { say "FAILED: $*" >&2; exit 1; }
env_value() { sed -n "s/^$1=//p" "$APP_DIR/.env.local" | tail -1 | tr -d '\r' | sed -E "s/^\"(.*)\"\$/\1/; s/^'(.*)'\$/\1/"; }
in_db() { docker exec -i "$DB_CONTAINER" "$@"; }
sql() { local db="$1"; shift; in_db psql -U "$DB_USER" -d "$db" -v ON_ERROR_STOP=1 -At "$@"; }

need_ready() {
  command -v restic > /dev/null || die "restic is not installed (apt install restic)"
  [ -s "$PASS_FILE" ] || die "no password file at $PASS_FILE: run '$0 setup' first"
}

# One job at a time, whoever starts it. A job started by another one of these runs under that one's lock.
lock() { # [what to do when it is taken]
  [ -z "${HALO_BACKUP_LOCKED:-}" ] || return 0
  mkdir -p "$BACKUP_DIR"
  exec 9> "$BACKUP_DIR/lock"
  flock -n 9 || ${1:-die "another backup job is still running"}
  export HALO_BACKUP_LOCKED=1
}

snapshots_json() { restic snapshots --json --host halo --tag "$TAG" "$@"; }

full_id() { # <id, short id or latest>
  local found
  found="$(snapshots_json "$1" 2> /dev/null)" || true
  [[ "$found" =~ \"id\":\"([0-9a-f]{64})\" ]] || die "there is no backup $1"
  echo "${BASH_REMATCH[1]}"
}

files_dir() {
  [ "$(env_value STORAGE_PROVIDER)" = filesystem ] || die "STORAGE_PROVIDER is not 'filesystem' in .env.local, so the uploaded files are somewhere this script does not cover"
  local dir; dir="$(env_value STORAGE_FILEPATH)"
  dir="${dir:-/app/storage}"
  [ -d "$dir" ] || die "the uploaded files folder $dir does not exist"
  echo "$dir"
}

counts() {
  sql "$1" -F ' ' -c "
    SELECT 'workspaces', count(*)::text FROM accounts
    UNION ALL SELECT 'contacts', count(*)::text FROM contacts
    UNION ALL SELECT 'conversations', count(*)::text FROM conversations
    UNION ALL SELECT 'messages', count(*)::text FROM messages
    UNION ALL SELECT 'newest_message', coalesce(max(created_at)::timestamp(0)::text, 'none') FROM messages"
}

facts() { # the same, for the screen, with the workspaces the backup holds
  sql "$1" -c "
    SELECT jsonb_build_object(
      'workspaces', (SELECT count(*) FROM accounts), 'contacts', (SELECT count(*) FROM contacts),
      'conversations', (SELECT count(*) FROM conversations), 'messages', (SELECT count(*) FROM messages),
      'workspace_ids', (SELECT coalesce(jsonb_agg(id), '[]') FROM accounts))"
}

setup() {
  command -v restic > /dev/null || die "restic is not installed (apt install restic)"
  mkdir -p "$BACKUP_DIR"
  if [ ! -s "$PASS_FILE" ]; then
    openssl rand -hex 32 > "$PASS_FILE"
    say "made a new backup password in $PASS_FILE"
  fi
  restic cat config > /dev/null 2>&1 || restic init
  say "ready. Copy the password in $PASS_FILE somewhere off this server: without it no backup can be opened"
}

do_run() {
  local files free size days
  files="$(files_dir)"
  mkdir -p "$WORK"
  trap 'rm -rf "$WORK"' EXIT

  free="$(df -Pm "$BACKUP_DIR" | awk 'NR==2 {print $4}')"
  [ "$free" -ge "$MIN_FREE_MB" ] || die "only $free MB free, need $MIN_FREE_MB"

  # Database first: a file that arrives in between is then extra, not missing. Left uncompressed so that restic can store
  # only what changed since last night; restic compresses it.
  # The list of backup requests stays out: brought back later, an old request must not run again.
  in_db pg_dump -U "$DB_USER" -Fc -Z0 --exclude-table-data=public.backup_requests "$DB_NAME" > "$WORK/halo.dump" || die "pg_dump stopped"
  in_db pg_dumpall -U "$DB_USER" --globals-only > "$WORK/roles.sql" || die "pg_dumpall stopped"
  size="$(wc -c < "$WORK/halo.dump")"
  # Read back whole, so a cut-off dump is never kept.
  in_db pg_restore -f /dev/null < "$WORK/halo.dump" || die "the database dump cannot be read back"
  # Through a file, not a pipe: grep -q stops at the first match, and pipefail then reports the cut-off writer as a failure.
  in_db pg_restore --list < "$WORK/halo.dump" > "$WORK/contents.txt" || die "the database dump cannot be listed"
  grep -q 'TABLE DATA public messages ' "$WORK/contents.txt" || die "the dump has no messages table"

  restic backup --quiet --host halo --tag "$TAG" "$WORK/halo.dump" "$WORK/roles.sql" "$APP_DIR/.env.local" "$files" || die "restic could not store the backup"

  if [ -n "${RESULT:-}" ]; then
    full_id latest > "$RESULT/snapshot"
    facts "$DB_NAME" > "$RESULT/facts"
  fi

  if [ -z "$KEEP_WITHIN" ]; then
    days="$(sql "$DB_NAME" -c 'SELECT keep_days FROM backup_settings' 2> /dev/null)" || days=""
    if [[ "$days" =~ ^[0-9]+$ ]] && [ "$days" -ge 7 ] && [ "$days" -le 30 ]; then KEEP_WITHIN="$((days - 1))d"; else KEEP_WITHIN=29d; fi
  fi
  # --max-unused 0: data that only old backups used is really deleted, not left in half-used packs.
  restic forget --quiet --host halo --tag "$TAG" --group-by host,tags --keep-within "$KEEP_WITHIN" --prune --max-unused 0 || die "the new backup is stored, but old ones could not be removed"
  restic check --quiet || die "the backup store did not pass its check"

  if [ -n "${OFFSITE_REPOSITORY:-}" ]; then
    restic -r "$OFFSITE_REPOSITORY" copy --quiet --from-repo "$RESTIC_REPOSITORY" --from-password-file "$PASS_FILE" --host halo --tag "$TAG" || die "the second copy could not be written"
    restic -r "$OFFSITE_REPOSITORY" forget --quiet --host halo --tag "$TAG" --group-by host,tags --keep-within "$KEEP_WITHIN" --prune --max-unused 0 || die "old backups could not be removed from the second copy"
  fi
  say "backup ok: database $((size / 1048576)) MB, files from $files, store $(du -sm "$BACKUP_DIR" | cut -f1) MB"
}

unpack() { # <id> <new folder>: leaves halo.dump, roles.sql and env.local in it, and the uploaded files under files/
  local id="$1" to="$2"
  [ ! -e "$to" ] || die "$to already exists"
  mkdir -p "$to"
  restic restore "$id" --host halo --tag "$TAG" --target "$to/raw" --quiet > /dev/null || die "backup $id could not be unpacked"
  local found
  found="$(find "$to/raw" -type f -name halo.dump -path '*/work/*' -print -quit)"; [ -n "$found" ] || die "backup $id has no database in it"
  mv "$found" "$to/halo.dump"
  mv "$(dirname "$found")/roles.sql" "$to/roles.sql"
}

load_into() { in_db pg_restore -U "$DB_USER" -d "$2" --exit-on-error < "$1"; }

do_verify() {
  local id="$1" tmp scratch
  tmp="$BACKUP_DIR/verify.$$"; scratch="halo_verify_$$"
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'; docker exec -i '$DB_CONTAINER' psql -U '$DB_USER' -d postgres -qc 'DROP DATABASE IF EXISTS $scratch' > /dev/null" EXIT
  restic check --quiet --read-data || die "stored data is damaged"
  unpack "$id" "$tmp"
  sql postgres -qc "CREATE DATABASE $scratch" > /dev/null
  load_into "$tmp/halo.dump" "$scratch" || die "the database in backup $id does not load"
  echo "Backup $id loads. It contains:"
  counts "$scratch"
  echo "files $(find "$tmp/raw" -type f ! -name .env.local | wc -l)"
  [ -z "${RESULT:-}" ] || facts "$scratch" > "$RESULT/facts"
  say "restore check passed"
}

do_remove() { # <full id>
  [ "$1" != "$(full_id latest)" ] || die "the newest backup is always kept"
  [ "$(full_id "$1")" = "$1" ] || die "there is no backup $1"
  restic forget --quiet "$1" --prune --max-unused 0 || die "the backup could not be removed"
  say "removed${OFFSITE_REPOSITORY:+ here; the second copy keeps it until it is too old}"
}

do_keep() { # <how many of the newest>
  [[ "$1" =~ ^[0-9]+$ ]] && [ "$1" -ge 1 ] || die "keep at least one backup"
  restic forget --quiet --host halo --tag "$TAG" --group-by host,tags --keep-last "$1" --prune --max-unused 0 || die "old backups could not be removed"
  say "kept the newest $1${OFFSITE_REPOSITORY:+ here; the second copy keeps the others until they are too old}"
}

has_screen() { [ "$(sql "$DB_NAME" -c "SELECT to_regprocedure('public.backup_agent_next()') IS NOT NULL" 2> /dev/null)" = t ]; }

report() { # tells the screen which backups exist
  local list
  list="$(snapshots_json)" && [ "${list:0:1}" = "[" ] || return 1
  printf 'SELECT public.backup_report_snapshots($hb$%s$hb$::jsonb, %d);\n' "$list" "$(du -sm "$RESTIC_REPOSITORY" | cut -f1)" | sql "$DB_NAME" > /dev/null
}

job() { # <request id, or nothing> <kind> <backup id> <how many>: does it in a process of its own, then writes down how it went
  local id="$1" kind="$2" ok=true result="$BACKUP_DIR/result.$$" message
  rm -rf "$result"; mkdir -p "$result"
  case "$kind" in
    scheduled | manual) set -- _run ;;
    check) set -- _verify "$3" ;;
    remove) set -- _remove "$3" ;;
    keep_newest) set -- _keep "$4" ;;
    *) set -- _unknown ;;
  esac
  RESULT="$result" bash "$SELF" "$@" > "$result/out" 2>&1 || ok=false
  cat "$result/out"
  if [ -n "$id" ]; then
    message="$(tail -n 1 "$result/out" | sed -E 's/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[^ ]+ //; s/^FAILED: //')"
    report || say "the list of backups could not be updated on the screen"
    echo "SELECT public.backup_finish(:'id'::uuid, :'ok'::boolean, :'message', nullif(:'snapshot', ''), nullif(:'facts', '')::jsonb);" |
      sql "$DB_NAME" -v id="$id" -v ok="$ok" -v message="$message" -v snapshot="$(cat "$result/snapshot" 2> /dev/null)" \
        -v facts="$(cat "$result/facts" 2> /dev/null)" > /dev/null || say "the result could not be written down for the screen"
  fi
  rm -rf "$result"
  [ "$ok" = true ]
}

by_hand() { # <manual|check> [backup id]: the same job, started on the server
  need_ready
  lock
  local id="" snapshot="${2:-}"
  if has_screen; then
    id="$(echo "SELECT public.backup_begin(:'kind', nullif(:'snapshot', ''));" | sql "$DB_NAME" -v kind="$1" -v snapshot="$snapshot")" || id=""
  fi
  job "$id" "$1" "$snapshot" 0
}

agent() {
  need_ready
  has_screen || die "the database has no backup screen yet: apply migration 260"
  sql "$DB_NAME" -c 'SELECT public.backup_agent_ping()' > /dev/null
  lock "exit 0"
  [ "$(sql "$DB_NAME" -c 'SELECT count(*) FROM backup_snapshots')" != 0 ] || report || true
  local row id kind snapshot keep
  while :; do
    row="$(sql "$DB_NAME" -F ' ' -c "SELECT id, kind, coalesce(snapshot_id, '-'), coalesce(keep_count, 0) FROM public.backup_agent_next()")"
    [ -n "$row" ] || break
    read -r id kind snapshot keep <<< "$row"
    job "$id" "$kind" "$snapshot" "$keep" || true
  done
}

alert() {
  local secret; secret="$(env_value AUTOMATION_CRON_SECRET)"
  [ -n "$secret" ] || die "AUTOMATION_CRON_SECRET is not set in .env.local"
  # Through a config on stdin, so the secret is not in the list of processes.
  printf 'header = "x-cron-secret: %s"\n' "$secret" | curl -fsS -m 60 -o /dev/null -K - "$APP_URL/api/platform/backup-cron" || die "the app did not answer the alert check"
}

restore() {
  need_ready
  lock
  local id="${1:?which backup? see: $0 list}" tmp old
  tmp="$BACKUP_DIR/restore.$$"; old="${DB_NAME}_replaced_$(date +%Y%m%d%H%M%S)"
  echo "This REPLACES the live Halo database with backup $id. Halo is offline while it loads."
  echo "Everything written after that backup is gone from Halo. The current database is kept as '$old'."
  read -r -p 'Type "restore" to continue: ' answer
  [ "$answer" = restore ] || { echo "Cancelled."; exit 1; }
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" EXIT
  unpack "$id" "$tmp"
  sql postgres -qc "CREATE DATABASE ${old}_new" > /dev/null
  # Load beside the live database first: if it fails, nothing live has been touched.
  if ! load_into "$tmp/halo.dump" "${old}_new"; then
    sql postgres -qc "DROP DATABASE ${old}_new" > /dev/null
    die "backup $id does not load; the live database was not touched"
  fi
  pm2 stop wacrm > /dev/null
  sql postgres -qc "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$DB_NAME' AND pid <> pg_backend_pid()" > /dev/null
  sql postgres -qc "ALTER DATABASE $DB_NAME RENAME TO $old" -c "ALTER DATABASE ${old}_new RENAME TO $DB_NAME" > /dev/null
  # Put back files that are missing; never overwrite or delete one that is there.
  local files; files="$(files_dir)"
  local saved="$tmp/raw$files"
  [ -d "$saved" ] && cp -an "$saved/." "$files/"
  pm2 start wacrm > /dev/null
  echo "Restored. Halo is starting. It contains:"
  counts "$DB_NAME"
  echo
  echo "People erased after this backup are back. Erase these contacts again (id, erased on):"
  sql "$old" -F '  ' -c "SELECT contact_id, erased_at FROM contact_erasures ORDER BY erased_at" | while IFS= read -r line; do
    [ "$(sql "$DB_NAME" -c "SELECT count(*) FROM contacts WHERE id = '${line%% *}'" < /dev/null)" = 0 ] || echo "  $line"
  done
  echo "When you are sure, remove the old database:"
  echo "  docker exec $DB_CONTAINER psql -U $DB_USER -d postgres -c 'DROP DATABASE $old'"
}

case "${1:-}" in
  setup) setup ;;
  run) by_hand manual ;;
  list) need_ready; restic snapshots --host halo --tag "$TAG" --compact ;;
  verify) need_ready; id="$(full_id "${2:-latest}")"; by_hand check "$id" ;;
  extract) need_ready; unpack "${2:?which backup?}" "${3:?which new folder?}"; echo "Unpacked into $3. It holds customer data: delete it when you are done." ;;
  restore) restore "${2:-}" ;;
  agent) agent ;;
  alert) alert ;;
  # Used by job() only, under its lock.
  _run | _verify | _remove | _keep)
    [ -n "${HALO_BACKUP_LOCKED:-}" ] || die "use run, verify or the screen"
    "do$1" "${@:2}" ;;
  *) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
