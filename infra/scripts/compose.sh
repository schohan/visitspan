#!/usr/bin/env bash
# Run docker compose against this checkout's stack.
#
# Usage:
#   infra/scripts/compose.sh ps
#   infra/scripts/compose.sh logs -f execution-worker
#   infra/scripts/compose.sh up -d --scale execution-worker=2

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

if [[ $# -eq 0 || "$1" == "-h" || "$1" == "--help" ]]; then
  cat <<EOF
Usage: infra/scripts/compose.sh COMPOSE-ARGS...

Examples:
  infra/scripts/compose.sh ps
  infra/scripts/compose.sh logs -f control-plane
  infra/scripts/compose.sh up -d --scale execution-worker=2
EOF
  [[ $# -eq 0 ]] && exit 2
  exit 0
fi

prepare
compose "$@"
