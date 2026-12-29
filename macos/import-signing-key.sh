#!/bin/bash
# Imports the key and certificate from scripts/create-signing-key.sh into a temporary keychain
# and prints the identity for codesign. For build machines only.
set -euo pipefail
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
# Homebrew OpenSSL writes a PKCS#12 format that the keychain cannot read.
password=$(openssl rand -hex 16)
keychain="${RUNNER_TEMP:?}/remoteapp-signing.keychain-db"
/usr/bin/openssl pkcs12 -export -in "$1" -inkey "$1" -out "$dir/id.p12" -passout "pass:$password" -name "RemoteApp Release"
{
    security create-keychain -p "$password" "$keychain"
    security set-keychain-settings -lut 21600 "$keychain"
    security unlock-keychain -p "$password" "$keychain"
    security import "$dir/id.p12" -k "$keychain" -P "$password" -T /usr/bin/codesign
    security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain"
    security list-keychains -d user -s "$keychain" $(security list-keychains -d user | tr -d '"')
    security find-identity -p codesigning "$keychain"
} >&2
openssl x509 -in "$1" -noout -fingerprint -sha1 | sed 's/.*=//; s/://g'
