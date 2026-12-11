#!/usr/bin/env bash
# Replace the Compose MongoDB database from a backup-db.sh archive.
#
# Stops the app containers, restores with mongorestore --drop, then starts
# them again. Collections in the archive replace the current ones. Collections
# that are not in the archive are left as they are. MongoDB itself keeps running.
#
# Usage: infra/scripts/restore-db.sh --yes path/to/visitspan-visitspan-TIMESTAMP.archive.gz

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

usage() {
  cat <<EOF
Usage: infra/scripts/restore-db.sh --yes ARCHIVE

Stops the control plane and execution plane, restores ARCHIVE into the
Compose mongo service, and starts the apps again.
EOF
  exit 2
}

confirmed=0
archive=
while [[ $# -gt 0 ]]; do
  case $1 in
    -h|--help) usage ;;
    --yes) confirmed=1; shift ;;
    --) shift; break ;;
    -*) die "Unknown option: $1" ;;
    *)
      [[ -z "$archive" ]] || die "Only one archive can be given."
      archive=$1
      shift
      ;;
  esac
done

[[ -n "$archive" ]] || usage
[[ "$confirmed" -eq 1 ]] || die "Refusing to replace the database. Take a fresh backup, then re-run with --yes."
[[ -f "$archive" ]] || die "Backup not found: $archive"
archive=$(cd "$(dirname "$archive")" && pwd)/$(basename "$archive")
gzip -t "$archive"

prepare
ensure_mongo
log "Stopping application containers"
stop_apps
log "Restoring $archive"
if ! compose exec -T mongo mongorestore --drop --archive --gzip < "$archive"; then
  die "mongorestore failed. Application containers are still stopped. MongoDB was left running."
fi
log "Starting application containers"
if ! start_apps || ! wait_for_control_plane; then
  show_failure_logs
  die "The database was restored, but the applications did not become healthy."
fi
log "Restored $archive"
