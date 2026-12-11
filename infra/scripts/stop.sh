#!/usr/bin/env bash
# Stop the application containers. MongoDB keeps running unless --all is set.
#
# Usage:
#   infra/scripts/stop.sh
#   infra/scripts/stop.sh --all

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

usage() {
  cat <<EOF
Usage: infra/scripts/stop.sh [--all]

Stops the control plane, execution plane, and reporting worker.
--all also stops MongoDB. The database files in \$VISITSPAN_DATA_DIR/mongo are kept.
EOF
  exit 2
}

all=0
while [[ $# -gt 0 ]]; do
  case $1 in
    -h|--help) usage ;;
    --all) all=1; shift ;;
    *) die "Unknown argument: $1" ;;
  esac
done

prepare
stop_apps
if [[ "$all" -eq 1 ]]; then
  compose stop mongo
  log "Stopped the applications and MongoDB."
else
  log "Stopped the applications. MongoDB is still running."
fi
