#!/usr/bin/env bash
# Release one commit: pull its images and replace the running release. The first
# run on a host starts everything, later runs replace it.
#
# Steps: check out the commit, back up the database, pull the two images that CI
# built from it, run migrations, recreate the containers, wait until the app is
# ready on this host and at its public address, record the release, and prune
# old images.
#
# If the pull fails, nothing running is touched. If migrations or the readiness
# check fail, the previous images and checkout come back and start again.
# Migrations are not reversed; restore the pre-deploy backup if the older
# release cannot read the data.
#
# Usage:
#   infra/scripts/deploy.sh COMMIT
#   infra/scripts/deploy.sh --build              development only
#   infra/scripts/deploy.sh --rollback [RELEASE]

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

usage() {
  cat <<EOF
Usage: infra/scripts/deploy.sh COMMIT [--skip-backup]
       infra/scripts/deploy.sh --build [--skip-backup]
       infra/scripts/deploy.sh --rollback [RELEASE]

  COMMIT            Release this commit from main. CI must have pushed its images
                    to IMAGE_REGISTRY.
  --build           Build the checkout at $root_dir instead. Development only.
  --skip-backup     Do not take the pre-deploy database backup.
  --rollback [REL]  Run images that are already on this host. Without REL, swap
                    back to :previous. REL is a release id from releases.log,
                    for example 3f9c2a1b7d04. The database is not rolled back.
EOF
  exit 2
}

# Everything lives in main so bash has parsed the whole script before
# git checkout can rewrite this file.
main() {
  local build=0 skip_backup=0 rollback=0 rollback_target=previous commit='' release

  while [[ $# -gt 0 ]]; do
    case $1 in
      -h|--help) usage ;;
      --build) build=1; shift ;;
      --skip-backup) skip_backup=1; shift ;;
      --rollback)
        rollback=1
        shift
        if [[ $# -gt 0 && "$1" != -* ]]; then
          rollback_target=$1
          shift
        fi
        ;;
      --)
        # Whatever follows is a commit, never an option. The CI key relies on this.
        [[ $# -eq 2 && -z "$commit" ]] || die "Give one commit after --."
        commit=${2:--}
        shift 2
        ;;
      -*) die "Unknown argument: $1" ;;
      *)
        [[ -z "$commit" ]] || die "Only one commit can be given."
        commit=$1
        shift
        ;;
    esac
  done

  prepare
  require_secrets
  ensure_dirs
  warn_mongo_exposure

  if [[ "$rollback" -eq 1 ]]; then
    [[ -z "$commit" && "$build" -eq 0 ]] || die "--rollback cannot be combined with a commit or --build."
    rollback_release "$rollback_target"
    return 0
  fi

  if [[ "$build" -eq 1 ]]; then
    [[ "$VISITSPAN_ENV" == "development" ]] || die "--build is for development. Give the commit to release."
    [[ -z "$commit" ]] || die "Give a commit or --build, not both."
    release=$(release_id)
  else
    [[ -n "$commit" ]] || die "Give the commit to release, for example: visitspan deploy 3f9c2a1b7d04"
    [[ "$commit" =~ ^[0-9a-f]{7,40}$ ]] || die "Not a commit id: $commit"
    [[ -n "$IMAGE_REGISTRY" ]] || die "Set IMAGE_REGISTRY in $env_file, for example ghcr.io/OWNER."
    switch_to_commit "$commit" "$skip_backup"
    commit=$(git -C "$root_dir" rev-parse HEAD)
    release=${commit:0:12}
  fi

  ensure_model
  log "Deploying $release to $VISITSPAN_ENV"

  # Back up before anything changes. Migrations are not reversible, so this
  # archive is the way back.
  ensure_mongo || stop_deploy "MongoDB did not start."
  if [[ "$skip_backup" -eq 1 ]]; then
    log "Skipping the pre-deploy backup."
  else
    log "Backing up the database before deploying"
    "$scripts_dir/backup-db.sh" || stop_deploy "Pre-deploy backup failed. The running release was not changed. Fix the cause or re-run with --skip-backup."
  fi

  tag_previous_images
  if [[ "$build" -eq 1 ]]; then
    compose build control-plane execution-api || undo_deploy "Image build failed. Running containers were left in place."
  else
    pull_release_images "$commit" ||
      undo_deploy "Could not pull $commit from $IMAGE_REGISTRY. Check that CI finished on main and that docker login works here. Running containers were left in place."
  fi

  docker tag "${control_plane_image}:current" "${control_plane_image}:${release}"
  docker tag "${execution_plane_image}:current" "${execution_plane_image}:${release}"

  seed_database || undo_deploy "Migrations failed. Running containers were left on the previous release. Migrations that already committed are still in the database."

  if ! start_apps || ! wait_for_control_plane; then
    log "The new release did not become ready."
    show_failure_logs
    if restore_previous_images; then
      log "Returning to the previous release."
      restore_previous_checkout
      up_flags=--force-recreate
      if start_apps && wait_for_control_plane; then
        log "The previous release is running."
      else
        show_failure_logs
      fi
    else
      log "No previous images were tagged, so the new containers were left as they are."
    fi
    die "Deploy of $release failed. Database migrations that already ran were not reversed."
  fi

  record_release "$release"
  log "Deployed $release to $VISITSPAN_ENV. The previous images remain tagged :previous."
  prune_images
}

