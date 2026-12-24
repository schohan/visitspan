#!/usr/bin/env bash
# List, add or remove superadmins, who manage every tenant and user.
#
#   infra/scripts/superadmin.sh list
#   infra/scripts/superadmin.sh add <email>
#   infra/scripts/superadmin.sh remove <email>
#
# The account must already exist. The last superadmin cannot be removed.
# On a deployed host this runs inside the running control-plane container.

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

run_app_script src/scripts/superadmin.ts "$@"
