#!/usr/bin/env bash
# Build the current checkout and replace the running release. This is the one
# path for installing and updating: the first run on a host starts everything,
# later runs replace it.
#
# Steps: back up the database, tag the running images as :previous, build
# :current, run bootstrap (migrations), recreate the containers, wait for
# /api/health, record the release, and prune old images.
#
# If the build fails, nothing running is touched. If bootstrap or the health
# check fails, :current is pointed back at :previous and the previous containers
# are started again. A bootstrap that already wrote migrations is not reversed;
# restore the pre-deploy backup if the older release cannot read the data.
#
# A job left in status running when the worker stops stays there until it is
# retried from the product.
#
# Usage:
#   infra/scripts/deploy.sh
#   infra/scripts/deploy.sh --pull
#   infra/scripts/deploy.sh --skip-backup
#   infra/scripts/deploy.sh --rollback [RELEASE]

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

usage() {
  cat <<EOF
Usage: infra/scripts/deploy.sh [--pull] [--skip-backup]
       infra/scripts/deploy.sh --rollback [RELEASE]

Builds and starts the checkout at $root_dir.

  --pull            git pull --ff-only first. Refuses a dirty worktree.
  --skip-backup     Do not take the pre-deploy database backup.
  --rollback [REL]  Run images that are already on this host instead of
                    building. Without REL, swap back to :previous. REL is a
                    release id from releases.log, for example 3f9c2a1b7d04.
                    The database is not rolled back.
EOF
  exit 2
}

# Everything lives in main so bash has parsed the whole script before
# git pull can rewrite this file.
main() {
  local pull=0 skip_backup=0 rollback=0 rollback_target=previous release

  while [[ $# -gt 0 ]]; do
    case $1 in
      -h|--help) usage ;;
      --pull) pull=1; shift ;;
      --skip-backup) skip_backup=1; shift ;;
      --rollback)
        rollback=1
        shift
        if [[ $# -gt 0 && "$1" != -* ]]; then
          rollback_target=$1
          shift
        fi
        ;;
      *) die "Unknown argument: $1" ;;
    esac
  done

  if [[ "$rollback" -eq 1 && "$pull" -eq 1 ]]; then
    die "--rollback and --pull cannot be combined."
  fi

  if [[ "$pull" -eq 1 ]]; then
    git -C "$root_dir" rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "This checkout is not a git repository."
    [[ -z "$(git -C "$root_dir" status --porcelain)" ]] || die "Commit or stash changes before deploy.sh --pull."
    git -C "$root_dir" pull --ff-only
  fi

  prepare
  require_secrets
  ensure_dirs
  warn_mongo_exposure

  if [[ "$rollback" -eq 1 ]]; then
    rollback_release "$rollback_target"
    return 0
  fi

  ensure_model

  release=$(release_id)
  log "Deploying $release"

  # Back up before anything changes. Migrations are not reversible, so this
  # archive is the way back.
  ensure_mongo
  if [[ "$skip_backup" -eq 1 ]]; then
    log "Skipping the pre-deploy backup."
  else
    log "Backing up the database before deploying"
    "$scripts_dir/backup-db.sh" || die "Pre-deploy backup failed. Nothing was changed. Fix the cause or re-run with --skip-backup."
  fi

  tag_previous_images
  if ! compose build control-plane execution-api; then
    restore_previous_images || true
    die "Image build failed. Running containers were left in place."
  fi

  docker tag "${control_plane_image}:current" "${control_plane_image}:${release}"
  docker tag "${execution_plane_image}:current" "${execution_plane_image}:${release}"

  if ! seed_database; then
    restore_previous_images || true
    die "Bootstrap failed. Running containers were left on the previous release. Migrations that already committed are still in the database."
  fi

  if ! start_apps || ! wait_for_control_plane; then
    log "The new release did not become healthy."
    show_failure_logs
    if restore_previous_images; then
      log "Restoring the previous images."
      up_flags=--force-recreate
      start_apps || show_failure_logs
    else
      log "No previous images were tagged, so the new containers were left as they are."
    fi
    die "Deploy of $release failed. Database migrations that already ran were not reversed."
  fi

  record_release "$release"
  log "Deployed $release. The previous images remain tagged :previous."
  prune_images
}

rollback_release() {
  local target=$1 name cp_old ep_old release
  for name in "$control_plane_image" "$execution_plane_image"; do
    docker image inspect "${name}:${target}" >/dev/null 2>&1 ||
      die "No image ${name}:${target} on this host. Run: visitspan status  to see recent releases."
  done

  cp_old=$(docker image inspect -f '{{.Id}}' "${control_plane_image}:current" 2>/dev/null || true)
  ep_old=$(docker image inspect -f '{{.Id}}' "${execution_plane_image}:current" 2>/dev/null || true)

  docker tag "${control_plane_image}:${target}" "${control_plane_image}:current"
  docker tag "${execution_plane_image}:${target}" "${execution_plane_image}:current"
  # Keep the release being left behind so a second --rollback swaps back.
  [[ -z "$cp_old" ]] || docker tag "$cp_old" "${control_plane_image}:previous"
  [[ -z "$ep_old" ]] || docker tag "$ep_old" "${execution_plane_image}:previous"

  release=$(image_release_tag "$control_plane_image" current)
  log "Rolling back to ${release:-$target}"
  up_flags=--force-recreate
  if ! start_apps || ! wait_for_control_plane; then
    log "The rolled back release did not become healthy. Restoring the release that was running."
    show_failure_logs
    [[ -z "$cp_old" ]] || docker tag "$cp_old" "${control_plane_image}:current"
    [[ -z "$ep_old" ]] || docker tag "$ep_old" "${execution_plane_image}:current"
    start_apps || show_failure_logs
    die "Rollback to ${release:-$target} failed."
  fi
  record_release "${release:-$target}" "rollback"
  log "Rolled back to ${release:-$target}."
  log "The database was not rolled back. If this release cannot read the data, run: visitspan restore --yes <archive>"
}

main "$@"; exit $?
