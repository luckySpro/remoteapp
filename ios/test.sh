#!/bin/bash
# Uses the app in the simulator against a computer that runs RemoteApp. Pictures go to the second folder.
# ios/test.sh <link of the code> <folder for pictures>
set -euo pipefail
mkdir -p "$2"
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
# The first start of a new simulator takes minutes, longer than the test waits for it.
xcrun simctl bootstatus "$phone" -b
TEST_RUNNER_LINK=$1 TEST_RUNNER_PICTURES=$pictures xcodebuild test -project RemoteApp.xcodeproj -scheme RemoteApp \
    -destination "id=$phone" -derivedDataPath build -parallel-testing-enabled NO CODE_SIGN_IDENTITY=-
