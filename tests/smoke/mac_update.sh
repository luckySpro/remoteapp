#!/bin/bash
# Installs a signed 0.0.1, lets it update itself to 0.0.2 and checks that macOS keeps its permissions.
# For throwaway Mac runners only: it edits the system permission database.
set -euo pipefail
work="$RUNNER_TEMP/update"
app="$HOME/Applications/RemoteApp.app"
mkdir -p "$work/files" "$HOME/Applications"
HOME="$work" NO_BROWSER=1 PATH=/usr/bin:/bin ./scripts/create-signing-key.sh
key="$work/Documents/RemoteApp-signing-key.txt"
REMOTEAPP_UPDATE_KEY=$(openssl pkey -in "$key" -pubout -outform DER | base64)
SIGN_IDENTITY=$(./macos/import-signing-key.sh "$key")
export REMOTEAPP_UPDATE_KEY SIGN_IDENTITY
plist=macos/Packaging/Info.plist
/usr/libexec/PlistBuddy -c "Set :NSAppTransportSecurity:NSAllowsLocalNetworking true" "$plist"
for version in 0.0.1 0.0.2; do
    /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $version" "$plist"
    /usr/libexec/PlistBuddy -c "Set :CFBundleVersion $version" "$plist"
    ./macos/build.sh > "$work/build.log" 2>&1 || { grep -A3 "error:" "$work/build.log" || tail -40 "$work/build.log"; exit 1; }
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

cli="$app/Contents/MacOS/RemoteApp"
status() { "$cli" status 2>&1 || true; }
wait_for() {
    for _ in $(seq 60); do
        now=$(status)
        if grep -Eq "^Version: +$1( |\$)" <<<"$now"; then echo "$now"; break; fi
        sleep 1
    done
    # The status names each permission that macOS does not grant.
    if ! grep -Eq "^Version: +$1( |\$)" <<<"$now" || grep -Eiq "screen recording|accessibility" <<<"$now"; then
        echo "Expected $1 with both permissions, got: $now"; exit 1
    fi
}
open --env REMOTEAPP_UPDATE_URL=http://127.0.0.1:8899/latest.json "$app"
wait_for 0.0.1

# A changed manifest must be refused.
cp "$work/files/latest.json" "$work/good.json"
sed -i '' 's/0\.0\.2/0.0.3/g' "$work/files/latest.json"
answer=$("$cli" update 2>&1 || true); echo "$answer"
grep -q 'not signed by RemoteApp' <<<"$answer"
cp "$work/good.json" "$work/files/latest.json"

"$cli" update
wait_for 0.0.2
codesign --verify --deep --strict "$app"
echo "PASS: updated from 0.0.1 to 0.0.2 and kept both permissions"

# Nobody touches this Mac, so the old version has to update itself, with its window open and without one.
cat > "$work/window.swift" <<'EOF'
import CoreGraphics
let all = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
let open = all.contains { window in
    window["kCGWindowOwnerName"] as? String == "RemoteApp" && window["kCGWindowLayer"] as? Int == 0
        && ((window["kCGWindowBounds"] as? [String: Double])?["Width"] ?? 0) >= 500
}
print(open ? "open" : "closed")
EOF
for window in open closed; do
    pkill -x RemoteApp || true
    while pgrep -x RemoteApp > /dev/null; do sleep 0.5; done
    defaults delete com.mjgroup.remoteapp AutoUpdateTried 2>/dev/null || true
    rm -rf "$app"; ditto "$work/0.0.1/RemoteApp.app" "$app"
    arguments=(); [ "$window" = open ] || arguments=(--args --headless)
    open --env REMOTEAPP_UPDATE_URL=http://127.0.0.1:8899/latest.json "$app" ${arguments[@]+"${arguments[@]}"}
    wait_for 0.0.1
    sleep 5
    before=$(swift "$work/window.swift")
    [ "$before" = "$window" ] || { echo "The window should be $window before the update, but it is $before"; exit 1; }
    for _ in $(seq 40); do grep -Eq "^Version: +0\.0\.2" <<<"$(status)" && break; sleep 5; done
    wait_for 0.0.2
    sleep 5
    after=$(swift "$work/window.swift")
    [ "$after" = "$window" ] || { echo "The window should be $window after the update, but it is $after"; exit 1; }
    echo "PASS: updated by itself, window $window"
done
