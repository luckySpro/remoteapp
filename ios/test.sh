#!/bin/bash
# Uses the app in the simulator against a computer that runs RemoteApp. Pictures go to the second folder.
# ios/test.sh <link of the code> <folder for pictures> [names of tests, for example testConnect]
set -euo pipefail
mkdir -p "$2"
only=()
for name in "${@:3}"; do only+=("-only-testing:RemoteAppTests/PhoneTests/$name"); done
pictures=$(cd "$2" && pwd)
cd "$(dirname "$0")"
# The newest system that is installed, and its first ordinary iPhone.
phone=$(xcrun simctl list devices available -j | python3 -c '
import json, re, sys
found = [([int(n) for n in re.findall(r"\d+", system)], [d["udid"] for d in devices if re.fullmatch(r"iPhone \d+( Pro)?", d["name"])])
         for system, devices in json.load(sys.stdin)["devices"].items() if ".iOS-" in system]
print(max(item for item in found if item[1])[1][0])')
xcrun simctl list devices | grep "$phone"
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false
run=(-project RemoteApp.xcodeproj -scheme RemoteApp -destination "id=$phone" -derivedDataPath build CODE_SIGN_IDENTITY=-)
xcodebuild build-for-testing -quiet "${run[@]}"
# The first start of a new simulator takes minutes, longer than the test waits for it. The first start of the app is slow too.
xcrun simctl bootstatus "$phone" -b
xcrun simctl install "$phone" build/Build/Products/Debug-iphonesimulator/RemoteApp.app
xcrun simctl launch "$phone" com.mjgroup.remoteapp
sleep 20
xcrun simctl terminate "$phone" com.mjgroup.remoteapp || true
# A new simulator is busy with its own work for a while.
for _ in {1..36}; do
    load=$(sysctl -n vm.loadavg | awk '{ print int($2) }')
    (( load < 2 * $(sysctl -n hw.ncpu) )) && break
    sleep 5
done
echo "Load: $(sysctl -n vm.loadavg)"
# Takes the pictures that the test asks for.
while sleep 0.2; do
    for wish in "$pictures"/*.wish; do
        [[ -e $wish ]] || continue
        xcrun simctl io "$phone" screenshot "${wish%.wish}.png" >/dev/null 2>&1 || true
        rm -f "$wish"
    done
done &
camera=$!
trap 'kill $camera' EXIT
TEST_RUNNER_LINK=$1 TEST_RUNNER_PICTURES=$pictures xcodebuild test-without-building "${run[@]}" ${only[@]+"${only[@]}"} -parallel-testing-enabled NO || failed=1
cat "$(xcrun simctl get_app_container "$phone" com.mjgroup.remoteapp data)/Library/Caches/log.txt" || true
if [[ -n ${failed:-} ]]; then
    xcrun simctl spawn "$phone" log show --last 6m --style compact \
        --predicate 'process == "RemoteApp" OR process BEGINSWITH "com.apple.WebKit"' > "$pictures/webkit.log" || true
    grep -iE 'provisional|unresponsive|didFinishLaunching|https.?(first|only|upgrade)|local network' "$pictures/webkit.log" | cut -c1-300 | tail -40 || true
fi
[[ -z ${failed:-} ]]
