#!/bin/bash
# Builds the packages for all systems: package.sh <output folder>
set -euo pipefail
cd "$(dirname "$0")"
version=$(cat VERSION)
mkdir -p "${1:?output folder}"
out=$(cd "$1" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/RemoteAppMount"
# Every module in the program with its license text.
go list -tags cmount -deps -f '{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}' . | sort -u | while read -r path v dir; do
  printf '== %s %s\n' "$path" "$v"
  find "$dir" -maxdepth 1 -type f \( -iname 'licen[cs]e*' -o -iname 'copying*' -o -iname 'notice*' \) -exec cat {} +
  echo
done > "$work/RemoteAppMount/THIRD-PARTY-NOTICES.txt"
cp ../../LICENSE "$work/RemoteAppMount/LICENSE"
for target in darwin/arm64/macOS-arm64.zip windows/amd64/Win-x64.zip linux/amd64/Linux-x64.tar.gz linux/arm64/Linux-arm64.tar.gz; do
  IFS=/ read -r os arch name <<< "$target"
  exe=remoteapp-mount; [ "$os" = windows ] && exe=remoteapp-mount.exe
  rm -f "$work"/RemoteAppMount/remoteapp-mount*
  GOOS=$os GOARCH=$arch CGO_ENABLED=0 go build -tags cmount -trimpath -ldflags "-s -w -X main.version=$version" -o "$work/RemoteAppMount/$exe" .
  file="RemoteAppMount-$name"
  rm -f "$out/$file"
  case $name in
    *.zip) (cd "$work" && zip -qrX "$out/$file" RemoteAppMount) ;;
    *) tar -C "$work" --owner=0 --group=0 -czf "$out/$file" RemoteAppMount ;;
  esac
  (cd "$out" && sha256sum "$file" > "$file.sha256" && ls -l "$file")
done
