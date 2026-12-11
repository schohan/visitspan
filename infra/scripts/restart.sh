#!/usr/bin/env bash
# Start or restart the stack from the images already on this host. No build.
#
# Use this after editing the env file (REPORTING_WHATSAPP_*, ALERT_WEBHOOK_URL,
# PROXY, BETTER_AUTH_URL, ...), or to start the stack after stop.sh.
#
# Usage:
#   infra/scripts/restart.sh                  recreate the application containers
#   infra/scripts/restart.sh --no-recreate    start whatever is stopped, touch nothing else

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

usage() {
  cat <<EOF
Usage: infra/scripts/restart.sh [--no-recreate]

Recreates the application containers so they read $env_file again.
MongoDB is not restarted. --no-recreate only starts stopped containers.
Starts the reporting worker when the WhatsApp settings are complete and the
Caddy proxy when PROXY=caddy.
EOF
  exit 2
}

recreate=1
while [[ $# -gt 0 ]]; do
  case $1 in
    -h|--help) usage ;;
    --no-recreate) recreate=0; shift ;;
    *) die "Unknown argument: $1" ;;
  esac
done

prepare
require_secrets
ensure_dirs
warn_mongo_exposure

if [[ "$recreate" -eq 1 ]]; then
  up_flags=--force-recreate
fi
for name in "$control_plane_image" "$execution_plane_image"; do
  docker image inspect "${name}:current" >/dev/null 2>&1 || die "No ${name}:current image. Run: visitspan deploy"
done

start_apps || { show_failure_logs; die "The stack did not become healthy."; }
wait_for_control_plane
