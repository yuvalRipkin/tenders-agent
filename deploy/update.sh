#!/usr/bin/env bash
# Brings the server to the newest version of main, without stopping work. A new container starts beside
# the old one. Once it is ready, the old one takes no new work, finishes what it is doing, and is deleted.
# When the new one does not become ready, it is deleted instead, and the bot says so in Telegram.
#
#   sudo bash deploy/update.sh            # once
#   sudo bash deploy/update.sh install    # now, and then every 5 minutes
#   sudo bash deploy/update.sh back       # to the version before, when the new one turns out to be bad
#
# It asks GitHub for the new version, so nothing has to reach the server. DEPLOY.md explains more.
set -euo pipefail

AGENT=ghcr.io/yuvalripkin/tenders-agent:main
# The image that works now. Docker can delete one without a name, also while a container uses it.
RUNNING=ghcr.io/yuvalripkin/tenders-agent:running
# The one before it, for `back`.
PREVIOUS=ghcr.io/yuvalripkin/tenders-agent:previous
TRIAGE=ghcr.io/yuvalripkin/tenders-triage:main
SOURCE=https://github.com/yuvalRipkin/tenders-agent
STATE=/var/lib/tenders-agent
READY_SECONDS=150
# Longer than a first sync and a run together.
DRAIN_SECONDS=7200

folder=$(cd "$(dirname "$(realpath "$0")")/.." && pwd)
owner=$(stat -c %U "$folder")
cd "$folder"

as_owner() { if [[ "$owner" == root ]]; then "$@"; else sudo -u "$owner" -H "$@"; fi; }
inspect() { docker inspect -f "$1" "$2" 2> /dev/null; }
revision_of() { inspect '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$1"; }

# All containers of a service, the newest first. Without those of `docker compose run`.
containers() {
  docker ps -aq --no-trunc --filter label=com.docker.compose.project=tenders-agent \
    --filter "label=com.docker.compose.service=$1" --filter label=com.docker.compose.oneoff=False
}

running() {
  local id
  for id in $(containers "$1"); do
    if [[ "$(inspect '{{.State.Running}}' "$id")" == true ]]; then echo "$id"; return 0; fi
  done
}

is_ready() {
  local i restarts
  # Not always 0: after an update that was cut off, the server itself may have restarted it.
  restarts=$(inspect '{{.RestartCount}}' "$1")
  for ((i = 0; i < READY_SECONDS; i += 2)); do
    case $(inspect '{{.State.Status}} {{.RestartCount}} {{.State.Health.Status}}' "$1") in
      "running $restarts healthy") return 0 ;;
      "running $restarts starting") sleep 2 ;;
      *) return 1 ;;
    esac
  done
  return 1
}

# Lets a container finish its work, and deletes it.
drain() {
  # Without this, Docker would start it again when it ends.
  docker update --restart=no "$1" > /dev/null
  docker kill -s SIGUSR2 "$1" > /dev/null 2>&1 || true
  echo "The old container ${1:0:12} finishes its work."
  # Without the lock (9), so that `back` gets it at once when this script is stopped.
  timeout "$DRAIN_SECONDS" docker wait "$1" > /dev/null 9>&- || docker stop "$1" > /dev/null
  docker rm "$1" > /dev/null
}

# Remembers the new container as the one that works, and the old one for `back`. Before the old one is
# deleted, so that an update that is cut off forgets nothing.
keep() {
  docker tag "$RUNNING" "$PREVIOUS"
  cp "$STATE/previous" "$STATE/back"
  docker tag "$(inspect '{{.Image}}' "$1")" "$RUNNING"
}

# Undoes an update that did not work, and does not try this version again. The next merge is tried.
give_up() {
  echo "$1" > "$STATE/failed"
  docker tag "$RUNNING" "$AGENT"
  as_owner git checkout -q -B main "$(cat "$STATE/previous")"
  docker exec "$(running agent)" node src/cli/send-update-failed.ts "$1" || true
}

# Two containers, the newer one first: keeps the new one if it is ready, and otherwise the old one.
settle() {
  local new=$1 old=$2 revision
  # The old one was told to hand over before an update was cut off, so the new one was ready then.
  if [[ "$(inspect '{{.HostConfig.RestartPolicy.Name}}' "$old")" == no ]] || is_ready "$new"; then
    if [[ "$(inspect '{{.Image}}' "$new")" != "$(inspect '{{.Id}}' "$RUNNING")" ]]; then keep "$new"; fi
    drain "$old"
    echo "Now running: $(revision_of "$new")"
    return 0
  fi
  revision=$(revision_of "$new")
  echo "The new version $revision did not become ready. Its last lines:" >&2
  docker logs --tail 20 "$new" >&2 || true
  docker rm -f "$new" > /dev/null
  give_up "$revision"
  return 1
}

# Only for a container from before 2026-12-27, which cannot hand over: stops it, and starts the new one.
replace() {
  if docker top "$1" -o pid,args | grep 'src/cli/' | grep -v schedule; then
    echo 'It is working. Run this again when it is done.'
    return 1
  fi
  docker compose up -d --no-build --no-deps agent
  if is_ready "$(containers agent)"; then return 0; fi
  docker compose logs --tail 20 agent >&2
  give_up "$2"
  docker compose up -d --no-build --no-deps agent
  return 1
}

