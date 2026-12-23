#!/usr/bin/env bash
# Replace the Compose MongoDB database from a backup-db.sh archive.
#
# Stops the app containers, restores with mongorestore --drop, then starts
# them again. The archive may come from a database with another name: its
# collections are written to this environment's database. Collections in the archive replace the current ones. Collections
# that are not in the archive are left as they are. MongoDB itself keeps running.
#
# Usage: visitspan --env ENVIRONMENT restore --yes path/to/visitspan-visitspan-TIMESTAMP.archive.gz

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

usage() {
  cat <<EOF
Usage: visitspan --env ENVIRONMENT restore --yes [--from DATABASE] ARCHIVE

Stops the control plane and execution plane, restores ARCHIVE into the
Compose mongo service, runs migrations, and starts the apps again.

  --env ENVIRONMENT  development, staging or production. It must be the one here.
  --from DATABASE    The database inside the archive. The default is the name in
                     the file name, visitspan-DATABASE-TIMESTAMP.archive.gz.
EOF
  exit 2
}

confirmed=0
archive=
source_db=
while [[ $# -gt 0 ]]; do
  case $1 in
    -h|--help) usage ;;
    --yes) confirmed=1; shift ;;
    --from)
      [[ $# -ge 2 ]] || die "--from needs a database name."
      source_db=$2
      shift 2
      ;;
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
[[ -n "${VISITSPAN_EXPECT_ENV:-}" ]] || die "Name the environment to replace: visitspan --env staging restore --yes ARCHIVE"
[[ -f "$archive" ]] || die "Backup not found: $archive"
archive=$(cd "$(dirname "$archive")" && pwd)/$(basename "$archive")
gzip -t "$archive"

if [[ -z "$source_db" ]]; then
  [[ "$(basename "$archive")" =~ ^visitspan-(.+)-[0-9]{8}T[0-9]{6}Z\.archive\.gz$ ]] || die "Cannot tell which database is in this archive. Add --from DATABASE."
  source_db=${BASH_REMATCH[1]}
fi
[[ "$source_db" =~ ^[A-Za-z0-9_-]+$ ]] || die "--from must contain only letters, numbers, underscores, and hyphens."

prepare
require_secrets
ensure_mongo
log "Stopping application containers"
stop_apps
log "Restoring $source_db from $archive into $MONGODB_DB"
if ! mongo_tool mongorestore --drop --archive --gzip \
  --nsInclude "${source_db}.*" --nsFrom "${source_db}.*" --nsTo "${MONGODB_DB}.*" < "$archive"; then
  die "mongorestore failed. Application containers are still stopped. MongoDB was left running."
fi
seed_database || die "The database was restored, but its migrations failed. Application containers are still stopped."
log "Starting application containers"
if ! start_apps || ! wait_for_control_plane; then
  show_failure_logs
  die "The database was restored, but the applications did not become healthy."
fi
log "Restored $archive"
