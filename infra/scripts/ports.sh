#!/usr/bin/env bash
# Show or change the ports and bind addresses. All of them live in one block of
# the env file; this command edits that block safely.
#
#   service        port setting      interface setting
#   control plane  CP_PORT           CP_BIND
#   execution API  EXEC_API_PORT     EXEC_API_BIND
#   MongoDB        MONGO_PORT        MONGO_BIND
#
# For the control plane and execution API, the one port is both the port the
# process listens on inside its container and the port published on the host.
# MongoDB always listens on 27017 inside the Compose network, so only its
# published port changes and MONGODB_URI is untouched.
#
# Usage:
#   infra/scripts/ports.sh
#   infra/scripts/ports.sh set cp=3100 api=8100 db=27117 [--apply]
#   infra/scripts/ports.sh set cp-bind=0.0.0.0 --apply

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

usage() {
  cat <<EOF
Usage: infra/scripts/ports.sh [show]
       infra/scripts/ports.sh set KEY=VALUE... [--apply] [--force]

show            Print each service's interface, port, and address. This is the default.
set             Change one or more settings in $env_file.

  cp=PORT         control plane port           (CP_PORT)
  api=PORT        execution API port           (EXEC_API_PORT)
  db=PORT         MongoDB published port       (MONGO_PORT)
  cp-bind=ADDR    control plane interface      (CP_BIND)
  api-bind=ADDR   execution API interface      (EXEC_API_BIND)
  db-bind=ADDR    MongoDB interface            (MONGO_BIND)

ADDR is 127.0.0.1 (this machine only), 0.0.0.0 (all interfaces), or an address
of this host. Keep db-bind on 127.0.0.1: MongoDB has no authentication.

  --apply   Run restart.sh afterward so the containers use the new values.
  --force   Skip the check that a new port is free on this host.

Without --apply the file is updated and the running containers keep the old
ports until you run: visitspan restart
EOF
  exit 2
}

load_env
apply_defaults

show_ports() {
  local cp_host=$CP_BIND api_host=$EXEC_API_BIND db_host=$MONGO_BIND
  [[ "$cp_host" == "0.0.0.0" || "$cp_host" == "::" ]] && cp_host=127.0.0.1
  [[ "$api_host" == "0.0.0.0" || "$api_host" == "::" ]] && api_host=127.0.0.1
  [[ "$db_host" == "0.0.0.0" || "$db_host" == "::" ]] && db_host=127.0.0.1
  printf '%-15s %-12s %-6s %-34s %s\n' "SERVICE" "INTERFACE" "PORT" "ADDRESS" "SETTINGS"
  printf '%-15s %-12s %-6s %-34s %s\n' "Control plane" "$CP_BIND" "$CP_PORT" "http://$cp_host:$CP_PORT/" "CP_BIND, CP_PORT"
  printf '%-15s %-12s %-6s %-34s %s\n' "Execution API" "$EXEC_API_BIND" "$EXEC_API_PORT" "http://$api_host:$EXEC_API_PORT/health" "EXEC_API_BIND, EXEC_API_PORT"
  printf '%-15s %-12s %-6s %-34s %s\n' "MongoDB" "$MONGO_BIND" "$MONGO_PORT" "mongodb://$db_host:$MONGO_PORT" "MONGO_BIND, MONGO_PORT"
  log ""
  log "Public origin (BETTER_AUTH_URL): $BETTER_AUTH_URL"
  if [[ "$PROXY" == "caddy" ]]; then
    log "Caddy proxy: ports 80 and 443 for $PUBLIC_HOST, forwarding to control-plane:$CP_PORT"
  fi
  log "Settings file: $env_file"
}

valid_bind() {
  [[ "$1" == "localhost" || "$1" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ || "$1" =~ ^[0-9a-fA-F:]+$ ]]
}

action=${1:-show}
case $action in
  -h|--help) usage ;;
  show) show_ports; exit 0 ;;
  set) shift ;;
  *) usage ;;
esac

