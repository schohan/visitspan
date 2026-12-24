# shellcheck shell=bash
# Shared helpers for the VisitSpan host scripts.
# Source this file. Do not execute it.

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
docker_dir=$(cd "$scripts_dir/../docker" && pwd)
root_dir=$(cd "$scripts_dir/../.." && pwd)

# Everything this environment owns lives in one folder, the "home":
#
#   <home>/.env      configuration and secrets (mode 600)
#   <home>/app/      this git checkout
#   <home>/data/     recordings, models, MongoDB files, backups, logs
#   <home>/bin/      the generated `visitspan` launcher
#
# The home is the parent of a checkout named "app". Any other checkout location
# falls back to $HOME/visitspan. VISITSPAN_HOME overrides both.
if [[ -n "${VISITSPAN_HOME:-}" ]]; then
  home_dir=${VISITSPAN_HOME%/}
elif [[ "$(basename "$root_dir")" == "app" ]]; then
  home_dir=$(dirname "$root_dir")
else
  home_dir=$HOME/visitspan
fi
env_file=${VISITSPAN_ENV_FILE:-$home_dir/.env}

control_plane_image=visitspan-control-plane
execution_plane_image=visitspan-execution-plane
# Extra flags for `compose up` in start_apps. restart.sh and rollback set this.
up_flags=${up_flags:-}

YOLOX_URL="https://huggingface.co/opencv/opencv_zoo/resolve/main/models/object_detection_yolox/object_detection_yolox_2022nov.onnx"
YOLOX_SHA256="c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063"

log() {
  printf '%s\n' "$*"
}

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

require_docker() {
  command -v docker >/dev/null 2>&1 || die "Install Docker."
  docker info >/dev/null 2>&1 || die "Docker is installed, but the daemon is not reachable."
  docker compose version >/dev/null 2>&1 || die "Install the Docker Compose plugin (docker compose)."
}

require_curl() {
  command -v curl >/dev/null 2>&1 || die "Install curl."
}

file_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    command -v shasum >/dev/null 2>&1 || die "Install sha256sum or shasum."
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

reject_env_value() {
  case $2 in
    *\"*|*\$*|*\`*)
      die "$1 contains a quote or shell substitution. Choose a simpler value."
      ;;
  esac
}

load_env() {
  [[ -f "$env_file" ]] || die "Missing $env_file. Run infra/scripts/initial-setup.sh first."
  set -a
  # shellcheck disable=SC1090
  . "$env_file"
  set +a
}

valid_port() {
  [[ "$1" =~ ^[0-9]+$ ]] && [[ "$1" -ge 1 && "$1" -le 65535 ]]
}

# True when something on this host already accepts connections on the port.
port_in_use() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

# Set KEY="value" in the env file, keeping its mode and every other line.
# Appends the key when it is not there yet.
set_env_var() {
  local key=$1 value=$2 tmp
  reject_env_value "$key" "$value"
  [[ -f "$env_file" ]] || die "Missing $env_file."
  tmp=$(mktemp "$env_file.XXXXXX")
  if KEY=$key VALUE=$value awk '
    BEGIN { key = ENVIRON["KEY"]; value = ENVIRON["VALUE"]; found = 0 }
    index($0, key "=") == 1 { print key "=\"" value "\""; found = 1; next }
    { print }
    END { if (!found) print key "=\"" value "\"" }
  ' "$env_file" > "$tmp"; then
    chmod 600 "$tmp"
    mv "$tmp" "$env_file"
  else
    rm -f "$tmp"
    die "Could not update $env_file."
  fi
}

