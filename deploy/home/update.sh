#!/usr/bin/env bash
# Keeps a self-hosted game server on the image CI publishes for main (docs/DEPLOY.md, "Your own server at home").
# racing-game-update.timer runs it as root every 5 minutes. It asks the registry, so nothing has to reach this machine
# from outside. A new image must answer /healthz, or the server goes back to the one it ran before, and that image is
# not tried again. A server somebody stopped stays stopped.
set -euo pipefail

remote=${GAME_IMAGE:-ghcr.io/traxor/racing-game-server:main}
dir=${GAME_DIR:-/opt/stacks/racing-game}
state=${GAME_STATE:-/var/lib/racing-game-update}
health_seconds=${GAME_HEALTH_SECONDS:-60}
# compose.yaml runs this tag; only this script moves it
live=racing-game-server:home

mkdir -p "$state"
exec 9>"$state/lock"
flock -n 9 || exit 0

compose() { docker compose --project-directory "$dir" "$@"; }
commit_of() { docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$1"; }

# Two good answers 5 s apart: a server that starts and then crashes does not pass.
healthy() {
  local cid end=$((SECONDS + health_seconds)) good=0
  while ((SECONDS < end)); do
    cid=$(compose ps -q server)
    if [ -n "$cid" ] && docker exec "$cid" node -e \
      "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2>/dev/null; then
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
  compose up -d --no-deps --no-build server
}

cid=$(compose ps -q --status running server)
if [ -z "$cid" ]; then
  echo "The game server is not running: nothing to update."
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

echo "Updating to commit $(commit_of "$new")."
# keeps the old image from being cleaned up, for going back by hand too
docker tag "$old" racing-game-server:previous
if run_image "$new" && healthy; then
  echo "The game server runs commit $(commit_of "$new")."
  # only this project's untagged leftovers
  docker image prune -f --filter label=org.opencontainers.image.title=racing-game-server >/dev/null
  exit 0
fi

echo "The new image is not healthy: going back." >&2
echo "$new" >"$state/failed"
compose logs --no-color --tail 20 server >&2 || true
if run_image "$old" && healthy; then
  echo "The previous version runs again." >&2
else
  echo "The previous version is not healthy either: look at it by hand." >&2
fi
exit 1