update_agent() {
  local all old revision current
  mapfile -t all < <(containers agent)
  # An earlier update was cut off, for example because the server went down.
  if [[ ${#all[@]} -gt 1 ]]; then settle "${all[0]}" "${all[1]}"; return; fi
  old=${all[0]}

  # Fails when the name was given before, and is right then.
  docker tag "$(inspect '{{.Image}}' "$old")" "$RUNNING" 2> /dev/null || true
  if [[ "$(inspect '{{.Id}}' "$RUNNING")" != "$(inspect '{{.Image}}' "$old")" ]]; then
    echo 'The image of the running container is gone. Run: docker compose up -d --build' >&2
    return 1
  fi
  docker pull -q "$AGENT" > /dev/null
  if [[ "$(inspect '{{.Id}}' "$AGENT")" == "$(inspect '{{.Image}}' "$old")" ]]; then return 0; fi
  revision=$(revision_of "$AGENT")
  current=$(revision_of "$old")
  as_owner git fetch -q origin main
  # Not if it failed before, is not on main, or is older than the one that runs.
  if [[ "$revision" == "$(cat "$STATE/failed" 2> /dev/null)" ]] ||
    ! as_owner git merge-base --is-ancestor "$revision" origin/main ||
    ! as_owner git merge-base --is-ancestor "${current:-$revision}" "$revision"; then
    docker tag "$RUNNING" "$AGENT"
    return 0
  fi

  echo "Updating to $revision"
  if [[ -z "$current" ]]; then current=$(as_owner git rev-parse HEAD); fi
  echo "$current" > "$STATE/previous"
  # With the new image, because an old one may not have this command.
  if ! docker run --rm --network none --volumes-from "$old" "$AGENT" node src/cli/back-up.ts save "$current"; then
    echo 'The database could not be copied, so nothing is updated. Is the disk full?' >&2
    give_up "$revision"
    return 1
  fi
  # compose.yaml and the image are from the same commit.
  as_owner git checkout -q -B main "$revision"
  if [[ -z "$(inspect '{{if .State.Health}}yes{{end}}' "$old")" ]]; then
    replace "$old" "$revision"
  else
    docker compose up -d --no-build --no-deps --no-recreate --scale agent=2 agent
    mapfile -t all < <(containers agent)
    settle "${all[0]}" "$old"
  fi
  docker image prune -f --filter "label=org.opencontainers.image.source=$SOURCE" > /dev/null
}

# Gives the triage service the version of the agent. It is only asked now and then, so it is just replaced.
update_triage() {
  local container wanted
  container=$(running triage)
  wanted=$(revision_of "$(running agent)")
  if [[ -z "$container" || -z "$wanted" || "$(revision_of "$container")" == "$wanted" ]]; then return 0; fi
  docker pull -q "${TRIAGE%:main}:$wanted" > /dev/null
  docker tag "${TRIAGE%:main}:$wanted" "$TRIAGE"
  # Time to finish an answer that is paid for.
  docker compose --profile triage up -d --no-build --no-deps --timeout 300 triage
}

# Starts the image and the files of a version, in place of whatever runs.
start_version() {
  docker tag "$1" "$AGENT"
  as_owner git checkout -q -B main "$2"
  docker compose up -d --no-build --no-deps agent
}

go_back() {
  local bad revision users
  if [[ ! -e "$STATE/back" ]]; then echo 'There is no version to go back to.' >&2; return 1; fi
  revision=$(cat "$STATE/back")
  bad=$(revision_of "$RUNNING")
  echo "Going back from $bad to $revision"
  # The first thing that can fail, so that the agent still runs then.
  as_owner git checkout -q -B main "$revision"
  # Also an old container that still finishes its work, and conversations of other agents.
  mapfile -t users < <(docker ps -aq --filter volume=tenders-agent_data)
  docker stop "${users[@]}" > /dev/null
  docker rm "${users[@]}" > /dev/null 2>&1 || true
  docker tag "$PREVIOUS" "$AGENT"
  if ! docker compose run --rm -T --no-deps agent node src/cli/back-up.ts restore "$revision" < /dev/null; then
    echo 'Going back did not work, so the newer version is started again.' >&2
    start_version "$RUNNING" "$bad"
    return 1
  fi
  # Not taken again by the timer. The next merge is.
  echo "$bad" > "$STATE/failed"
  start_version "$PREVIOUS" "$revision"
  docker tag "$PREVIOUS" "$RUNNING"
  rm "$STATE/back"
  is_ready "$(running agent)" || { docker compose logs --tail 20 agent >&2; return 1; }
  update_triage
  echo 'The version before is running.'
}

update() {
  if [[ -z "$(running agent)" ]]; then
    echo 'The agent is stopped, so it is not updated. Starting it would approve the paid daily runs.'
    return 0
  fi
  update_agent
  update_triage
}

install() {
  cat > /etc/systemd/system/tenders-agent-update.service <<UNIT
[Unit]
Description=Update the tenders agent
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/bin/env bash "$folder/deploy/update.sh"
TimeoutStartSec=3h
UNIT
  cat > /etc/systemd/system/tenders-agent-update.timer <<'UNIT'
[Unit]
Description=Update the tenders agent every 5 minutes

[Timer]
OnBootSec=2min
OnUnitInactiveSec=5min

[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable --now tenders-agent-update.timer
  echo 'From now on, each merge to main reaches this server by itself.'
}

# In a function, because an update replaces this file while it runs.
main() {
  [[ $EUID -eq 0 ]] || { echo 'Run it with sudo.' >&2; exit 1; }
  mkdir -p "$STATE"
  exec 9> "$STATE/lock"
  if [[ "${1:-}" == back ]]; then
    # An update can wait for the old container for hours. The new one may be bad already.
    systemctl stop tenders-agent-update.service 2> /dev/null || true
    flock -w 10 9 || { echo 'An update is working in another window. Stop it first.' >&2; exit 1; }
    go_back
    return
  fi
  flock -n 9 || { echo 'Another update is working.'; exit 0; }
  update
  if [[ "${1:-}" == install ]]; then exec 9>&-; install; fi
}
main "$@"
exit
