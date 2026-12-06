#!/bin/bash
# Backs up the database and the stored files, and proves each backup by restoring it (16.3, runbook 7).
#   docker compose run --rm backup once       one backup now
#   docker compose --profile backup up -d     one every BACKUP_MINUTES: 10, so that with the time a backup takes no more than the 15 minutes of Table 11 are lost; a full proof every BACKUP_CHECK_HOURS
# Backups made by hand are never touched: only ecp-auto-* files are pruned. All of the last two days are kept, then one a day.
# ponytail: whole dumps, fine up to a few GB. Beyond that, archive the write-ahead log instead (RDS does so by itself).
set -euo pipefail

if [ -z "${1:-}" ]; then
  # By the clock, not one long sleep: a computer that sleeps would stretch it. And after a restart the database may come up later.
  next=0 checked=0
  while true; do
    if [ "$(date +%s)" -ge "$next" ] && pg_isready -q; then
      next=$(( $(date +%s) + ${BACKUP_MINUTES:-10} * 60 )) how=quick
      [ "$(date +%s)" -lt $(( checked + ${BACKUP_CHECK_HOURS:-24} * 3600 )) ] || how=once
      # A restore test that fails is tried again the next day, not every ten minutes: the backups go on meanwhile, and an alert opens.
      [ "$how" = quick ] || checked=$(date +%s)
      "$BASH" "$0" "$how" || echo "[backup] FAILED. The status page shows an alert when the last good backup is 3 hours old, or the last restore test 26."
    fi
    sleep 20
  done
fi

export PGOPTIONS="${PGOPTIONS:-} -c client_min_messages=warning" # not "does not exist, skipping" from dropdb --if-exists each time
OUT=${BACKUP_DIR:-/backups} FILES=${STORAGE_DIR:-/storage}
NAME=ecp-auto-$(date -u +%Y%m%d-%H%M%S)
CHECK=ecp_backup_check # a throwaway database, restored and dropped each time
[ "$PGDATABASE" != "$CHECK" ]
exec 9> "$OUT/.ecp-auto.lock"
flock -n 9 || { echo '[backup] another backup is running'; exit 1; }
tidy() { dropdb --if-exists --force "$CHECK" || true; rm -f "$OUT/$NAME.partial"; }
trap tidy EXIT

pg_dump -Fc -f "$OUT/$NAME.partial"
pg_dumpall --roles-only --no-role-passwords > "$OUT/ecp-auto-roles.sql"
# Files after the database, so that every file the database names is among them. Stored files never change, so only those that are
# missing here, or have another size (still being written last time), are taken; the copy from before is then kept beside it.
# Not by time: some mounts cut it, and a damaged file would replace its good copy. With S3 the bucket's own versions are the backup.
if [ -z "${S3_BUCKET:-}" ]; then
  mkdir -p "$OUT/storage"
  list() { (cd "$1" && find . -type f -printf '%s %P\n' | sort); }
  comm -13 <(list "$OUT/storage") <(list "$FILES") | while read -r _ f; do
    mkdir -p "$(dirname "$OUT/storage/$f")"
    # Without the mode: audit archives are read-only. A file that is gone by now was a temporary one.
    cp --backup=numbered --preserve=timestamps --no-preserve=mode "$FILES/$f" "$OUT/storage/$f" || [ ! -e "$FILES/$f" ] || exit 1
  done
fi

note() {
  psql -Xqc "insert into settings (key, value) values ('$1', to_jsonb('$NAME'::text)) on conflict (key) do update set value = excluded.value, updated_at = now()"
}
pg_restore -l "$OUT/$NAME.partial" > /dev/null # readable to the end
mv "$OUT/$NAME.partial" "$OUT/$NAME.dump"
note last_backup
# From the first backup on, a proof is awaited: one that never works opens an alert after 26 hours, as one that stopped working does.
psql -Xqc "insert into settings (key, value) values ('last_backup_proof', 'null') on conflict do nothing"
echo "[backup] $NAME.dump"
[ "$1" = quick ] && exit 0

# Once a day it is also restored, so it is proven and not only written. It is kept even if this fails: an unproven backup beats none.
dropdb --if-exists --force "$CHECK"
createdb "$CHECK"
pg_restore --exit-on-error -d "$CHECK" "$OUT/$NAME.dump"
read -r comments audit < <(psql -d "$CHECK" -XAtF ' ' -c 'select (select count(*) from comments), (select count(*) from audit_log)')
[ "$audit" -gt 0 ] || { echo '[backup] the restored copy is empty'; exit 1; }
echo "[backup] $NAME.dump restores: $comments comments, $audit audit events"

if [ -z "${S3_BUCKET:-}" ]; then
  wrong=0 files=0
  # Demo data made before 3 December 2026 has no real fingerprint, so only its presence can be checked.
  while read -r key sha; do
    files=$((files + 1))
    if [ ! -f "$OUT/storage/$key" ]; then wrong=$((wrong + 1)); echo "[backup] no file for $key"
    elif [[ "$sha" =~ ^[0-9a-f]{64}$ ]] && [ "$(sha256sum < "$OUT/storage/$key" | cut -c1-64)" != "$sha" ]; then wrong=$((wrong + 1)); echo "[backup] $key is not the file that was uploaded"; fi
  done < <(psql -d "$CHECK" -XAtF ' ' -c "select storage_key, sha256 from evidence where upload_state = 'STORED' and disposed_at is null union select storage_key, sha256 from reference_files where status <> 'REMOVED'")
  [ "$wrong" -eq 0 ] || { echo "[backup] $wrong of $files stored files are missing or damaged"; exit 1; }
  echo "[backup] $files stored files are complete"
fi
note last_backup_proof
# What was removed under the retention policy leaves the copies when the last dump that still names it is gone.
if [ -z "${S3_BUCKET:-}" ]; then
  psql -XAtc "select storage_key from evidence where disposed_at < now() - interval '${BACKUP_KEEP_DAYS:-30} days' union select storage_key from reference_files where disposed_at < now() - interval '${BACKUP_KEEP_DAYS:-30} days' union select storage_key from exports where status = 'EXPIRED'" |
    while read -r key; do if [[ "$key" =~ ^[A-Za-z0-9._-]+$ ]]; then rm -fv "$OUT/storage/$key" "$OUT/storage/$key".~*~; fi; done
fi
find "$OUT" -maxdepth 1 -name 'ecp-auto-*.dump' -mtime "+${BACKUP_KEEP_DAYS:-30}" -print -delete
# Of each day that is more than two days ago, only the last one stays.
limit=$(date -u -d '2 days ago' +%Y%m%d) day=
for f in $(find "$OUT" -maxdepth 1 -name 'ecp-auto-*.dump' | sort -r); do
  d=$(basename "$f" | cut -c10-17)
  if [ "$d" -lt "$limit" ] && [ "$d" = "$day" ]; then rm -f "$f"; fi
  day=$d
done
