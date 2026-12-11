#!/usr/bin/env bash
# Remove old release images and stale build cache.
#
# Keeps :current, :previous, and the newest IMAGE_KEEP releases from
# releases.log (default 5). deploy.sh runs this after every successful release.
#
# Usage: infra/scripts/prune.sh

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

usage() {
  cat <<EOF
Usage: infra/scripts/prune.sh

Removes release image tags older than the newest IMAGE_KEEP releases, dangling
layers, and build cache older than seven days. :current and :previous stay.
EOF
  exit 2
}

while [[ $# -gt 0 ]]; do
  case $1 in
    -h|--help) usage ;;
    *) die "Unknown argument: $1" ;;
  esac
done

prepare
before=$(docker system df --format '{{.Type}} {{.Size}}' 2>/dev/null | awk '$1 == "Images" || $1 == "Build" { printf "%s ", $0 }' || true)
prune_images
after=$(docker system df --format '{{.Type}} {{.Size}}' 2>/dev/null | awk '$1 == "Images" || $1 == "Build" { printf "%s ", $0 }' || true)
log "Docker disk use before: ${before:-unknown}"
log "Docker disk use after:  ${after:-unknown}"
