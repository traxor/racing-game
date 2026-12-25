#!/usr/bin/env bash
# Checks deploy/home/update.sh against a stand-in for docker: `npm run update:check`. Images are plain names; one is healthy
# when its name starts with "good".
set -uo pipefail
script=$(cd "$(dirname "$0")/.." && pwd)/deploy/home/update.sh
tmp=$(mktemp -d "${TMPDIR:-/tmp}/home-update.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/bin"
printf '#!/bin/sh\nexit 0\n' >"$tmp/bin/flock"
printf '#!/bin/sh\nexit 0\n' >"$tmp/bin/sleep"
cat >"$tmp/bin/docker" <<'D'
#!/usr/bin/env bash
echo "$*" >>"$W/calls"
if [ "$1" = compose ]; then shift 3; fi # --project-directory DIR
case "$1 ${2:-}" in
  "ps -q") if [ -s "$W/running" ] && { [ "${3:-}" != --status ] || [ ! -e "$W/crashing" ]; }; then echo cid; fi ;;
  "up -d")
    cp "$W/live" "$W/running"
    if [ -e "$W/kill" ]; then rm "$W/kill"; kill -9 "$PPID"; fi ;;
  "inspect -f") cat "$W/running" ;;
  "image inspect") case "$4" in *Id*) cat "$W/remote" ;; *) echo "commit-of-$5" ;; esac ;;
  "tag "*) case "$3" in *:home) echo "$2" >"$W/live" ;; esac ;;
  "exec cid") grep -q '^good' "$W/running" ;;
esac
D
chmod +x "$tmp/bin/"*
failed=0 passed=0
check() { if [ "$2" = "$3" ]; then passed=$((passed + 1)); else failed=$((failed + 1)); echo "FAIL $1: got '$2', expected '$3'"; fi; }
# begin <running> <newest>; update [service]
begin() { W=$(mktemp -d "$tmp/case.XXXXXX"); export W; echo "$1" >"$W/running"; echo "$1" >"$W/live"; echo "$2" >"$W/remote"; }
update() {
  # a health check that never succeeds ends after 1 s
  PATH="$tmp/bin:$PATH" GAME_SERVICE=${1:-server} GAME_STATE="$W/state" GAME_HEALTH_SECONDS=1 bash "$script" >"$W/out" 2>&1
  code=$?
}
now() { cat "$W/running"; }
trying() { if [ -e "$W/state/trying" ]; then echo yes; else echo no; fi; }

begin good1 good2; update
check "a good image runs" "$(now) $code $(trying)" "good2 0 no"
update; check "then there is nothing to do" "$(now) $code" "good2 0"

begin good1 bad2; update
check "a bad image goes back" "$(now) $code $(trying)" "good1 1 no"
update; check "and is not tried again" "$(now) $code $(grep -c 'failed before' "$W/out")" "good1 0 1"
echo good3 >"$W/remote"; update; check "the next image is" "$(now)" good3

begin good1 bad2; touch "$W/kill"; update 2>/dev/null
check "killed during a bad update" "$(now) $(trying)" "bad2 yes"
touch "$W/crashing"; update
check "the next run goes back, though the container is down" "$(now) $(trying)" "good1 no"
rm "$W/crashing"; update; check "and leaves the bad image alone" "$(now) $code" "good1 0"

begin good1 good2; touch "$W/kill"; update 2>/dev/null; update
check "killed during a good update: finished" "$(now) $code $(trying)" "good2 0 no"

begin good1 bad2; touch "$W/kill"; update 2>/dev/null; touch "$W/kill"
echo bad2 >"$W/state/failed"; update 2>/dev/null
check "killed again while going back" "$(trying)" yes
update; check "still ends on the old image" "$(now) $(trying)" "good1 no"

begin good1 good2; : >"$W/running"; update
check "a stopped service stays stopped" "$(now)$code" 0

begin good1 good2; update accounts
check "accounts: its own image, folder and port" \
  "$(now) $(grep -c 'racing-game-accounts:main\|racing-game-accounts:home\|/opt/stacks/racing-game-accounts\|:8790/healthz' "$W/calls" | awk '{print ($1 > 5)}') $(grep -c 'racing-game-server\|:8080' "$W/calls")" "good2 1 0"
begin good1 good2; update
check "server: unchanged names" "$(grep -c 'racing-game-accounts\|:8790' "$W/calls") $(grep -c 'pull -q ghcr.io/traxor/racing-game-server:main' "$W/calls") $(grep -c 'directory /opt/stacks/racing-game ' "$W/calls" | awk '{print ($1 > 1)}')" "0 1 1"

echo "home updater: $passed passed, $failed failed"
[ "$failed" = 0 ]