# Check CP_PORT, EXEC_API_PORT, and MONGO_PORT, which must already be set.
validate_ports() {
  valid_port "$CP_PORT" || die "CP_PORT must be a port number from 1 to 65535."
  valid_port "$EXEC_API_PORT" || die "EXEC_API_PORT must be a port number from 1 to 65535."
  valid_port "$MONGO_PORT" || die "MONGO_PORT must be a port number from 1 to 65535."
  if [[ "$CP_PORT" == "$EXEC_API_PORT" || "$CP_PORT" == "$MONGO_PORT" || "$EXEC_API_PORT" == "$MONGO_PORT" ]]; then
    die "CP_PORT ($CP_PORT), EXEC_API_PORT ($EXEC_API_PORT), and MONGO_PORT ($MONGO_PORT) must all differ. Fix them in $env_file or run: visitspan ports set ..."
  fi
  if [[ "${PROXY:-none}" == "caddy" ]]; then
    local p
    for p in "$CP_PORT" "$EXEC_API_PORT" "$MONGO_PORT"; do
      if [[ "$p" == "80" || "$p" == "443" ]]; then
        die "Ports 80 and 443 belong to the Caddy proxy. Pick other ports for the services."
      fi
    done
  fi
}

# The environment and its database name must agree, so a command cannot reach
# the wrong data. `visitspan --env NAME ...` also checks the operator's intent.
validate_environment() {
  case ${VISITSPAN_ENV:-} in
    production)
      [[ ! "$MONGODB_DB" =~ -(dev|test|staging)$ ]] || die "This is production, but MONGODB_DB is $MONGODB_DB. Fix $env_file."
      ;;
    staging)
      [[ "$MONGODB_DB" == *-staging ]] || die "This is staging, so MONGODB_DB must end in -staging. It is $MONGODB_DB."
      ;;
    development)
      [[ "$MONGODB_DB" =~ -(dev|test)$ ]] || die "This is development, so MONGODB_DB must end in -dev or -test. It is $MONGODB_DB."
      ;;
    *) die "Set VISITSPAN_ENV to development, staging or production in $env_file." ;;
  esac
  if [[ -n "${VISITSPAN_EXPECT_ENV:-}" && "$VISITSPAN_EXPECT_ENV" != "$VISITSPAN_ENV" ]]; then
    die "You asked for $VISITSPAN_EXPECT_ENV, but this is $VISITSPAN_ENV ($env_file)."
  fi
}

announce_environment() {
  [[ -n "${VISITSPAN_QUIET:-}" ]] || printf 'Environment: %s (database %s)\n' "$VISITSPAN_ENV" "$MONGODB_DB" >&2
}

