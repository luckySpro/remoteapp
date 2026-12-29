#!/bin/bash
# Installs the remote unlock helper, replaces the app with a newer build, locks the screen and types the
# password from a browser. For throwaway Mac runners only: it changes the password of this user.
set -euo pipefail
work="$RUNNER_TEMP/unlock"
app="$HOME/Applications/RemoteApp.app"
mkdir -p "$work" "$HOME/Applications"

# macOS asks for the old password of a user with a secure token, so start this one's record afresh.
password="Remote-$RANDOM-app"
sudo dscl . -delete "/Users/$USER" AuthenticationAuthority
sudo dscl . -delete "/Users/$USER" ShadowHashData || true
sudo dscl . -passwd "/Users/$USER" "$password"
dscl . -authonly "$USER" "$password"
echo "test password set"

HOME="$work" NO_BROWSER=1 PATH=/usr/bin:/bin ./scripts/create-signing-key.sh
key="$work/Documents/RemoteApp-signing-key.txt"
SIGN_IDENTITY=$(./macos/import-signing-key.sh "$key")
export SIGN_IDENTITY
plist=macos/Packaging/Info.plist
for version in 0.0.1 0.0.2; do
    /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $version" "$plist"
    ./macos/build.sh > "$work/build.log" 2>&1 || { grep -A3 "error:" "$work/build.log" || tail -40 "$work/build.log"; exit 1; }
    ditto macos/.build/RemoteApp.app "$work/$version/RemoteApp.app"
done

# Permissions as macOS stores them for a user: tied to the signature of the app.
codesign -d -r- "$work/0.0.1/RemoteApp.app" 2>/dev/null | sed 's/^designated => //' > "$work/requirement"
csreq -r "$work/requirement" -b "$work/csreq"
for service in kTCCServiceScreenCapture kTCCServiceAccessibility; do
    sudo sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" "INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, flags, csreq) VALUES ('$service', 'com.mjgroup.remoteapp', 0, 2, 4, 1, 0, X'$(xxd -p "$work/csreq" | tr -d '\n')');"
done

# The helper comes from 0.0.1 and the app that uses it is 0.0.2, as after an update.
ditto "$work/0.0.1/RemoteApp.app" "$app"
"$app/Contents/MacOS/RemoteApp" --print-unlock-install > "$work/install.sh"
sudo sh "$work/install.sh"
rm -rf "$app"
ditto "$work/0.0.2/RemoteApp.app" "$app"
sudo launchctl print system/com.mjgroup.remoteapp.unlock | grep -E "state|pid|last exit|LWCR" || true

npm install --prefix "$RUNNER_TEMP/smoke" --no-save playwright@1.56.1 > /dev/null
UNLOCK_PASSWORD="$password" NODE_PATH="$RUNNER_TEMP/smoke/node_modules" node tests/smoke/mac_unlock.cjs "$app" || {
    sudo log show --last 5m --style compact --predicate 'eventMessage CONTAINS[c] "remoteapp" AND (process == "tccd" OR process == "RemoteApp" OR process == "launchd")' | tail -40
    exit 1
}
