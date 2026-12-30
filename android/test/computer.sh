#!/bin/bash
# Starts a computer without a screen that runs RemoteApp: Sway with one window. For build machines.
# Prints the link of its code. Needs sway, foot and an installed remoteapp.
set -euo pipefail
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/tmp/remoteapp-run}
mkdir -p "$XDG_RUNTIME_DIR" && chmod 700 "$XDG_RUNTIME_DIR"
export WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 WLR_RENDERER=pixman XDG_CURRENT_DESKTOP=sway XDG_SESSION_TYPE=wayland
log=${LOG_DIR:-/tmp}
config=$(mktemp)
cat > "$config" <<'S'
output HEADLESS-1 resolution 1280x720
exec foot --title=Clock sh -c 'while :; do date +%T.%N; sleep 0.2; done'
S
setsid sway -c "$config" > "$log/sway.log" 2>&1 &
for _ in $(seq 50); do
    WAYLAND_DISPLAY=$(cd "$XDG_RUNTIME_DIR" && ls -t | grep -m1 -E '^wayland-[0-9]+$' || true)
    [[ -n $WAYLAND_DISPLAY ]] && break
    sleep 0.2
done
SWAYSOCK=$(ls -t "$XDG_RUNTIME_DIR"/sway-ipc.*.sock | head -1)
export WAYLAND_DISPLAY SWAYSOCK
remoteapp direct on --port 7544 >&2
setsid remoteapp up --no-serve > "$log/host.log" 2>&1 &
for _ in $(seq 50); do
    curl -s -o /dev/null http://127.0.0.1:7544/ && break
    sleep 0.2
done
echo "http://${1:-127.0.0.1}:7544/t/$(remoteapp direct token)"
