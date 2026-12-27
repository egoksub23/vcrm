#!/usr/bin/env bash
# Nightly backup of Halo: the database, the uploaded files and .env.local, encrypted, kept 30 days.
# Runs on the VPS as root. Full guide: docs/halo-backup.md
#
#   scripts/halo-backup.sh setup              once: makes the password file and the backup store
#   scripts/halo-backup.sh run                one backup now (this is what cron runs)
#   scripts/halo-backup.sh list               the backups that exist
#   scripts/halo-backup.sh verify  [id]       loads a backup into a throwaway database and counts it; nothing live changes
#   scripts/halo-backup.sh extract <id> <dir> unpacks a backup into a new folder; nothing live changes
#   scripts/halo-backup.sh restore <id>       REPLACES the live database; asks first
#
# Needs restic (apt install restic). Exits non-zero when anything is wrong.
set -euo pipefail
umask 077

APP_DIR="${APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
BACKUP_DIR="${BACKUP_DIR:-/opt/backups/halo}"
PASS_FILE="${PASS_FILE:-/etc/halo-backup.pass}"
DB_CONTAINER="${DB_CONTAINER:-wacrm-postgres-1}"
DB_USER="${DB_USER:-wacrm}"
DB_NAME="${DB_NAME:-wacrm}"
MIN_FREE_MB="${MIN_FREE_MB:-5000}"
# The run that finds a backup older than this removes it, so with one run a night nothing outlives 30 days.
KEEP_WITHIN="${KEEP_WITHIN:-29d}"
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

run() {
  need_ready
  local files free size
  files="$(files_dir)"
  mkdir -p "$WORK"
  exec 9> "$BACKUP_DIR/lock"
  flock -n 9 || die "another backup is still running"
  trap 'rm -rf "$WORK"' EXIT

  free="$(df -Pm "$BACKUP_DIR" | awk 'NR==2 {print $4}')"
  [ "$free" -ge "$MIN_FREE_MB" ] || die "only $free MB free, need $MIN_FREE_MB"

  # Database first: a file that arrives in between is then extra, not missing. Left uncompressed so that restic can store
  # only what changed since last night; restic compresses it.
  in_db pg_dump -U "$DB_USER" -Fc -Z0 "$DB_NAME" > "$WORK/halo.dump" || die "pg_dump stopped"
  in_db pg_dumpall -U "$DB_USER" --globals-only > "$WORK/roles.sql" || die "pg_dumpall stopped"
  size="$(wc -c < "$WORK/halo.dump")"
  # Read back whole, so a cut-off dump is never kept.
  in_db pg_restore -f /dev/null < "$WORK/halo.dump" || die "the database dump cannot be read back"
  # Through a file, not a pipe: grep -q stops at the first match, and pipefail then reports the cut-off writer as a failure.
  in_db pg_restore --list < "$WORK/halo.dump" > "$WORK/contents.txt" || die "the database dump cannot be listed"
  grep -q 'TABLE DATA public messages ' "$WORK/contents.txt" || die "the dump has no messages table"

  restic backup --quiet --host halo --tag "$TAG" "$WORK/halo.dump" "$WORK/roles.sql" "$APP_DIR/.env.local" "$files" || die "restic could not store the backup"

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

verify() {
  need_ready
  local id="${1:-latest}" tmp scratch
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
}

restore() {
  need_ready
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
  run) run ;;
  list) need_ready; restic snapshots --host halo --tag "$TAG" --compact ;;
  verify) verify "${2:-latest}" ;;
  extract) need_ready; unpack "${2:?which backup?}" "${3:?which new folder?}"; echo "Unpacked into $3. It holds customer data: delete it when you are done." ;;
  restore) restore "${2:-}" ;;
  *) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
