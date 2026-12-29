#!/bin/bash
# Installs a signed 0.0.1, lets it update itself to 0.0.2 and checks that macOS keeps its permissions.
# For throwaway Mac runners only: it edits the system permission database.
set -euo pipefail
work="$RUNNER_TEMP/update"
app="$HOME/Applications/RemoteApp.app"
api=http://127.0.0.1:17591
mkdir -p "$work/files" "$HOME/Applications"
HOME="$work" NO_BROWSER=1 PATH=/usr/bin:/bin ./scripts/create-signing-key.sh
key="$work/Documents/RemoteApp-signing-key.txt"
REMOTEAPP_UPDATE_KEY=$(openssl pkey -in "$key" -pubout -outform DER | base64)
SIGN_IDENTITY=$(./macos/import-signing-key.sh "$key")
export REMOTEAPP_UPDATE_KEY SIGN_IDENTITY
plist=macos/Packaging/Info.plist
/usr/libexec/PlistBuddy -c "Add :NSAppTransportSecurity:NSAllowsLocalNetworking bool true" "$plist"
for version in 0.0.1 0.0.2; do
    /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $version" "$plist"
    /usr/libexec/PlistBuddy -c "Set :CFBundleVersion $version" "$plist"
    ./macos/build.sh | tail -1
    ditto macos/.build/RemoteApp.app "$work/$version/RemoteApp.app"
done
codesign -dvv -r- "$work/0.0.1/RemoteApp.app" 2>&1 | grep -E "Authority|designated"
ditto "$work/0.0.1/RemoteApp.app" "$app"
ditto -c -k --norsrc --noextattr --keepParent "$work/0.0.2/RemoteApp.app" "$work/files/RemoteApp-0.0.2-macos-arm64.zip"
node scripts/generate-latest-json.mjs 0.0.2 "$work/files" "$key" http://127.0.0.1:8899
(cd "$work/files" && exec python3 -m http.server 8899 --bind 127.0.0.1) & server=$!
trap 'kill $server; pkill -x RemoteApp || true' EXIT

# Permission as macOS stores it for a user: tied to the signature of the installed app.
codesign -d -r- "$app" 2>/dev/null | sed 's/^designated => //' > "$work/requirement"
csreq -r "$work/requirement" -b "$work/csreq"
for service in kTCCServiceScreenCapture kTCCServiceAccessibility; do
    sudo sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" "INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, flags, csreq) VALUES ('$service', 'com.mjgroup.remoteapp', 0, 2, 4, 1, 0, X'$(xxd -p "$work/csreq" | tr -d '\n')');"
done

status() { curl -s -m 5 "$api/api/status" | python3 -c 'import json,sys; s=json.load(sys.stdin); print(s["update"]["current"], s["screenRecording"], s["accessibility"])' 2>/dev/null || true; }
wait_for() {
    for _ in $(seq 60); do
        now=$(status)
        if [[ "$now" == "$1"* ]]; then echo "status: $now"; return; fi
        sleep 1
    done
    echo "Expected $1, got '$now'"; exit 1
}
open --env REMOTEAPP_UPDATE_URL=http://127.0.0.1:8899/latest.json "$app"
wait_for "0.0.1 True True"

# A changed manifest must be refused.
cp "$work/files/latest.json" "$work/good.json"
sed -i '' 's/0\.0\.2/0.0.3/g' "$work/files/latest.json"
answer=$(curl -s -X POST "$api/api/update/check"); echo "$answer"
grep -q 'not signed by RemoteApp' <<<"$answer"
cp "$work/good.json" "$work/files/latest.json"

curl -s -X POST "$api/api/update/check"; echo
curl -s -X POST "$api/api/update/install"; echo
wait_for "0.0.2 True True"
codesign --verify --deep --strict "$app"
echo "PASS: updated from 0.0.1 to 0.0.2 and kept both permissions"
