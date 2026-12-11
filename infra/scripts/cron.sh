#!/usr/bin/env bash
# Install, show, or remove this environment's cron jobs.
#
# The jobs, in the operator's own crontab:
#   02:30 daily    visitspan backup          database archive plus off-host copy
#   every 5 min    visitspan status --check  silent unless something is wrong;
#                                            alerts through ALERT_WEBHOOK_URL
#   Sunday 03:45   visitspan prune           old release images and build cache
#
# Output is appended to $VISITSPAN_DATA_DIR/logs/cron.log. The block is
# delimited by marker comments, so other crontab entries are never touched and
# a second environment (another folder) has its own block.
#
# Usage:
#   infra/scripts/cron.sh install
#   infra/scripts/cron.sh show
#   infra/scripts/cron.sh remove

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

usage() {
  cat <<EOF
Usage: infra/scripts/cron.sh install|show|remove

Manages the backup, health check, and prune entries in your crontab.
EOF
  exit 2
}

[[ $# -eq 1 ]] || usage
action=$1
case $action in
  -h|--help) usage ;;
  install|show|remove) ;;
  *) die "Unknown action: $action" ;;
esac

command -v crontab >/dev/null 2>&1 || die "crontab is not installed. Install cron, or schedule the commands another way."
prepare

begin="# >>> visitspan:${COMPOSE_PROJECT_NAME} >>>"
end="# <<< visitspan:${COMPOSE_PROJECT_NAME} <<<"
launcher="$home_dir/bin/visitspan"
cron_log="$VISITSPAN_DATA_DIR/logs/cron.log"
path_prefix="PATH=/usr/local/bin:/usr/bin:/bin"

current_without_block() {
  crontab -l 2>/dev/null | awk -v b="$begin" -v e="$end" '
    $0 == b { skip = 1; next }
    $0 == e { skip = 0; next }
    !skip { print }
  ' || true
}

block() {
  printf '%s\n' "$begin"
  printf '30 2 * * * %s "%s" backup >> "%s" 2>&1\n' "$path_prefix" "$launcher" "$cron_log"
  printf '*/5 * * * * %s "%s" status --check >> "%s" 2>&1\n' "$path_prefix" "$launcher" "$cron_log"
  printf '45 3 * * 0 %s "%s" prune >> "%s" 2>&1\n' "$path_prefix" "$launcher" "$cron_log"
  printf '%s\n' "$end"
}

case $action in
  show)
    crontab -l 2>/dev/null | awk -v b="$begin" -v e="$end" '
      $0 == b { show = 1 }
      show { print }
      $0 == e { show = 0 }
    ' | { grep . || log "No visitspan cron jobs are installed for ${COMPOSE_PROJECT_NAME}."; } || true
    ;;
  install)
    ensure_dirs
    # Build the whole table first, then hand it to crontab in one write.
    new_table=$(current_without_block; block)
    printf '%s\n' "$new_table" | crontab -
    log "Installed cron jobs for ${COMPOSE_PROJECT_NAME}:"
    block
    [[ -n "${BACKUP_REMOTE:-}" ]] || log "warning: BACKUP_REMOTE is not set in $env_file. Backups stay on this disk until you set it."
    [[ -n "${ALERT_WEBHOOK_URL:-}" ]] || log "warning: ALERT_WEBHOOK_URL is not set in $env_file. Health problems will only be written to $cron_log."
    ;;
  remove)
    new_table=$(current_without_block)
    printf '%s\n' "$new_table" | crontab -
    log "Removed the visitspan cron jobs for ${COMPOSE_PROJECT_NAME}."
    ;;
esac
