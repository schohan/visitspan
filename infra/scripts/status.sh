#!/usr/bin/env bash
# Show the stack, and exit non-zero when anything is wrong.
#
# Checks: every expected container is running and healthy, the control plane
# answers /api/ready, the data disk is below DISK_ALERT_PERCENT full, video jobs
# are moving, and (staging and production) a backup was made in the last day.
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
releases. Exits 1 when a container is down or unhealthy, /api/ready fails,
the data disk is too full, recordings wait but no video job has started for an hour,
or (staging and production) the newest backup is over 26 hours old.

  --check   Print nothing when healthy. When something is wrong, print the
            problems, exit 1, and post to ALERT_WEBHOOK_URL when the
            problems change (and on recovery), not every run. An alert that
            could not be sent is tried again on the next run.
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
failed_jobs=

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

# Recordings that nobody is processing, and jobs that failed today.
collect_job_problems() {
  local result waiting
  # shellcheck disable=SC2016
  result=$(mongo_exec mongosh --quiet --norc --eval '
    db.getSiblingDB("admin").auth("root", process.env.MONGODB_ROOT_PASSWORD);
    const jobs = db.getSiblingDB(process.env.MONGODB_DB).processingJobs;
    const ago = (hours) => new Date(Date.now() - hours * 3600000);
    const moving = jobs.countDocuments({ $or: [{ status: "running" }, { startedAt: { $gte: ago(1) } }] });
    const waiting = moving ? 0 : jobs.countDocuments({ status: "queued", createdAt: { $lt: ago(1) } });
    print(waiting + " " + jobs.countDocuments({ status: "failed", completedAt: { $gte: ago(24) } }));
  ' 2>/dev/null) || return 0
  [[ "$result" =~ ^([0-9]+)\ ([0-9]+)$ ]] || return 0
  waiting=${BASH_REMATCH[1]}
  failed_jobs=${BASH_REMATCH[2]}
  [[ "$waiting" -eq 0 ]] || problems+=("$waiting video job(s) are waiting and none has started for an hour")
}

# A backup that stopped running is silent, so look for the archive itself.
collect_backup_problems() {
  [[ "$VISITSPAN_ENV" != development && -f "$VISITSPAN_DATA_DIR/releases.log" ]] || return 0
  if [[ -z "$(find "$VISITSPAN_DATA_DIR/backups" -name '*.archive.gz' -mmin -1560 2>/dev/null | head -n 1)" ]]; then
    problems+=("no database backup in the last 26 hours")
  fi
}

collect_problems
collect_job_problems
collect_backup_problems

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
    # Alert when the problems change, not on every check. Numbers are left out,
    # so a disk going from 91% to 92% is not a new problem.
    current=${summary//[0-9]/}
    if [[ "$previous" != "$current" ]]; then
      if send_alert "PROBLEM: $summary"; then
        printf '%s\n' "$current" > "$state_file"
      else
        # The state stays as it was, so the next check tries again.
        printf 'warning: the alert could not be sent\n'
      fi
    fi
    exit 1
  fi
  if [[ "$previous" != "ok" ]]; then
    printf '%s RECOVERED\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    if ! send_alert "Recovered. All services are healthy."; then
      printf 'warning: the alert could not be sent\n'
      exit 0
    fi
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
[[ -z "$failed_jobs" ]] || log "Failed video jobs in the last 24 hours: $failed_jobs"
if [[ "$VISITSPAN_ENV" != development ]]; then
  [[ -n "${BACKUP_REMOTE:-}" ]] || log "warning: BACKUP_REMOTE is empty. Backups exist only on this server."
  [[ -n "${ALERT_WEBHOOK_URL:-}" ]] || log "warning: ALERT_WEBHOOK_URL is empty. Nobody is told about problems."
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
