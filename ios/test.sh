#!/bin/bash
# Uses the app in the simulator against a computer that runs RemoteApp. Pictures go to the second folder.
# ios/test.sh <link of the code> <folder for pictures>
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p "$2"
pictures=$(cd "$2" && pwd)
# The newest system that is installed, and its first iPhone.
phone=$(xcrun simctl list devices available -j | python3 -c '
import json, re, sys
found = [([int(n) for n in re.findall(r"\d+", system)], [d["udid"] for d in devices if d["name"].startswith("iPhone")])
         for system, devices in json.load(sys.stdin)["devices"].items() if ".iOS-" in system]
print(max(item for item in found if item[1])[1][0])')
xcrun simctl list devices | grep "$phone"
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false
TEST_RUNNER_LINK=$1 TEST_RUNNER_PICTURES=$pictures xcodebuild test -project RemoteApp.xcodeproj -scheme RemoteApp \
    -destination "id=$phone" -derivedDataPath build -parallel-testing-enabled NO CODE_SIGN_IDENTITY=- 
