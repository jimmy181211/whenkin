#!/usr/bin/env bash
# Deploy one tested image. Persistent configuration and backups stay outside releases.
set -Eeuo pipefail
umask 077

release_dir=$(cd -- "$(dirname -- "$0")/.." && pwd)
: "${DEPLOY_ROOT:?Set the persistent deployment directory}"
: "${RELEASE_SHA:?Set the full Git commit SHA}"
[[ "$RELEASE_SHA" =~ ^[0-9a-f]{40}$ ]] || exit 2
[[ "$DEPLOY_ROOT" = /* && "$DEPLOY_ROOT" != / ]] || exit 2
deploy_root=$(realpath -e -- "$DEPLOY_ROOT")
[[ "$deploy_root" != / ]] || exit 2
[[ "$release_dir" = "$deploy_root/releases/$RELEASE_SHA" ]] || {
  echo 'Release directory does not match the requested deployment root and commit.'
  exit 2
}
env_file="$deploy_root/shared/runtime.env"
[[ -f "$env_file" ]] || { echo 'Missing shared/runtime.env'; exit 2; }
[[ "$(stat -c %a "$env_file")" = 600 ]] || { echo 'runtime.env must be mode 600'; exit 2; }
mkdir -p "$deploy_root/backups"
exec 9>"$deploy_root/deploy.lock"
flock -n 9 || { echo 'Another deployment is running'; exit 1; }
export APP_IMAGE="whenkin:$RELEASE_SHA"
volume=whenkin_ec2_postgres_data
docker volume inspect "$volume" >/dev/null
docker volume inspect "$volume" > "$deploy_root/storage-volume.json"

# Use the release's Compose files with one fixed project and the server-owned configuration.
compose() {
  docker compose --project-name whenkin-ec2 --env-file "$env_file" \
    -f "$release_dir/compose.yaml" -f "$release_dir/compose.ec2.yaml" "$@"
}

# Keep a successful release ready for application rollback; never restore data automatically.
restore_app() {
  local result=$?
  trap - ERR
  if [[ -f "$deploy_root/current-image" ]]; then
    export APP_IMAGE
    APP_IMAGE=$(cat "$deploy_root/current-image")
    echo 'Deployment failed; restoring the previous application image, retaining database changes.'
    compose up -d --no-build --no-deps app || true
  fi
  exit "$result"
}

compose config --quiet
docker load --input "$release_dir/image.tar.gz"
docker image inspect "$APP_IMAGE" >/dev/null
compose up -d --wait --wait-timeout 120 db
backup="$deploy_root/backups/$(date -u +%Y%m%dT%H%M%S%NZ)-$RELEASE_SHA.dump"
compose exec -T db pg_dump -U whenkin -d whenkin -Fc > "$backup"
[[ -s "$backup" ]] || { echo 'Backup is empty; deployment stopped'; exit 1; }
# Validate the archive before migrations; a restore drill is still required separately.
compose exec -T db pg_restore --list < "$backup" >/dev/null
trap restore_app ERR
compose run --rm --no-deps --pull never migrate
compose up -d --no-build --no-deps --wait --wait-timeout 120 app
compose exec -T app node App/backend/tools/healthcheck.js
printf '%s\n' "$APP_IMAGE" > "$deploy_root/current-image.tmp"
mv "$deploy_root/current-image.tmp" "$deploy_root/current-image"
docker volume inspect "$volume" --format '{{.Name}} {{.Mountpoint}}'
printf 'Deployed %s; backup: %s\n' "$RELEASE_SHA" "$backup"