apply_defaults() {
  CP_BIND=${CP_BIND:-127.0.0.1}
  CP_PORT=${CP_PORT:-3000}
  EXEC_API_BIND=${EXEC_API_BIND:-127.0.0.1}
  EXEC_API_PORT=${EXEC_API_PORT:-8000}
  MONGO_BIND=${MONGO_BIND:-127.0.0.1}
  MONGO_PORT=${MONGO_PORT:-27017}
  MONGODB_DB=${MONGODB_DB:-visitspan}
  BACKUP_KEEP=${BACKUP_KEEP:-14}
  VISITSPAN_RELEASE=${VISITSPAN_RELEASE:-current}
  IMAGE_REGISTRY=${IMAGE_REGISTRY:-}
  IMAGE_REGISTRY=${IMAGE_REGISTRY%/}
  COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME:-visitspan}
  PROXY=${PROXY:-none}
  IMAGE_KEEP=${IMAGE_KEEP:-5}
  DISK_ALERT_PERCENT=${DISK_ALERT_PERCENT:-90}
  [[ "$COMPOSE_PROJECT_NAME" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "COMPOSE_PROJECT_NAME must be lowercase letters, numbers, hyphens, and underscores."
  [[ "$PROXY" == "none" || "$PROXY" == "caddy" ]] || die "PROXY must be none or caddy."
  [[ "$IMAGE_KEEP" =~ ^[0-9]+$ ]] || die "IMAGE_KEEP must be a number."
  [[ "$DISK_ALERT_PERCENT" =~ ^[0-9]+$ ]] || die "DISK_ALERT_PERCENT must be a number."
  control_plane_image=${COMPOSE_PROJECT_NAME}-control-plane
  execution_plane_image=${COMPOSE_PROJECT_NAME}-execution-plane
  if [[ -z "${PUBLIC_HOST:-}" && -n "${BETTER_AUTH_URL:-}" ]]; then
    # https://host:port/path -> host
    PUBLIC_HOST=${BETTER_AUTH_URL#*://}
    PUBLIC_HOST=${PUBLIC_HOST%%/*}
    PUBLIC_HOST=${PUBLIC_HOST%%:*}
  fi
  export PUBLIC_HOST=${PUBLIC_HOST:-localhost}
  validate_ports
  [[ "$BACKUP_KEEP" =~ ^[0-9]+$ ]] || die "BACKUP_KEEP must be a number, or 0 to keep every archive."
  [[ "$MONGODB_DB" =~ ^[A-Za-z0-9_-]+$ ]] || die "MONGODB_DB must contain only letters, numbers, underscores, and hyphens."
  validate_environment
  [[ -n "${VISITSPAN_DATA_DIR:-}" ]] || die "VISITSPAN_DATA_DIR is not set in $env_file."
  [[ "$VISITSPAN_DATA_DIR" == /* ]] || die "VISITSPAN_DATA_DIR must be an absolute path."
  case $VISITSPAN_DATA_DIR in
    *" "*) die "VISITSPAN_DATA_DIR cannot contain spaces." ;;
  esac
}

require_secrets() {
  local name
  [[ -n "${MONGODB_URI:-}" ]] || die "MONGODB_URI is empty in $env_file."
  [[ -n "${BETTER_AUTH_URL:-}" ]] || die "BETTER_AUTH_URL is empty in $env_file."
  [[ -n "${BOOTSTRAP_ADMIN_EMAIL:-}" ]] || die "BOOTSTRAP_ADMIN_EMAIL is empty in $env_file."
  [[ "${#BETTER_AUTH_SECRET}" -ge 32 ]] || die "BETTER_AUTH_SECRET must be at least 32 characters."
  [[ "${#BOOTSTRAP_ADMIN_PASSWORD}" -ge 8 ]] || die "BOOTSTRAP_ADMIN_PASSWORD must be at least 8 characters."
  [[ "${#PROCESSING_SERVICE_TOKEN}" -ge 32 ]] || die "PROCESSING_SERVICE_TOKEN must be at least 32 characters."
  for name in MONGODB_ROOT_PASSWORD MONGODB_APP_PASSWORD; do
    [[ "${!name:-}" =~ ^[A-Za-z0-9]{24,}$ ]] || die "$name must be at least 24 letters and numbers. Create one with: openssl rand -hex 24"
  done
  [[ "$MONGODB_URI" == *":${MONGODB_APP_PASSWORD}@"* ]] || die "MONGODB_URI must sign in with MONGODB_APP_PASSWORD."
  case $PROCESSING_SERVICE_TOKEN in
    *\"*|*\$*|*\`*|*" "*)
      die "PROCESSING_SERVICE_TOKEN cannot contain quotes, spaces, or shell substitutions."
      ;;
  esac
  [[ "${VISITSPAN_RELEASE}" == "current" ]] || die "Set VISITSPAN_RELEASE=current. deploy.sh records the commit as an extra image tag."
}

prepare() {
  require_docker
  load_env
  apply_defaults
  announce_environment
}

ensure_dirs() {
  mkdir -p \
    "$VISITSPAN_DATA_DIR/video-storage" \
    "$VISITSPAN_DATA_DIR/video-artifacts" \
    "$VISITSPAN_DATA_DIR/models" \
    "$VISITSPAN_DATA_DIR/site-config" \
    "$VISITSPAN_DATA_DIR/backups" \
    "$VISITSPAN_DATA_DIR/mongo" \
    "$VISITSPAN_DATA_DIR/logs/app"
  # MongoDB files and archives are private to the operator.
  chmod 700 "$VISITSPAN_DATA_DIR/backups" "$VISITSPAN_DATA_DIR/mongo" || true
  if [[ "$PROXY" == "caddy" ]]; then
    mkdir -p "$VISITSPAN_DATA_DIR/caddy/data" "$VISITSPAN_DATA_DIR/caddy/config"
  fi
  ensure_launcher
}

# Write <home>/bin/visitspan, a stub that runs this checkout's launcher. The
# stub has one stable path, so ssh, cron, and shell aliases never need to know
# where the checkout is. It is rewritten on every deploy.
ensure_launcher() {
  local bin_dir=$home_dir/bin tmp
  mkdir -p "$bin_dir" || return 0
  tmp=$(mktemp "$bin_dir/.visitspan.XXXXXX") || return 0
  {
    printf '#!/usr/bin/env bash\n'
    printf '# Generated by infra/scripts. Do not edit.\n'
    printf 'export VISITSPAN_HOME=%q\n' "$home_dir"
    printf 'exec %q "$@"\n' "$scripts_dir/visitspan"
  } > "$tmp"
  chmod 755 "$tmp"
  mv "$tmp" "$bin_dir/visitspan"
}

compose() {
  local caddyfile_sha
  caddyfile_sha=$(file_sha256 "$docker_dir/Caddyfile")
  HOST_UID=$(id -u) \
  HOST_GID=$(id -g) \
  VISITSPAN_REPO_ROOT="$root_dir" \
  VISITSPAN_ENV_FILE="$env_file" \
  CADDYFILE_SHA="$caddyfile_sha" \
  docker compose \
    --project-directory "$docker_dir" \
    --env-file "$env_file" \
    -f "$docker_dir/compose.yaml" \
    "$@"
}

# compose with every optional profile enabled, for commands that must see all services.
compose_all() {
  compose --profile reporting --profile proxy "$@"
}

warn_mongo_exposure() {
  case ${MONGO_BIND:-127.0.0.1} in
    127.0.0.1|localhost) ;;
    *)
      log "warning: MongoDB is published on ${MONGO_BIND}. Leave MONGO_BIND on 127.0.0.1 unless that interface is firewalled."
      ;;
  esac
  if [[ "$PROXY" == "caddy" ]]; then
    [[ "${BETTER_AUTH_URL:-}" == https://* ]] || log "warning: PROXY=caddy but BETTER_AUTH_URL (${BETTER_AUTH_URL:-unset}) is not https://."
    case $CP_BIND in
      127.0.0.1|localhost) ;;
      *) log "warning: PROXY=caddy, yet CP_BIND=$CP_BIND publishes port $CP_PORT directly. Use 127.0.0.1 so the proxy is the only way in." ;;
    esac
  fi
}

whatsapp_configured() {
  local provider phone secret key orgs version public verify access
  provider=${REPORTING_WHATSAPP_PROVIDER:-meta}
  phone=${REPORTING_WHATSAPP_PHONE_ID:-}
  secret=${REPORTING_WHATSAPP_APP_SECRET:-}
  key=${REPORTING_WHATSAPP_STORAGE_KEY:-}
  orgs=${REPORTING_WHATSAPP_ORGS:-}
  [[ "$provider" == "meta" || "$provider" == "whap" ]] || return 1
  [[ "$phone" =~ ^[0-9]{4,25}$ ]] || return 1
  [[ -n "$secret" && "$key" =~ ^[a-fA-F0-9]{64}$ && "$orgs" =~ [A-Za-z0-9] ]] || return 1
  if [[ "$provider" == "whap" ]]; then
    [[ "$phone" =~ ^[0-9]{7,15}$ ]] || return 1
    return 0
  fi
  public=${REPORTING_WHATSAPP_PUBLIC_NUMBER:-}
  public=${public#+}
  verify=${REPORTING_WHATSAPP_VERIFY_TOKEN:-}
  access=${REPORTING_WHATSAPP_ACCESS_TOKEN:-}
  version=${REPORTING_WHATSAPP_GRAPH_VERSION:-}
  [[ "$public" =~ ^[0-9]{7,15}$ && -n "$verify" && -n "$access" && "$version" =~ ^v[0-9]+\.[0-9]+$ ]]
}

control_plane_url() {
  local host
  host=$CP_BIND
  case $host in
    0.0.0.0|::|"") host=127.0.0.1 ;;
  esac
  printf 'http://%s:%s/api/ready\n' "$host" "$CP_PORT"
}

wait_for_url() {
  local url=$1 i=0
  while [[ "$i" -lt 30 ]]; do
    if curl --fail --silent --max-time 5 "$url" >/dev/null; then
      log "Ready at $url"
      return 0
    fi
    i=$((i + 1))
    sleep 2
  done
  printf 'error: no ready answer from %s\n' "$url" >&2
  return 1
}

# Check the app directly, then the address people use: DNS, certificate, proxy.
wait_for_control_plane() {
  require_curl
  wait_for_url "$(control_plane_url)" || return 1
  if [[ "${BETTER_AUTH_URL:-}" == https://* ]]; then
    wait_for_url "${BETTER_AUTH_URL%/}/api/ready"
  fi
}

ensure_mongo() {
  log "Starting MongoDB"
  compose up -d --wait --wait-timeout 120 mongo || return 1
  ensure_database_users
}

# Run a command in the mongo container with the passwords in its environment.
# The values never appear in a command line or a log.
mongo_exec() {
  compose exec -T -e MONGODB_ROOT_PASSWORD -e MONGODB_APP_PASSWORD -e MONGODB_DB mongo "$@"
}

# mongodump and mongorestore, signed in as the administrator.
mongo_tool() {
  # shellcheck disable=SC2016
  mongo_exec sh -c '
    umask 077
    config=$(mktemp) || exit 1
    trap "rm -f $config" EXIT
    printf "password: %s\n" "$MONGODB_ROOT_PASSWORD" > "$config"
    "$@" --username root --authenticationDatabase admin --config "$config"
  ' sh "$@"
}

# Create the administrator and the apps' user, or bring the apps' user up to
# date. MongoDB allows the very first user to be made from inside its container.
ensure_database_users() {
  # shellcheck disable=SC2016
  mongo_exec mongosh --quiet --norc --eval '
    const admin = db.getSiblingDB("admin");
    const root = process.env.MONGODB_ROOT_PASSWORD;
    try {
      admin.auth("root", root);
    } catch {
      try {
        admin.createUser({ user: "root", pwd: root, roles: ["root"] });
      } catch {
        quit(1);
      }
      admin.auth("root", root);
    }
    const app = { pwd: process.env.MONGODB_APP_PASSWORD, roles: [{ role: "readWrite", db: process.env.MONGODB_DB }] };
    if (admin.getUser("visitspan")) admin.updateUser("visitspan", app);
    else admin.createUser({ user: "visitspan", ...app });
  ' >/dev/null && return 0
  printf 'error: could not sign in to MongoDB. Check MONGODB_ROOT_PASSWORD in %s\n' "$env_file" >&2
  return 1
}

seed_database() {
  log "Applying migrations and the bootstrap admin on ${MONGODB_DB}"
  compose --profile setup run --rm seed
}

start_reporting() {
  if whatsapp_configured; then
    log "Starting the reporting worker"
    # shellcheck disable=SC2086
    compose --profile reporting up -d $up_flags --wait --wait-timeout 180 reporting-worker || return 1
  else
    compose --profile reporting stop reporting-worker >/dev/null 2>&1 || true
    log "Reporting worker is stopped. Fill REPORTING_WHATSAPP_* in $env_file and run: visitspan restart"
  fi
}

# Start the HTTPS proxy when PROXY=caddy. Stop a leftover one when PROXY=none.
start_proxy() {
  if [[ "$PROXY" == "caddy" ]]; then
    log "Starting the Caddy proxy for $PUBLIC_HOST"
    # shellcheck disable=SC2086
    compose --profile proxy up -d $up_flags --wait --wait-timeout 120 caddy || return 1
  else
    compose --profile proxy stop caddy >/dev/null 2>&1 || true
  fi
}

start_apps() {
  ensure_mongo || return 1
  # shellcheck disable=SC2086
  compose up -d $up_flags --wait --wait-timeout 180 control-plane execution-api execution-worker || return 1
  start_reporting || return 1
  start_proxy
}

stop_apps() {
  compose --profile proxy stop caddy >/dev/null 2>&1 || true
  compose stop control-plane execution-api execution-worker
  compose --profile reporting stop reporting-worker >/dev/null 2>&1 || true
}

ensure_model() {
  local dest dir tmp actual
  require_curl
  dir="$VISITSPAN_DATA_DIR/models"
  dest="$dir/yolox.onnx"
  mkdir -p "$dir"
  if [[ -f "$dest" ]]; then
    actual=$(file_sha256 "$dest")
    if [[ "$actual" == "$YOLOX_SHA256" ]]; then
      log "Detector model already matches the expected checksum."
      return 0
    fi
    log "Replacing the detector model because the checksum did not match."
  else
    log "Downloading the YOLOX detector model."
  fi
  tmp=$(mktemp "$dir/yolox.onnx.partial.XXXXXX")
  if ! curl --fail --location --retry 5 --retry-delay 2 --output "$tmp" "$YOLOX_URL"; then
    rm -f "$tmp"
    die "Could not download the YOLOX model."
  fi
  actual=$(file_sha256 "$tmp")
  if [[ "$actual" != "$YOLOX_SHA256" ]]; then
    rm -f "$tmp"
    die "Detector model checksum was $actual, expected $YOLOX_SHA256."
  fi
  mv "$tmp" "$dest"
  log "Installed the detector model at $dest"
}

tag_previous_images() {
  local name
  for name in "$control_plane_image" "$execution_plane_image"; do
    if docker image inspect "${name}:current" >/dev/null 2>&1; then
      docker tag "${name}:current" "${name}:previous"
    fi
  done
}

restore_previous_images() {
  local name restored=0
  for name in "$control_plane_image" "$execution_plane_image"; do
    if docker image inspect "${name}:previous" >/dev/null 2>&1; then
      docker tag "${name}:previous" "${name}:current"
      restored=1
    fi
  done
  [[ "$restored" -eq 1 ]]
}

# Put the checkout on a commit, so the scripts and compose.yaml match the images.
use_checkout() {
  git -C "$root_dir" checkout --quiet --detach "$1"
}

checkout_is_clean() {
  [[ -z "$(git -C "$root_dir" status --porcelain 2>/dev/null)" ]]
}

pull_release_images() {
  local commit=$1 name
  for name in control-plane execution-plane; do
    docker pull --quiet "${IMAGE_REGISTRY}/visitspan-${name}:${commit}" >/dev/null || return 1
  done
  docker tag "${IMAGE_REGISTRY}/visitspan-control-plane:${commit}" "${control_plane_image}:current"
  docker tag "${IMAGE_REGISTRY}/visitspan-execution-plane:${commit}" "${execution_plane_image}:current"
}

release_id() {
  local sha
  if sha=$(git -C "$root_dir" rev-parse --short=12 HEAD 2>/dev/null); then
    if [[ -n "$(git -C "$root_dir" status --porcelain 2>/dev/null)" ]]; then
      printf '%s-dirty\n' "$sha"
    else
      printf '%s\n' "$sha"
    fi
  else
    date -u +%Y%m%dT%H%M%SZ
  fi
}

show_failure_logs() {
  # MongoDB logs every connection, so its lines would bury the app's error.
  compose logs --tail 15 mongo || true
  compose logs --tail 80 execution-api execution-worker control-plane || true
}

# Print the release tag (git short SHA or timestamp) that an image tag such as
# :current or :previous points at. Prints nothing when there is no such tag.
image_release_tag() {
  local name=$1 ref=$2 id
  id=$(docker image inspect -f '{{.Id}}' "${name}:${ref}" 2>/dev/null) || return 0
  docker image ls "$name" --no-trunc --format '{{.ID}} {{.Tag}}' |
    awk -v id="$id" '$1 == id && $2 != "current" && $2 != "previous" && $2 != "<none>" { print $2; exit }'
}

record_release() {
  printf '%s %s%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "${2:+ $2}" >> "$VISITSPAN_DATA_DIR/releases.log"
}

# Remove release image tags older than the newest IMAGE_KEEP entries in
# releases.log, plus dangling layers and build cache older than a week. The
# :current and :previous tags are never removed.
prune_images() {
  local log_file=$VISITSPAN_DATA_DIR/releases.log name tag keep_tags=" current previous " id
  if [[ -f "$log_file" ]]; then
    while IFS= read -r id; do
      if [[ -n "$id" ]]; then
        keep_tags+="$id "
      fi
    done < <(awk '{ a[NR] = $2 } END { for (i = NR; i >= 1; i--) if (!seen[a[i]]++) print a[i] }' "$log_file" | head -n "$IMAGE_KEEP")
  else
    log "No releases.log yet, so release tags are kept."
    return 0
  fi
  for name in "$control_plane_image" "$execution_plane_image"; do
    while IFS= read -r tag; do
      [[ -n "$tag" && "$tag" != "<none>" ]] || continue
      case $keep_tags in
        *" $tag "*) ;;
        *)
          if docker rmi "${name}:${tag}" >/dev/null 2>&1; then
            log "Removed image ${name}:${tag}"
          fi
          ;;
      esac
    done < <(docker image ls "$name" --format '{{.Tag}}')
  done
  docker image prune -f >/dev/null 2>&1 || true
  docker builder prune -f --filter until=168h >/dev/null 2>&1 || true
}

# Post a one-line message to ALERT_WEBHOOK_URL when it is set. Plain text works
# for ntfy.sh and similar. Slack and Discord webhooks get their JSON shape.
# Never stops the caller by itself: use `|| true` where a lost alert must not matter.
send_alert() {
  local msg=$1 url=${ALERT_WEBHOOK_URL:-} body
  [[ -n "$url" ]] || return 0
  command -v curl >/dev/null 2>&1 || return 0
  msg="[${COMPOSE_PROJECT_NAME}] $msg"
  msg=${msg//\"/\'}
  case $url in
    *hooks.slack.com*) body="{\"text\":\"$msg\"}" ;;
    *discord.com/api/webhooks*|*discordapp.com/api/webhooks*) body="{\"content\":\"$msg\"}" ;;
    *) body=$msg ;;
  esac
  case $url in
    *hooks.slack.com*|*discord*)
      curl --fail --silent --show-error --max-time 10 -H 'Content-Type: application/json' -d "$body" "$url" >/dev/null
      ;;
    *)
      curl --fail --silent --show-error --max-time 10 -d "$body" "$url" >/dev/null
      ;;
  esac
}

# Run one of the app's own command-line scripts. On a deployed host it runs in
# the running control-plane container, so the host needs no Node. With no env
# file or no running container it runs from the checkout.
run_app_script() {
  local cid tty=(-T)
  if [[ -f "$env_file" ]] && docker info >/dev/null 2>&1; then
    load_env
    apply_defaults
    announce_environment
    cid=$(compose ps -q control-plane 2>/dev/null | head -n 1 || true)
    if [[ -n "$cid" ]]; then
      [[ -t 0 ]] && tty=()
      exec "$scripts_dir/compose.sh" exec ${tty[@]+"${tty[@]}"} control-plane node --import tsx "$@"
    fi
  fi
  cd "$root_dir/apps/control-plane" || exit 1
  exec node --import tsx "$@"
}
