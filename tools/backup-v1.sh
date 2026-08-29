#!/usr/bin/env bash
# Non-destructive PostgreSQL + DICOM storage backup for the v1.0 runbook.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must be set}"
: "${PACS_STORAGE_ROOT:?PACS_STORAGE_ROOT must be set}"
backup_root="${PACS_BACKUP_ROOT:-./backups}"
timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
output_dir="$(mkdir -p "$backup_root" && cd "$backup_root" && pwd)/${timestamp}"
mkdir -p "$output_dir"

pg_dump --format=custom --file "$output_dir/database.dump" "$DATABASE_URL"
tar -czf "$output_dir/dicom-storage.tar.gz" -C "$(dirname "$PACS_STORAGE_ROOT")" "$(basename "$PACS_STORAGE_ROOT")"

if command -v shasum >/dev/null; then
  (cd "$output_dir" && shasum -a 256 database.dump dicom-storage.tar.gz >SHA256SUMS)
else
  (cd "$output_dir" && sha256sum database.dump dicom-storage.tar.gz >SHA256SUMS)
fi

printf 'Backup created: %s\n' "$output_dir"
cat "$output_dir/SHA256SUMS"
