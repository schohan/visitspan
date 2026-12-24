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

run_app_script src/scripts/pass.ts "$@"
