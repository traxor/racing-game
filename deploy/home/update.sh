#!/usr/bin/env bash
# Keeps a self-hosted service on the image CI publishes for main: the game server (docs/DEPLOY.md, "Your own server at home")
# or, with GAME_SERVICE=accounts, the accounts service (docs/ACCOUNTS.md). A systemd timer runs it as root every 5 minutes. It asks the registry, so nothing has to reach this machine
# from outside. A new image must answer /healthz, or the server goes back to the one it ran before, and that image is
# not tried again. A server somebody stopped stays stopped. An update that was cut short is finished by the next run.
set -euo pipefail

service=${GAME_SERVICE:-server}
name=racing-game-$service
if [ "$service" = accounts ]; then port=8790 suffix=-accounts; else port=8080 suffix=; fi
remote=${GAME_IMAGE:-ghcr.io/traxor/$name:main}
dir=${GAME_DIR:-/opt/stacks/racing-game$suffix}
state=${GAME_STATE:-/var/lib/racing-game-update$suffix}
health_seconds=${GAME_HEALTH_SECONDS:-60}
# compose.yaml runs this tag; only this script moves it
live=$name:home

mkdir -p "$state"
exec 9>"$state/lock"
flock -n 9 || exit 0

compose() { docker compose --project-directory "$dir" "$@"; }
commit_of() { docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$1"; }

# Two good answers 5 s apart: a server that starts and then crashes does not pass.
healthy() {
  local cid end=$((SECONDS + health_seconds)) good=0
  while ((SECONDS < end)); do
    cid=$(compose ps -q "$service")
    if [ -n "$cid" ] && docker exec "$cid" node -e \
      "fetch('http://127.0.0.1:$port/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; then
      good=$((good + 1))
      if ((good == 2)); then return 0; fi
      sleep 5
    else
      good=0
      sleep 2
    fi
  done
  return 1
}

run_image() {
  docker tag "$1" "$live"
  compose up -d --no-deps --no-build "$service"
}

# "trying" holds the new and the old image from just before the switch until its outcome is settled.
finish() {
  echo "$name runs commit $(commit_of "$new")."
  rm -f "$state/trying"
  # only this service's untagged leftovers
  docker image prune -f --filter "label=org.opencontainers.image.title=$name" >/dev/null
  exit 0
}

go_back() {
  echo "The new image is not healthy: going back." >&2
  echo "$new" >"$state/failed"
  compose logs --no-color --tail 20 "$service" >&2 || true
  if run_image "$old" && healthy; then
    echo "The previous version runs again." >&2
  else
    echo "The previous version is not healthy either: look at it by hand." >&2
  fi
  rm -f "$state/trying"
  exit 1
}

if [ -s "$state/trying" ]; then
  read -r new old <"$state/trying"
  echo "The last update was cut short: finishing it."
  if [ "$new" != "$(cat "$state/failed" 2>/dev/null || true)" ] && run_image "$new" && healthy; then finish; fi
  go_back
fi

cid=$(compose ps -q --status running "$service")
if [ -z "$cid" ]; then
  echo "$name is not running: nothing to update."
  exit 0
fi
old=$(docker inspect -f '{{.Image}}' "$cid")

docker pull -q "$remote" >/dev/null
new=$(docker image inspect -f '{{.Id}}' "$remote")
if [ "$new" = "$old" ]; then exit 0; fi
if [ "$new" = "$(cat "$state/failed" 2>/dev/null || true)" ]; then
  echo "The newest image failed before; waiting for the next one."
  exit 0
fi

echo "Updating $name to commit $(commit_of "$new")."
# keeps the old image from being cleaned up, for going back by hand too
docker tag "$old" "$name:previous"
echo "$new $old" >"$state/trying.tmp"
mv "$state/trying.tmp" "$state/trying"
if run_image "$new" && healthy; then finish; fi
go_back
