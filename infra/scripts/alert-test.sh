#!/usr/bin/env bash
# Send one test alert, to prove that it reaches the person on call.
#
# Usage: infra/scripts/alert-test.sh

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

[[ $# -eq 0 ]] || { echo "Usage: infra/scripts/alert-test.sh" >&2; exit 2; }
prepare
[[ -n "${ALERT_WEBHOOK_URL:-}" ]] || die "ALERT_WEBHOOK_URL is empty in $env_file."
send_alert "Test alert from $VISITSPAN_ENV. Nothing is wrong." || die "The alert was not accepted. Check ALERT_WEBHOOK_URL."
log "Sent. Check that it reached the person on call."
