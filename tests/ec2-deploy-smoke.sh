#!/usr/bin/env bash
# Run only on an isolated Docker engine: verifies deploy, recreation, backup, and restore.
set -Eeuo pipefail
: "${RELEASE_SHA:?Set the full commit SHA for the prebuilt whenkin image}"
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
volume=whenkin_ec2_postgres_data
if docker volume inspect "$volume" >/dev/null 2>&1; then
  echo 'Refusing test: the deployment volume already exists on this Docker engine.'
  exit 2
fi
export DEPLOY_ROOT
DEPLOY_ROOT=$(mktemp -d)
mkdir -p "$DEPLOY_ROOT/shared" "$DEPLOY_ROOT/releases/$RELEASE_SHA/infra"
release="$DEPLOY_ROOT/releases/$RELEASE_SHA"
cp "$root"/compose{,.ec2}.yaml "$release/"
cp "$root/infra/ec2-deploy.sh" "$release/infra/"
docker save "whenkin:$RELEASE_SHA" | gzip > "$release/image.tar.gz"
printf '%s\n' 'DB_PASSWORD=isolated_cd_test_only' 'APP_PORT=49173' \
  'PUBLIC_ORIGIN=http://127.0.0.1:3000' 'TRUST_PROXY=false' > "$DEPLOY_ROOT/shared/runtime.env"
chmod 600 "$DEPLOY_ROOT/shared/runtime.env"
export APP_IMAGE="whenkin:$RELEASE_SHA"

# Use the same resolved stack as the deployment script.
compose() {
  docker compose -p whenkin-ec2 --env-file "$DEPLOY_ROOT/shared/runtime.env" \
    -f "$release/compose.yaml" -f "$release/compose.ec2.yaml" "$@"
}

# Remove only resources created by this isolated test, including its explicitly disposable volume.
cleanup() {
  compose down --remove-orphans || true
  docker volume rm "$volume" || true
  echo "Private test artifacts retained at $DEPLOY_ROOT"
}

if [[ -n "$(docker ps -aq --filter label=com.docker.compose.project=whenkin-ec2)" ]]; then
  echo 'Refusing test: deployment containers already exist.'
  exit 2
fi
docker volume create "$volume" >/dev/null
trap cleanup EXIT
bash "$release/infra/ec2-deploy.sh"
compose cp "$root/tests/smoke.js" app:/tmp/ec2-smoke.mjs
compose exec -T app node /tmp/ec2-smoke.mjs http://127.0.0.1:3000
compose exec -T db psql -U whenkin -d whenkin -v ON_ERROR_STOP=1 -c \
  'CREATE TABLE cd_persistence_probe (value text);' \
  -c "INSERT INTO cd_persistence_probe VALUES ('kept');"
compose up -d --no-build --no-deps --force-recreate --wait db
bash "$release/infra/ec2-deploy.sh"
value=$(compose exec -T db psql -U whenkin -d whenkin -Atc 'SELECT value FROM cd_persistence_probe')
[[ "$value" = kept ]]
compose exec -T db createdb -U whenkin cd_restore_check
backup=$(find "$DEPLOY_ROOT/backups" -name '*.dump' | sort | tail -1)
compose exec -T db pg_restore -U whenkin -d cd_restore_check --no-owner < "$backup"
restored=$(compose exec -T db psql -U whenkin -d cd_restore_check \
  -Atc 'SELECT value FROM cd_persistence_probe')
[[ "$restored" = kept ]]
echo 'PASS: deploy, database recreation, repeat deploy, persistent row, and backup restore.'
