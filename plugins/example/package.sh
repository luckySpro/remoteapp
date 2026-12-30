#!/bin/bash
# Builds the packages for all systems and the entry to submit. Needs Go, jq, zip and GNU tools (Linux).
# package.sh <output folder> <version> <port of your own> <address the packages will be downloaded from>
set -euo pipefail
cd "$(dirname "$0")"
id=$(sed -n 's/^\tid *= "\(.*\)"/\1/p' main.go)
version=${2:?version} port=${3:?port} base=${4:?address}
mkdir -p "${1:?output folder}"
out=$(cd "$1" && pwd)
work=$(mktemp -d)
trap 'rm -rf "${work:?}"' EXIT
platforms='{}'
for target in darwin/arm64/macos-arm64.zip windows/amd64/windows-x64.zip linux/amd64/linux-x64.tar.gz linux/arm64/linux-arm64.tar.gz; do
  IFS=/ read -r os arch name <<< "$target"
  exe=$id
  if [ "$os" = windows ]; then exe=$id.exe; fi
  folder=$work/$os-$arch
  mkdir -p "$folder/$id"
  cp LICENSE "$folder/$id/"
  GOOS=$os GOARCH=$arch CGO_ENABLED=0 go build -trimpath -ldflags '-s -w' -o "$folder/$id/$exe" .
  file="$id-$version-$name"
  case $name in
    *.zip) (cd "$folder" && zip -qrX "$work/$file" "$id") ;;
    *) tar -C "$folder" --owner=0 --group=0 -czf "$work/$file" "$id" ;;
  esac
  mv -f "$work/$file" "$out/$file"
  platforms=$(jq --arg p "${name%%.*}" --arg url "$base/$file" --arg sha "$(sha256sum "$out/$file" | cut -d' ' -f1)" \
    --argjson size "$(stat -c %s "$out/$file")" --arg exe "$id/$exe" --arg port "$port" \
    '.[$p] = {url: $url, sha256: $sha, size: $size, run: [$exe, "--port", $port]}' <<< "$platforms")
done
# The words in entry.json are written by hand once. Then only version and platforms change.
jq --arg id "$id" --arg version "$version" --argjson port "$port" --argjson platforms "$platforms" \
  '.id = $id | .version = $version | .port = $port | .platforms = $platforms' entry.json > "$out/$id.json"
echo "$out/$id.json"