apply=0
force=0
current_cp=$CP_PORT current_api=$EXEC_API_PORT current_db=$MONGO_PORT
new_cp=$CP_PORT new_api=$EXEC_API_PORT new_db=$MONGO_PORT
new_cp_bind=$CP_BIND new_api_bind=$EXEC_API_BIND new_db_bind=$MONGO_BIND
changed=0

[[ $# -gt 0 ]] || usage
while [[ $# -gt 0 ]]; do
  case $1 in
    --apply) apply=1 ;;
    --force) force=1 ;;
    cp=*) new_cp=${1#*=} ;;
    api=*) new_api=${1#*=} ;;
    db=*) new_db=${1#*=} ;;
    cp-bind=*) new_cp_bind=${1#*=} ;;
    api-bind=*) new_api_bind=${1#*=} ;;
    db-bind=*) new_db_bind=${1#*=} ;;
    -h|--help) usage ;;
    *) die "Unknown setting: $1. Use cp=, api=, db=, cp-bind=, api-bind=, or db-bind=." ;;
  esac
  shift
done

for pair in "cp:$new_cp" "api:$new_api" "db:$new_db"; do
  valid_port "${pair#*:}" || die "${pair%%:*}=${pair#*:} is not a port number from 1 to 65535."
done
for pair in "cp-bind:$new_cp_bind" "api-bind:$new_api_bind" "db-bind:$new_db_bind"; do
  valid_bind "${pair#*:}" || die "${pair%%:*}=${pair#*:} is not an IP address or localhost."
done

CP_PORT=$new_cp EXEC_API_PORT=$new_api MONGO_PORT=$new_db
validate_ports

# Free-port check, only for ports that are changing.
if [[ "$force" -eq 0 ]]; then
  for pair in "$new_cp:$current_cp" "$new_api:$current_api" "$new_db:$current_db"; do
    new=${pair%%:*}
    old=${pair#*:}
    if [[ "$new" != "$old" ]] && port_in_use "$new"; then
      die "Port $new is already in use on this host. Pick another, or pass --force."
    fi
  done
fi

update() {
  local key=$1 old=$2 new=$3
  if [[ "$old" != "$new" ]]; then
    set_env_var "$key" "$new"
    log "$key: $old -> $new"
    changed=1
  fi
}
update CP_PORT "$current_cp" "$new_cp"
update EXEC_API_PORT "$current_api" "$new_api"
update MONGO_PORT "$current_db" "$new_db"
update CP_BIND "$CP_BIND" "$new_cp_bind"
update EXEC_API_BIND "$EXEC_API_BIND" "$new_api_bind"
update MONGO_BIND "$MONGO_BIND" "$new_db_bind"

if [[ "$changed" -eq 0 ]]; then
  log "Nothing to change. The settings already have those values."
  exit 0
fi

# Without a proxy, BETTER_AUTH_URL is usually http://<host>:<CP_PORT>. Keep it
# pointing at the control plane. A custom origin is never rewritten.
if [[ "$new_cp" != "$current_cp" && "$PROXY" == "none" ]]; then
  case $BETTER_AUTH_URL in
    *":$current_cp")
      set_env_var BETTER_AUTH_URL "${BETTER_AUTH_URL%":$current_cp"}:$new_cp"
      log "BETTER_AUTH_URL: $BETTER_AUTH_URL -> ${BETTER_AUTH_URL%":$current_cp"}:$new_cp"
      ;;
    *":$current_cp/"*)
      log "warning: BETTER_AUTH_URL ($BETTER_AUTH_URL) still names port $current_cp. Update it by hand if operators should reach the new port directly."
      ;;
    *)
      log "BETTER_AUTH_URL ($BETTER_AUTH_URL) does not name the control plane port, so it was left alone. Make sure it is the origin operators open."
      ;;
  esac
fi
if [[ "$new_db_bind" != "127.0.0.1" && "$new_db_bind" != "localhost" ]]; then
  log "warning: MongoDB will be published on $new_db_bind without authentication. Keep db-bind=127.0.0.1 unless that interface is firewalled."
fi

if [[ "$apply" -eq 1 ]]; then
  log "Applying: recreating the containers on the new ports"
  exec "$scripts_dir/restart.sh"
fi
log "Saved to $env_file. The running containers keep the old ports until you run: visitspan restart"
