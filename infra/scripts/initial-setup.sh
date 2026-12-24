#!/usr/bin/env bash
# One-time host setup: write the env file, create the folder layout, install
# cron jobs. Development then builds and starts everything. Staging and
# production stop there, for the settings that only you have, and start with
# `visitspan deploy COMMIT`.
#
# Layout (the checkout must be <home>/app, see lib.sh):
#
#   ~/visitspan/.env    secrets and settings, mode 600
#   ~/visitspan/app/    this checkout
#   ~/visitspan/data/   recordings, models, mongo/, backups/, logs/
#   ~/visitspan/bin/    the `visitspan` launcher
#
# The first run generates secrets and bootstraps an empty database. A later run
# keeps the env file and the database.
#
# To discard a local database: infra/scripts/stop.sh --all, then remove
# $VISITSPAN_DATA_DIR/mongo. For a -dev or -test environment use reset-env.sh.
#
# Usage:
#   infra/scripts/initial-setup.sh --env development --admin-email you@example.com
#   BETTER_AUTH_URL=https://visitspan.example.com \
#     infra/scripts/initial-setup.sh --env production --admin-email you@example.com --proxy caddy

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

usage() {
  cat <<EOF
Usage: infra/scripts/initial-setup.sh --env NAME --admin-email EMAIL [options]

Writes $env_file on the first run, creates the folder layout under
$home_dir, and installs cron jobs. Development is then built and started.

  --env NAME            development, staging or production.
  --admin-email EMAIL   First superadmin. Also read from BOOTSTRAP_ADMIN_EMAIL.
  --data-dir PATH       Host directory for recordings, models, MongoDB files,
                        and backups. Also read from VISITSPAN_DATA_DIR.
                        Defaults to $home_dir/data.
  --db NAME             MongoDB database name. Also read from MONGODB_DB.
                        Defaults to visitspan, visitspan-staging or
                        visitspan-dev, to match --env.
  --proxy caddy         Run a Caddy container for HTTPS on ports 80 and 443.
                        Needs BETTER_AUTH_URL=https://your-domain in the
                        environment and DNS pointing at this server. The
                        control plane then stays on 127.0.0.1.
  --cp-port PORT        Control plane port. Default 3000. Also read from CP_PORT.
  --api-port PORT       Execution API port. Default 8000. Also read from EXEC_API_PORT.
  --db-port PORT        MongoDB published port. Default 27017. Also read from MONGO_PORT.
                        The three ports must differ. Change them later with:
                        visitspan ports set cp=3100 api=8100 db=27117
  --no-cron             Do not install the backup, health check, and prune jobs.

Environment, read on the first run only: BETTER_AUTH_URL, CP_BIND,
EXEC_API_BIND, MONGO_BIND, COMPOSE_PROJECT_NAME, IMAGE_REGISTRY. The project name defaults to
the name of $home_dir, so a second environment is another folder with its own
ports.
EOF
  exit 2
}

admin_email=${BOOTSTRAP_ADMIN_EMAIL:-}
data_dir=${VISITSPAN_DATA_DIR:-$home_dir/data}
proxy=${PROXY:-none}
cp_bind=${CP_BIND:-}
cp_port=${CP_PORT:-3000}
api_port=${EXEC_API_PORT:-8000}
db_port=${MONGO_PORT:-27017}
auth_url=${BETTER_AUTH_URL:-}
db_name=${MONGODB_DB:-}
environment=${VISITSPAN_EXPECT_ENV:-${VISITSPAN_ENV:-}}
install_cron=1

