#!/usr/bin/env bash
# Daily PostgreSQL 16 backup with gzip compression and 14-day rotation.
# Set BACKUP_DIR to a Windows OneDrive/Google Drive path via /mnt/c/Users/<Name>/OneDrive/OpentronsBackups
# for automatic off-laptop cloud backup.

set -euo pipefail
export TZ="Asia/Seoul"

SERVER_DIR="${OPENTRONS_SERVER_DIR:-/srv/opentrons}"
BACKUP_DIR="${BACKUP_DIR:-$SERVER_DIR/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

if [ -f "$SERVER_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$SERVER_DIR/.env"
  set +a
fi

mkdir -p "$BACKUP_DIR"
STAMP=$(date +"%Y%m%d_%H%M%S")
OUT_FILE="$BACKUP_DIR/opentrons_db_${STAMP}.sql.gz"

export PGPASSWORD="${POSTGRES_PASSWORD:-opentrons_change_me}"
pg_dump -h 127.0.0.1 -U "${POSTGRES_USER:-opentrons}" -d "${POSTGRES_DB:-opentrons}" --clean --if-exists \
  | gzip -9 > "$OUT_FILE"

echo "[backup-db] Saved $OUT_FILE ($(du -h "$OUT_FILE" | cut -f1))"

find "$BACKUP_DIR" -name "opentrons_db_*.sql.gz" -type f -mtime +"$RETENTION_DAYS" -delete
