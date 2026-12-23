#!/usr/bin/env bash
# Show the stack, and exit non-zero when anything is wrong.
#
# Checks: every expected container is running and healthy, the control plane
# answers /api/ready, and the data disk is below DISK_ALERT_PERCENT full.
#
# Usage:
#   infra/scripts/status.sh            full report, exit 1 on any problem
#   infra/scripts/status.sh --check    silent when healthy; for cron and monitors

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

usage() {
  cat <<EOF
Usage: infra/scripts/status.sh [--check]

Prints container state, the control plane health response, disk use, and recent
releases. Exits 1 when a container is down or unhealthy, /api/ready fails, or
the data disk is too full.

  --check   Print nothing when healthy. When something is wrong, print the
            problems, exit 1, and post to ALERT_WEBHOOK_URL on the change from
            healthy to unhealthy (and again on recovery), not every run.
EOF
  exit 2
}

check_only=0
while [[ $# -gt 0 ]]; do
  case $1 in
    -h|--help) usage ;;
    --check) check_only=1; shift ;;
    *) die "Unknown argument: $1" ;;
  esac
done

[[ "$check_only" -eq 0 ]] || export VISITSPAN_QUIET=1
prepare

expected_services() {
  printf '%s\n' mongo control-plane execution-api execution-worker
  if whatsapp_configured; then
    printf '%s\n' reporting-worker
  fi
  if [[ "$PROXY" == "caddy" ]]; then
    printf '%s\n' caddy
  fi
}

problems=()
body=
url=$(control_plane_url)
disk_percent=

collect_problems() {
  local svc cid state health
  while IFS= read -r svc; do
    cid=$(compose_all ps -q "$svc" 2>/dev/null | head -n 1 || true)
    if [[ -z "$cid" ]]; then
      problems+=("$svc is not running")
      continue
    fi
    state=$(docker inspect -f '{{.State.Status}}' "$cid" 2>/dev/null || echo unknown)
    health=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$cid" 2>/dev/null || true)
    if [[ "$state" != "running" ]]; then
      problems+=("$svc is $state")
    elif [[ -n "$health" && "$health" != "healthy" ]]; then
      problems+=("$svc is $health")
    fi
  done < <(expected_services)

  if command -v curl >/dev/null 2>&1; then
    if ! body=$(curl --fail --silent --show-error --max-time 5 "$url" 2>&1); then
      problems+=("control plane did not answer at $url")
      body=
    fi
  fi

  if [[ -d "$VISITSPAN_DATA_DIR" ]]; then
    disk_percent=$(df -Pk "$VISITSPAN_DATA_DIR" | awk 'NR == 2 { gsub("%", "", $5); print $5 }')
    if [[ "$disk_percent" =~ ^[0-9]+$ && "$disk_percent" -ge "$DISK_ALERT_PERCENT" ]]; then
      problems+=("data disk is ${disk_percent}% full (limit ${DISK_ALERT_PERCENT}%)")
    fi
  fi
}

collect_problems

summary=
if [[ ${#problems[@]} -gt 0 ]]; then
  summary=$(printf '%s; ' "${problems[@]}")
  summary=${summary%; }
fi

if [[ "$check_only" -eq 1 ]]; then
  mkdir -p "$VISITSPAN_DATA_DIR"
  state_file=$VISITSPAN_DATA_DIR/.health-state
  previous=ok
  if [[ -f "$state_file" ]]; then
    previous=$(cat "$state_file")
  fi
  if [[ ${#problems[@]} -gt 0 ]]; then
    printf '%s PROBLEM %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$summary"
    if [[ "$previous" != "fail" ]]; then
      send_alert "PROBLEM: $summary"
    fi
    echo fail > "$state_file"
    exit 1
  fi
  if [[ "$previous" == "fail" ]]; then
    printf '%s RECOVERED\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    send_alert "Recovered. All services are healthy."
  fi
  echo ok > "$state_file"
  exit 0
fi

compose_all ps
if [[ -n "$body" ]]; then
  log "$url $body"
fi
if [[ -n "$disk_percent" ]]; then
  log "Data disk: ${disk_percent}% used ($VISITSPAN_DATA_DIR)"
fi
if [[ -f "$VISITSPAN_DATA_DIR/releases.log" ]]; then
  log "Recent releases:"
  tail -5 "$VISITSPAN_DATA_DIR/releases.log"
fi
if [[ ${#problems[@]} -gt 0 ]]; then
  log ""
  log "PROBLEMS:"
  printf '  - %s\n' "${problems[@]}"
  exit 1
fi
log "OK"