# Move the checkout to the commit, then continue in that commit's own script.
switch_to_commit() {
  local wanted=$1 skip_backup=$2 target head args
  git -C "$root_dir" rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "This checkout is not a git repository."
  checkout_is_clean || die "The checkout at $root_dir has local changes. A release needs an exact commit."
  git -C "$root_dir" fetch --quiet origin +refs/heads/main:refs/remotes/origin/main || die "Could not fetch main."
  target=$(git -C "$root_dir" rev-parse --verify --quiet "${wanted}^{commit}") || die "Unknown commit: $wanted"
  git -C "$root_dir" merge-base --is-ancestor "$target" origin/main || die "$wanted is not on main."
  head=$(git -C "$root_dir" rev-parse HEAD)
  [[ "$head" != "$target" ]] || return 0
  args=("$target")
  [[ "$skip_backup" -eq 0 ]] || args+=(--skip-backup)
  use_checkout "$target"
  export VISITSPAN_PREVIOUS_COMMIT=$head
  exec "$scripts_dir/deploy.sh" "${args[@]}"
}

restore_previous_checkout() {
  [[ -n "${VISITSPAN_PREVIOUS_COMMIT:-}" ]] || return 0
  use_checkout "$VISITSPAN_PREVIOUS_COMMIT" || log "warning: could not return the checkout to $VISITSPAN_PREVIOUS_COMMIT."
}

# Stop before any image tag moved.
stop_deploy() {
  restore_previous_checkout
  die "$1"
}

# Stop before the running containers were touched.
undo_deploy() {
  restore_previous_images || true
  stop_deploy "$1"
}

rollback_release() {
  local target=$1 name cp_old ep_old release
  for name in "$control_plane_image" "$execution_plane_image"; do
    docker image inspect "${name}:${target}" >/dev/null 2>&1 ||
      die "No image ${name}:${target} on this host. Run: visitspan status  to see recent releases."
  done

  cp_old=$(docker image inspect -f '{{.Id}}' "${control_plane_image}:current" 2>/dev/null || true)
  ep_old=$(docker image inspect -f '{{.Id}}' "${execution_plane_image}:current" 2>/dev/null || true)

  # After a failed deploy, :previous is the release that is running.
  if [[ "$target" == previous && "$(docker image inspect -f '{{.Id}}' "${control_plane_image}:previous")" == "$cp_old" &&
        "$(docker image inspect -f '{{.Id}}' "${execution_plane_image}:previous")" == "$ep_old" ]]; then
    die "The previous release is already running. Name the one to go back to, from $VISITSPAN_DATA_DIR/releases.log: visitspan rollback RELEASE"
  fi

  docker tag "${control_plane_image}:${target}" "${control_plane_image}:current"
  docker tag "${execution_plane_image}:${target}" "${execution_plane_image}:current"
  # Keep the release being left behind so a second --rollback swaps back.
  [[ -z "$cp_old" ]] || docker tag "$cp_old" "${control_plane_image}:previous"
  [[ -z "$ep_old" ]] || docker tag "$ep_old" "${execution_plane_image}:previous"

  release=$(image_release_tag "$control_plane_image" current)
  # The scripts and compose.yaml follow the images when the commit is here.
  if [[ -n "$IMAGE_REGISTRY" ]] && checkout_is_clean && git -C "$root_dir" cat-file -e "${release:-none}^{commit}" 2>/dev/null; then
    VISITSPAN_PREVIOUS_COMMIT=$(git -C "$root_dir" rev-parse HEAD)
    use_checkout "$release"
  fi
  log "Rolling back to ${release:-$target}"
  up_flags=--force-recreate
  if ! start_apps || ! wait_for_control_plane; then
    log "The rolled back release did not become healthy. Restoring the release that was running."
    show_failure_logs
    [[ -z "$cp_old" ]] || docker tag "$cp_old" "${control_plane_image}:current"
    [[ -z "$ep_old" ]] || docker tag "$ep_old" "${execution_plane_image}:current"
    restore_previous_checkout
    start_apps || show_failure_logs
    die "Rollback to ${release:-$target} failed."
  fi
  record_release "${release:-$target}" "rollback"
  log "Rolled back to ${release:-$target}."
  log "The database was not rolled back. If this release cannot read the data, run: visitspan --env $VISITSPAN_ENV restore --yes <archive>"
}

main "$@"; exit $?
