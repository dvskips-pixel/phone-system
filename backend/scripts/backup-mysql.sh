#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${MYSQL_CNF:?Set MYSQL_CNF to a protected MySQL option file}"
: "${MYSQL_DATABASE:?Set MYSQL_DATABASE}"
: "${BACKUP_DIR:?Set BACKUP_DIR}"
: "${BACKUP_AGE_RECIPIENT:?Set BACKUP_AGE_RECIPIENT}"

mkdir -p "$BACKUP_DIR"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
output="$BACKUP_DIR/${MYSQL_DATABASE}-${stamp}.sql.gz.age"
temporary="$(mktemp "$BACKUP_DIR/.spectrum-backup.XXXXXX")"
trap 'rm -f "$temporary"' EXIT

mysqldump --defaults-extra-file="$MYSQL_CNF" --single-transaction --routines --triggers --events --hex-blob --no-tablespaces "$MYSQL_DATABASE" \
  | gzip -c \
  | age --recipient "$BACKUP_AGE_RECIPIENT" --output "$temporary"
mv "$temporary" "$output"
if command -v sha256sum >/dev/null 2>&1; then sha256sum "$output" > "$output.sha256"; else shasum -a 256 "$output" > "$output.sha256"; fi
chmod 600 "$output" "$output.sha256"
printf 'Encrypted backup created: %s\n' "$output"
