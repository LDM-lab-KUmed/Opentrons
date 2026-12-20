#!/usr/bin/env bash
# Restore a .sql.gz PostgreSQL backup into the local PostgreSQL 16 database.
# Usage: ./scripts/nix/restore-db.sh /srv/opentrons/backups/opentrons_db_YYYYMMDD_HHMMSS.sql.gz

set -euo pipefail

BACKUP_FILE="${1:-}"
if [ -z "$BACKUP_FILE" ] || [ ! -f "$BACKUP_FILE" ]; then
  echo "Usage: $0 <path-to-opentrons_db_*.sql.gz>" >&2
  exit 1
fi

SERVER_DIR="${OPENTRONS_SERVER_DIR:-/srv/opentrons}"
if [ -f "$SERVER_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$SERVER_DIR/.env"
  set +a
fi

read -r -p "Overwrite database '${POSTGRES_DB:-opentrons}' with $BACKUP_FILE? Type RESTORE: " CONFIRM
if [ "$CONFIRM" != "RESTORE" ]; then
  echo "Aborted."
  exit 1
fi

export PGPASSWORD="${POSTGRES_PASSWORD:-opentrons_change_me}"
gunzip -c "$BACKUP_FILE" | psql -h 127.0.0.1 -U "${POSTGRES_USER:-opentrons}" -d "${POSTGRES_DB:-opentrons}"
echo "[restore-db] Restore completed successfully."
