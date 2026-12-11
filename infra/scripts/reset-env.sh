#!/usr/bin/env bash
# Reset an existing non-production VisitSpan environment.
#
# Stops and removes the Compose stack, deletes the MongoDB files and other
# generated files under VISITSPAN_DATA_DIR, removes the cron jobs, and removes
# the environment file.
#
# Guardrails:
#   - Refuses to run if MONGODB_DB does not end with -dev or -test.
#   - Refuses to run if the system environment, env file path, or any setting
#     in the env file indicates a production setup (prod or production).
#   - Requires interactive confirmation on a terminal by typing MONGODB_DB.
#
# Usage:
#   infra/scripts/reset-env.sh
#   infra/scripts/reset-env.sh --keep-models
#   infra/scripts/reset-env.sh --remove-images

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

usage() {
  cat <<EOF
Usage: infra/scripts/reset-env.sh [--keep-models] [--remove-images]

Clears the Docker Compose stack, removes the MongoDB files and other generated
files under VISITSPAN_DATA_DIR, removes the cron jobs, and deletes $env_file.

Refuses to run on production environments:
  - MONGODB_DB must end with -dev or -test.
  - Neither the system environment nor $env_file may contain prod/production.

  --keep-models     Keep downloaded detector weights under \$VISITSPAN_DATA_DIR/models.
  --remove-images   Also remove every local tag of the two application images.
EOF
  exit 2
}

keep_models=0
remove_images=0
while [[ $# -gt 0 ]]; do
  case $1 in
    -h|--help) usage ;;
    --keep-models) keep_models=1; shift ;;
    --remove-images) remove_images=1; shift ;;
    *) die "Unknown argument: $1" ;;
  esac
done

to_lower() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

has_prod_marker() {
  local lower
  lower=$(to_lower "$1")
  [[ "$lower" =~ (^|[^a-z0-9])(prod|production)([^a-z0-9]|$) ]]
}

check_system_env() {
  local var val
  while IFS= read -r var; do
    case $var in
      ENV|ENVIRONMENT|STAGE|*_ENV|*_ENVIRONMENT|*_STAGE|COMPOSE_PROJECT_NAME|MONGODB_DB|MONGODB_URI|BETTER_AUTH_URL|VISITSPAN_DATA_DIR|VISITSPAN_ENV_FILE)
        val=${!var:-}
        if [[ -n "$val" ]] && has_prod_marker "$val"; then
          die "Refusing to reset: system environment variable ${var} indicates a production environment."
        fi
        ;;
    esac
  done < <(compgen -e)
}

