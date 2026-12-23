#!/usr/bin/env bash
# Copy recordings and artifacts back from BACKUP_REMOTE. Files that are already
# here and unchanged are skipped, and nothing on this server is deleted.
#
# Usage: visitspan --env ENVIRONMENT restore-files --yes

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

usage() {
  cat <<EOF
Usage: visitspan --env ENVIRONMENT restore-files --yes

Copies video-storage and video-artifacts from BACKUP_REMOTE into
\$VISITSPAN_DATA_DIR. Restore the database as well: it says which files belong
to which recording. A file on the server with the same name is replaced when it
differs. Nothing is deleted.
EOF
  exit 2
}

[[ $# -eq 1 && "$1" == "--yes" ]] || usage
[[ -n "${VISITSPAN_EXPECT_ENV:-}" ]] || die "Name the environment: visitspan --env staging restore-files --yes"
prepare
ensure_dirs
[[ -n "${BACKUP_REMOTE:-}" ]] || die "BACKUP_REMOTE is empty in $env_file."

for folder in video-storage video-artifacts; do
  log "Copying $folder from $BACKUP_REMOTE"
  source=${BACKUP_REMOTE#*:}
  source=${source%/}/$folder
  target=$VISITSPAN_DATA_DIR/$folder
  case $BACKUP_REMOTE in
    rsync:*) rsync -a --partial -e "ssh -o BatchMode=yes" "$source/" "$target/" || die "Could not copy $folder." ;;
    rclone:*) rclone copy "$source" "$target" || die "Could not copy $folder." ;;
    *) die "BACKUP_REMOTE must start with rsync: or rclone:" ;;
  esac
done
log "Recordings are back in $VISITSPAN_DATA_DIR."
