#!/bin/bash
# Creates the pre-release from the packages in a folder, or adds packages that finished later.
set -euo pipefail
version=$1
notes=$PWD/docs/releases/v$version.md
cd "$2"
sha256sum remoteapp-* > SHA256SUMS
{
    cat "$notes"
    printf '\n## 文件大小\n\n| 文件 | 下载 | 安装后 |\n| --- | --- | --- |\n'
    for file in remoteapp-*; do
        for sizes in *.installed; do
            [[ "$file" == *"${sizes%.installed}"* ]] || continue
            awk -v f="$file" -v d="$(stat -c %s "$file")" -v i="$(tr -dc 0-9 < "$sizes")" \
                'BEGIN { printf "| %s | %.2f MB | %.2f MB |\n", f, d / 1e6, i / 1e6 }'
        done
    done
    ls remoteapp-*macos* >/dev/null 2>&1 || printf '\nmacOS 安装包还在编译，完成后会自动加到这里。\n'
} > notes.md
cat notes.md
if gh release view "v$version" >/dev/null 2>&1; then
    gh release upload "v$version" remoteapp-* SHA256SUMS --clobber
    gh release edit "v$version" --notes-file notes.md
else
    gh release create "v$version" remoteapp-* SHA256SUMS --prerelease --target "$GITHUB_SHA" \
        --title "remoteapp $version（测试版）" --notes-file notes.md
fi