check_env_file() {
  local line key val
  if has_prod_marker "$env_file"; then
    die "Refusing to reset: env file path ($env_file) indicates a production environment."
  fi
  [[ -f "$env_file" ]] || die "Missing $env_file. Nothing to reset."
  while IFS= read -r line || [[ -n "$line" ]]; do
    line=${line#"${line%%[![:space:]]*}"}
    [[ -z "$line" || "$line" == \#* ]] && continue
    line=${line#export }
    [[ "$line" == *=* ]] || continue
    key=${line%%=*}
    val=${line#*=}
    val=${val#"${val%%[![:space:]]*}"}
    val=${val%"${val##*[![:space:]]}"}
    if [[ "$val" == \"*\" && "$val" == *\" ]]; then
      val=${val#\"}
      val=${val%\"}
    elif [[ "$val" == \'*\' && "$val" == *\' ]]; then
      val=${val#\'}
      val=${val%\'}
    fi
    if [[ -n "$val" ]] && has_prod_marker "$val"; then
      die "Refusing to reset: ${key} in ${env_file} indicates a production environment."
    fi
  done < "$env_file"
}

check_database_name() {
  local db_lower uri_no_query uri_rest uri_db uri_db_lower
  db_lower=$(to_lower "$MONGODB_DB")
  if has_prod_marker "$MONGODB_DB"; then
    die "Refusing to reset: MONGODB_DB ($MONGODB_DB) indicates a production environment."
  fi
  if [[ ! "$db_lower" =~ -(dev|test)$ ]]; then
    die "Refusing to reset: MONGODB_DB ($MONGODB_DB) must end with -dev or -test."
  fi
  if [[ -n "${MONGODB_URI:-}" ]]; then
    if has_prod_marker "$MONGODB_URI"; then
      die "Refusing to reset: MONGODB_URI indicates a production environment."
    fi
    uri_no_query=${MONGODB_URI%%\?*}
    uri_rest=${uri_no_query#*://}
    if [[ "$uri_rest" == */* ]]; then
      uri_db=${uri_rest#*/}
      uri_db=${uri_db%%/*}
      if [[ -n "$uri_db" ]]; then
        uri_db_lower=$(to_lower "$uri_db")
        if [[ ! "$uri_db_lower" =~ -(dev|test)$ ]]; then
          die "Refusing to reset: database '$uri_db' in MONGODB_URI must end with -dev or -test."
        fi
      fi
    fi
  fi
}

check_data_dir_safety() {
  local clean_data clean_home clean_root
  case $VISITSPAN_DATA_DIR in
    /*) ;;
    *) die "Refusing to reset: VISITSPAN_DATA_DIR ($VISITSPAN_DATA_DIR) must be an absolute path." ;;
  esac
  case $VISITSPAN_DATA_DIR in
    */../*|*/..|..) die "Refusing to reset: VISITSPAN_DATA_DIR cannot contain '..'." ;;
  esac
  clean_data=${VISITSPAN_DATA_DIR%/}
  clean_home=${HOME%/}
  clean_root=${root_dir%/}
  if [[ -z "$clean_data" || "$clean_data" == "$clean_home" || "$clean_data" == "$clean_root" ]]; then
    die "Refusing to reset: VISITSPAN_DATA_DIR ($VISITSPAN_DATA_DIR) points to a protected directory."
  fi
}

check_system_env
check_env_file
load_env
apply_defaults
check_database_name
check_data_dir_safety
require_docker

[[ -t 0 ]] || die "Refusing to reset without interactive confirmation on a terminal."

log "This will permanently reset the VisitSpan environment:"
log "  Compose project: $COMPOSE_PROJECT_NAME (containers and networks)"
log "  Database:        $MONGODB_DB (files in $VISITSPAN_DATA_DIR/mongo)"
log "  Generated files: $VISITSPAN_DATA_DIR/{mongo,video-storage,video-artifacts,backups,caddy,logs,releases.log}"
log "  Cron jobs:       the visitspan:$COMPOSE_PROJECT_NAME block in your crontab"
if [[ "$keep_models" -eq 0 ]]; then
  log "  Detector models: $VISITSPAN_DATA_DIR/models"
else
  log "  Detector models: kept ($VISITSPAN_DATA_DIR/models)"
fi
log "  Env file:        $env_file"
if [[ "$remove_images" -eq 1 ]]; then
  log "  Docker images:   every tag of ${control_plane_image} and ${execution_plane_image}"
fi
log ""
printf 'Are you sure you want to reset this environment? Type "%s" to continue: ' "$MONGODB_DB"
IFS= read -r reply || reply=""
if [[ "$reply" != "$MONGODB_DB" ]]; then
  log "Aborted. Nothing was changed."
  exit 1
fi

case ${MONGODB_URI:-} in
  mongodb://mongo|mongodb://mongo:*|mongodb://mongo/*|mongodb://*@mongo|mongodb://*@mongo:*|mongodb://*@mongo/*) ;;
  *)
    log "warning: MONGODB_URI does not point at the Compose mongo service. Only the local Compose MongoDB files will be removed."
    ;;
esac

log "Removing cron jobs"
"$scripts_dir/cron.sh" remove >/dev/null 2>&1 || true

log "Stopping and removing Compose containers and networks"
compose --profile setup --profile reporting --profile proxy down -v --remove-orphans

if [[ "$remove_images" -eq 1 ]]; then
  # Every tag of both images, including the per-release ones.
  for name in "$control_plane_image" "$execution_plane_image"; do
    while IFS= read -r tag; do
      if [[ -n "$tag" && "$tag" != "<none>" ]]; then
        docker image rm "${name}:${tag}" >/dev/null 2>&1 || true
        log "Removed image ${name}:${tag}"
      fi
    done < <(docker image ls "$name" --format '{{.Tag}}')
  done
fi

for rel in mongo video-storage video-artifacts backups caddy logs releases.log .health-state; do
  target="$VISITSPAN_DATA_DIR/$rel"
  if [[ -e "$target" ]]; then
    rm -rf "$target"
    log "Removed $target"
  fi
done

if [[ "$keep_models" -eq 0 && -e "$VISITSPAN_DATA_DIR/models" ]]; then
  rm -rf "$VISITSPAN_DATA_DIR/models"
  log "Removed $VISITSPAN_DATA_DIR/models"
fi

if [[ -d "$VISITSPAN_DATA_DIR" ]]; then
  rmdir "$VISITSPAN_DATA_DIR" 2>/dev/null || true
fi

rm -f "$env_file"
log "Removed $env_file"
log "Environment reset complete. Run infra/scripts/initial-setup.sh to set up a fresh environment."
