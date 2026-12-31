#!/bin/sh
# Nightly backup of the database and uploaded files. One backup is made at start, then one every day.
#   run now:   docker compose -f docker-compose.prod.yml exec backup sh /backup.sh once
#   restore:   docker compose … exec -T postgres pg_restore -U flowledger_owner -d <empty db> < db-….dump
set -eu
DIR=/backups

backup() {
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  # Written under a temporary name: a half-written file is never mistaken for a backup.
  pg_dump -h "${PGHOST:-postgres}" -U "${PGUSER:-flowledger_owner}" -d "${PGDATABASE:-flowledger}" -Fc -f "$DIR/.partial.dump"
  pg_restore --list "$DIR/.partial.dump" > /dev/null
  if [ -d /uploads ]; then
    tar -C /uploads -czf "$DIR/.partial.tgz" .
    mv "$DIR/.partial.tgz" "$DIR/uploads-$stamp.tgz"
  fi
  mv "$DIR/.partial.dump" "$DIR/db-$stamp.dump"
  # Old backups go only after a new one has succeeded.
  find "$DIR" -name 'db-*.dump' -mtime +"${BACKUP_KEEP_DAYS:-14}" -delete
  find "$DIR" -name 'uploads-*.tgz' -mtime +"${BACKUP_KEEP_DAYS:-14}" -delete
  echo "backup $stamp done ($(du -h "$DIR/db-$stamp.dump" | cut -f1))"
}

[ "${1:-}" = once ] && { backup; exit; }

while true; do
  backup || echo "BACKUP FAILED $(date -u)" >&2
  now=$(date -u +%s)
  next=$(( now - now % 86400 + ${BACKUP_HOUR_UTC:-20} * 3600 ))
  [ "$next" -le "$now" ] && next=$(( next + 86400 ))
  sleep $(( next - now ))
done
