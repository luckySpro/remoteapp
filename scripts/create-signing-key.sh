#!/bin/bash
# Run once on your own computer. Creates the key that signs RemoteApp updates, copies it to the
# clipboard and opens the GitHub page where it is stored. Nobody else needs to see this key.
set -euo pipefail
file="$HOME/Documents/RemoteApp-signing-key.txt"
if [[ -s "$file" ]]; then
    echo "已经有密钥，继续使用：$file"
else
    dir=$(mktemp -d)
    trap 'rm -rf "$dir"' EXIT
    cat > "$dir/config" <<'CONFIG'
[req]
distinguished_name = name
x509_extensions = usage
prompt = no
[name]
CN = RemoteApp Release
O = M&J Group
[usage]
basicConstraints = critical, CA:false
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
CONFIG
    umask 077
    openssl req -x509 -newkey rsa:3072 -nodes -sha256 -days 9125 -config "$dir/config" \
        -keyout "$dir/key" -out "$dir/cert" 2>/dev/null
    mkdir -p "$HOME/Documents"
    cat "$dir/key" "$dir/cert" > "$file"
    echo "密钥已保存：$file"
fi
echo "请备份这个文件，不要发给别人。丢失后，已安装的 RemoteApp 无法再自动更新。"
if [[ -z "${NO_BROWSER:-}" ]] && command -v pbcopy >/dev/null; then
    pbcopy < "$file"
    open "https://github.com/luckySpro/remoteapp/settings/secrets/actions/new"
    echo "密钥已复制。在打开的网页里，Name 填 REMOTEAPP_SIGNING_KEY，Secret 里粘贴，再点 Add secret。"
fi
