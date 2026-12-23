#!/usr/bin/env bash
# Create a sign-in account or reset a password.
#
#   infra/scripts/pass.sh add <email> [--name <name>] [--password <password>]
#   infra/scripts/pass.sh reset <email> [--password <password>]
#
# On a deployed host this runs inside the running control-plane container, so
# it needs no Node or pnpm on the host. Over ssh, allocate a terminal so the
# password prompt works: ssh -t host visitspan pass reset you@example.com
#
# With no env file or no running container, for example a development checkout,
# it falls back to running the script from the checkout with node.

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

if [[ -f "$env_file" ]] && docker info >/dev/null 2>&1; then
  load_env
  apply_defaults
  announce_environment
  cid=$(compose ps -q control-plane 2>/dev/null | head -n 1 || true)
  if [[ -n "$cid" ]]; then
    if [[ -t 0 ]]; then
      exec "$scripts_dir/compose.sh" exec control-plane node --import tsx src/scripts/pass.ts "$@"
    fi
    exec "$scripts_dir/compose.sh" exec -T control-plane node --import tsx src/scripts/pass.ts "$@"
  fi
fi

cd "$root_dir/apps/control-plane"
exec node --import tsx src/scripts/pass.ts "$@"
