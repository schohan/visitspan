#!/usr/bin/env bash
# Write a gzip mongodump of the Compose MongoDB service.
#
# The dump is taken while the apps are running. Recordings under
# VISITSPAN_DATA_DIR are not inside the archive.
#
# Usage:
#   infra/scripts/backup-db.sh
#   infra/scripts/backup-db.sh /path/to/directory

set -euo pipefail

scripts_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$scripts_dir/lib.sh"

usage() {
  cat <<EOF
Usage: infra/scripts/backup-db.sh [directory]

Writes visitspan-<database>-<timestamp>.archive.gz. The default directory is
\$VISITSPAN_DATA_DIR/backups. BACKUP_KEEP in the env file is how many archives
to retain. 0 keeps every archive.
EOF
  exit 2
}

dest_dir=
while [[ $# -gt 0 ]]; do
  case $1 in
    -h|--help) usage ;;
    --) shift; break ;;
    -*) die "Unknown option: $1" ;;
    *)
      [[ -z "$dest_dir" ]] || die "Only one directory can be given."
      dest_dir=$1
      shift
      ;;
  esac
done

prepare
[[ -n "${MONGODB_URI:-}" ]] || die "MONGODB_URI is empty in $env_file."
case $MONGODB_URI in
  mongodb://mongo|mongodb://mongo:*|mongodb://mongo/*|mongodb://*@mongo|mongodb://*@mongo:*|mongodb://*@mongo/*) ;;
  *)
    log "warning: MONGODB_URI does not point at the Compose mongo service. This script still dumps that local service, database ${MONGODB_DB}."
    ;;
esac

if [[ -n "$dest_dir" ]]; then
  mkdir -p "$dest_dir"
  dest_dir=$(cd "$dest_dir" && pwd)
else
  ensure_dirs
  dest_dir="$VISITSPAN_DATA_DIR/backups"
fi

stamp=$(date -u +%Y%m%dT%H%M%SZ)
archive="${dest_dir}/visitspan-${MONGODB_DB}-${stamp}.archive.gz"
tmp=$(mktemp "${dest_dir}/.partial.XXXXXX")

cleanup() {
  rm -f "$tmp"
}
trap cleanup EXIT

log "Dumping ${MONGODB_DB} from the Compose mongo service"
if ! compose exec -T mongo mongodump --db "$MONGODB_DB" --archive --gzip > "$tmp"; then
  die "mongodump failed."
fi
gzip -t "$tmp"
chmod 600 "$tmp"
mv "$tmp" "$archive"
trap - EXIT

keep=$BACKUP_KEEP
if [[ "$keep" != "0" ]]; then
  files=()
  while IFS= read -r file; do
    [[ -n "$file" ]] || continue
    files+=("$file")
  done < <(find "$dest_dir" -maxdepth 1 -type f -name 'visitspan-*.archive.gz' | sort)
  count=${#files[@]}
  if [[ "$count" -gt "$keep" ]]; then
    extra=$((count - keep))
    i=0
    while [[ "$i" -lt "$extra" ]]; do
      rm -f "${files[$i]}"
      log "Removed old backup ${files[$i]}"
      i=$((i + 1))
    done
  fi
fi

log "Wrote $archive"
log "Recordings are not in this archive. They are under $VISITSPAN_DATA_DIR."
