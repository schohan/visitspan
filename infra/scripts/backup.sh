#!/usr/bin/env bash
# Full backup: a database archive, then a copy off this machine.
#
# 1. backup-db.sh writes a mongodump archive to $VISITSPAN_DATA_DIR/backups.
# 2. When BACKUP_REMOTE is set, the archives are copied there. With
#    BACKUP_RECORDINGS=1 the recordings and artifacts are copied too.
#
# BACKUP_REMOTE in the env file is one of:
#   rsync:USER@HOST:/path      needs rsync and key-based ssh to HOST
#   rclone:REMOTE:path         needs rclone with REMOTE configured (S3, B2, ...)
#
# Copies are additive: files are never deleted at the destination, so a wiped
# local disk cannot wipe the remote copy. Prune the destination yourself.
# This is what `visitspan cron install` schedules every night.
#
# Usage:
#   infra/scripts/backup.sh
#   infra/scripts/backup.sh --local-only

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

usage() {
  cat <<EOF
Usage: infra/scripts/backup.sh [--local-only]

Writes a database archive under \$VISITSPAN_DATA_DIR/backups, then copies the
archives to BACKUP_REMOTE from $env_file. Set BACKUP_RECORDINGS=1 to copy
recordings and artifacts as well. --local-only skips the copy.
EOF
  exit 2
}

local_only=0
while [[ $# -gt 0 ]]; do
  case $1 in
    -h|--help) usage ;;
    --local-only) local_only=1; shift ;;
    *) die "Unknown argument: $1" ;;
  esac
done

prepare

copy_to_remote() {
  local src=$1 sub=$2 target=${BACKUP_REMOTE#*:}
  [[ -d "$src" ]] || return 0
  case $BACKUP_REMOTE in
    rsync:*)
      command -v rsync >/dev/null 2>&1 || die "Install rsync to use BACKUP_REMOTE=$BACKUP_REMOTE."
      rsync -a --partial -e "ssh -o BatchMode=yes" "$src/" "${target%/}/$sub/"
      ;;
    rclone:*)
      command -v rclone >/dev/null 2>&1 || die "Install rclone to use BACKUP_REMOTE=$BACKUP_REMOTE."
      rclone copy "$src" "${target%/}/$sub"
      ;;
    *) die "BACKUP_REMOTE must start with rsync: or rclone:" ;;
  esac
}

trim_cron_log() {
  local file=$VISITSPAN_DATA_DIR/logs/cron.log tmp
  [[ -f "$file" ]] || return 0
  tmp=$(mktemp "$file.XXXXXX")
  tail -n 2000 "$file" > "$tmp"
  mv "$tmp" "$file"
}

fail() {
  send_alert "Backup failed: $1" || true
  die "$1"
}

log "Backup started $(date -u +%Y-%m-%dT%H:%M:%SZ)"
"$scripts_dir/backup-db.sh" || fail "mongodump failed."

if [[ "$local_only" -eq 0 && -n "${BACKUP_REMOTE:-}" ]]; then
  log "Copying archives to $BACKUP_REMOTE"
  copy_to_remote "$VISITSPAN_DATA_DIR/backups" backups || fail "Could not copy archives to $BACKUP_REMOTE."
  if [[ "${BACKUP_RECORDINGS:-0}" == "1" ]]; then
    log "Copying recordings and artifacts to $BACKUP_REMOTE"
    copy_to_remote "$VISITSPAN_DATA_DIR/video-storage" video-storage || fail "Could not copy recordings to $BACKUP_REMOTE."
    copy_to_remote "$VISITSPAN_DATA_DIR/video-artifacts" video-artifacts || fail "Could not copy artifacts to $BACKUP_REMOTE."
  fi
  log "Off-host copy finished."
elif [[ "$local_only" -eq 0 ]]; then
  log "warning: BACKUP_REMOTE is not set. The archives are only on this machine's disk."
fi

trim_cron_log
log "Backup finished $(date -u +%Y-%m-%dT%H:%M:%SZ)"