while [[ $# -gt 0 ]]; do
  case $1 in
    -h|--help) usage ;;
    --env)
      [[ $# -ge 2 ]] || die "--env needs development, staging or production."
      environment=$2
      shift 2
      ;;
    --admin-email)
      [[ $# -ge 2 ]] || die "--admin-email needs an email address."
      admin_email=$2
      shift 2
      ;;
    --data-dir)
      [[ $# -ge 2 ]] || die "--data-dir needs a path."
      data_dir=$2
      shift 2
      ;;
    --db)
      [[ $# -ge 2 ]] || die "--db needs a database name."
      db_name=$2
      shift 2
      ;;
    --proxy)
      [[ $# -ge 2 ]] || die "--proxy needs a value (caddy or none)."
      proxy=$2
      shift 2
      ;;
    --cp-port)
      [[ $# -ge 2 ]] || die "--cp-port needs a port number."
      cp_port=$2
      shift 2
      ;;
    --api-port)
      [[ $# -ge 2 ]] || die "--api-port needs a port number."
      api_port=$2
      shift 2
      ;;
    --db-port)
      [[ $# -ge 2 ]] || die "--db-port needs a port number."
      db_port=$2
      shift 2
      ;;
    --no-cron) install_cron=0; shift ;;
    *) die "Unknown argument: $1" ;;
  esac
done

append_env() {
  reject_env_value "$1" "$2"
  printf '%s="%s"\n' "$1" "$2" >> "$env_file"
}

default_project_name() {
  local name
  name=$(basename "$home_dir" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9_\n-' '-')
  name=${name#"${name%%[a-z0-9]*}"}
  printf '%s\n' "${name:-visitspan}"
}

create_env() {
  local password auth_secret service_token camera_key root_password app_password email_enabled backup_recordings project p
  email_enabled=true
  backup_recordings=1
  case $environment in
    production) db_name=${db_name:-visitspan} ;;
    staging) db_name=${db_name:-visitspan-staging} ;;
    development)
      db_name=${db_name:-visitspan-dev}
      email_enabled=false
      backup_recordings=0
      ;;
    *) die "Say which environment this is: --env development, staging or production." ;;
  esac
  [[ "$admin_email" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || die "Set a valid --admin-email."
  [[ "$db_name" =~ ^[A-Za-z0-9_-]+$ ]] || die "MONGODB_DB must contain only letters, numbers, underscores, and hyphens."
  [[ "$proxy" == "none" || "$proxy" == "caddy" ]] || die "--proxy must be caddy or none."
  (VISITSPAN_ENV=$environment MONGODB_DB=$db_name VISITSPAN_EXPECT_ENV="" validate_environment)
  (CP_PORT=$cp_port EXEC_API_PORT=$api_port MONGO_PORT=$db_port PROXY=$proxy validate_ports)
  for p in "$cp_port" "$api_port" "$db_port"; do
    if port_in_use "$p"; then
      die "Port $p is already in use on this host. Choose another with --cp-port, --api-port, or --db-port."
    fi
  done
  command -v openssl >/dev/null 2>&1 || die "Install openssl."
  project=${COMPOSE_PROJECT_NAME:-$(default_project_name)}

  case $home_dir in
    *" "*) die "The VisitSpan folder ($home_dir) cannot contain spaces." ;;
  esac
  mkdir -p "$home_dir" "$data_dir"
  chmod 700 "$home_dir"
  data_dir=$(cd "$data_dir" && pwd)
  case $data_dir in
    *" "*) die "The data directory cannot contain spaces." ;;
  esac

  if [[ "$proxy" == "caddy" ]]; then
    [[ "$auth_url" == https://* ]] || die "--proxy caddy needs BETTER_AUTH_URL=https://your-domain in the environment."
    cp_bind=${cp_bind:-127.0.0.1}
  fi
  if [[ -z "$auth_url" ]]; then
    if [[ "$cp_bind" == "0.0.0.0" || "$cp_bind" == "::" ]]; then
      auth_url="http://127.0.0.1:${cp_port}"
      log "warning: BETTER_AUTH_URL is $auth_url. Set the public origin before operators on other machines sign in."
    else
      auth_url="http://${cp_bind:-127.0.0.1}:${cp_port}"
    fi
  fi
  cp_bind=${cp_bind:-127.0.0.1}

  password=$(openssl rand -hex 16)
  auth_secret=$(openssl rand -hex 32)
  service_token=$(openssl rand -hex 32)
  camera_key=$(openssl rand -hex 32)
  root_password=$(openssl rand -hex 24)
  app_password=$(openssl rand -hex 24)
  umask 077
  cat > "$env_file" <<'EOF'
# Generated by infra/scripts/initial-setup.sh. Later runs keep this file.
# It lives outside the git checkout, so re-cloning ../app never loses it.
# After editing, apply the change with: visitspan restart
# Recordings inside the containers are /var/lib/visitspan/video-storage and
# /var/lib/visitspan/video-artifacts. MongoDB stores those paths.
EOF
  append_env VISITSPAN_DATA_DIR "$data_dir"
  append_env VISITSPAN_ENV "$environment"
  append_env COMPOSE_PROJECT_NAME "$project"
  append_env VISITSPAN_RELEASE current
  append_env IMAGE_REGISTRY "${IMAGE_REGISTRY:-}"
  append_env PROXY "$proxy"
  # Every port and interface in one block. Change them with: visitspan ports
  printf '\n# --- Ports and interfaces (change with: visitspan ports set ...) ---\n' >> "$env_file"
  append_env CP_BIND "$cp_bind"
  append_env CP_PORT "$cp_port"
  append_env EXEC_API_BIND "${EXEC_API_BIND:-127.0.0.1}"
  append_env EXEC_API_PORT "$api_port"
  append_env MONGO_BIND "${MONGO_BIND:-127.0.0.1}"
  append_env MONGO_PORT "$db_port"
  printf '# --- end ports ---\n\n' >> "$env_file"
  append_env BETTER_AUTH_URL "$auth_url"
  append_env BETTER_AUTH_SECRET "$auth_secret"
  append_env BOOTSTRAP_ADMIN_EMAIL "$admin_email"
  append_env BOOTSTRAP_ADMIN_PASSWORD "$password"
  append_env CAMERA_CREDENTIAL_KEY "$camera_key"
  append_env PROCESSING_SERVICE_TOKEN "$service_token"
  append_env MONGODB_DB "$db_name"
  append_env MONGODB_URI "mongodb://visitspan:${app_password}@mongo:27017/?authSource=admin"
  append_env MONGODB_APP_PASSWORD "$app_password"
  append_env MONGODB_ROOT_PASSWORD "$root_password"
  append_env MONGODB_POOL_SIZE 10
  if [[ $environment == staging ]]; then append_env VISITSPAN_SIGNUP invite; else append_env VISITSPAN_SIGNUP open; fi
  append_env VIDEO_UPLOAD_MAX_MB 1024
  append_env VISITSPAN_EMAIL_ENABLED "$email_enabled"
  append_env VISITSPAN_EMAIL_API_URL ""
  append_env VISITSPAN_EMAIL_FROM ""
  append_env RESEND_API_KEY ""
  append_env RATE_LIMIT_PER_WINDOW 60
  append_env RATE_LIMIT_ORG_PER_WINDOW 600
  append_env RATE_LIMIT_WINDOW_MS 60000
  append_env VIDEO_DETECTOR ""
  append_env WORKER_POLL_SECONDS 2
  append_env REPORTING_OPENAI_API_KEY ""
  append_env REPORTING_OPENAI_MODEL gpt-4o-mini
  append_env REPORTING_AI_MONTHLY_REQUESTS 1000
  append_env REPORTING_WHATSAPP_PROVIDER meta
  append_env REPORTING_WHATSAPP_API_BASE_URL ""
  append_env REPORTING_WHATSAPP_ORGS ""
  append_env REPORTING_WHATSAPP_PHONE_ID ""
  append_env REPORTING_WHATSAPP_PUBLIC_NUMBER ""
  append_env REPORTING_WHATSAPP_APP_SECRET ""
  append_env REPORTING_WHATSAPP_VERIFY_TOKEN ""
  append_env REPORTING_WHATSAPP_ACCESS_TOKEN ""
  append_env REPORTING_WHATSAPP_GRAPH_VERSION ""
  append_env REPORTING_WHATSAPP_STORAGE_KEY ""
  append_env REPORTING_WHATSAPP_MODEL_ENABLED 0
  append_env BACKUP_KEEP 14
  append_env BACKUP_REMOTE ""
  append_env BACKUP_RECORDINGS "$backup_recordings"
  append_env ALERT_WEBHOOK_URL ""
  append_env DISK_ALERT_PERCENT 90
  append_env IMAGE_KEEP 5
  chmod 600 "$env_file"
  log "Wrote $env_file"
}

created=0
if [[ -f "$env_file" ]]; then
  log "Keeping the existing env file $env_file"
else
  create_env
  created=1
  load_env
  log "Sign in later as $BOOTSTRAP_ADMIN_EMAIL"
  log "Password: $BOOTSTRAP_ADMIN_PASSWORD"
fi

prepare
ensure_dirs

if [[ "$VISITSPAN_ENV" == "development" ]]; then
  "$scripts_dir/deploy.sh" --build
fi

if [[ "$install_cron" -eq 1 ]]; then
  if ! "$scripts_dir/cron.sh" install; then
    log "warning: cron jobs were not installed. Run later: visitspan cron install"
  fi
fi

log ""
log "Control plane: $BETTER_AUTH_URL"
log "Folder:        $home_dir"
log "Data:          $VISITSPAN_DATA_DIR"
log "Command:       $home_dir/bin/visitspan help"
if [[ "$created" -eq 1 ]]; then
  log "Sign in as $BOOTSTRAP_ADMIN_EMAIL"
  log "Password: $BOOTSTRAP_ADMIN_PASSWORD"
  log "The password is stored in $env_file. It is used only while the database has no superadmin."
fi
log ""
if [[ "$VISITSPAN_ENV" != "development" ]]; then
  log "Nothing is running yet. Before the first release:"
  log "  1. Fill in IMAGE_REGISTRY, VISITSPAN_EMAIL_FROM and RESEND_API_KEY in $env_file"
  log "  2. Sign this host in to the registry with docker login"
  log "  3. Release a commit from main: visitspan deploy COMMIT"
  log ""
fi
log "Then set BACKUP_REMOTE and ALERT_WEBHOOK_URL in $env_file, then run: visitspan restart"
