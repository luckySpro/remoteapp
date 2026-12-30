#!/bin/zsh -f
# Finder may start Terminal without the Node path used by the development shell.
cd -- "${0:A:h}" || exit 1
unset NODE_OPTIONS NODE_PATH
path+=("$HOME/.nvm/versions/node/v22.15.0/bin" /opt/homebrew/bin /usr/local/bin)

if ! command -v node >/dev/null || ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 15) ? 0 : 1)'; then
  print -u2 'AgentLive 需要 Node.js 22.15.0 或更高版本。请检查终端中的 node -v。'
  exit 1
fi
if [[ ! -f build/server.js || ! -f dist/index.html || ! -d node_modules ]]; then
  print -u2 '未找到完整程序。请在 AgentLive 项目目录完成 npm ci 和 npm run build 后再启动。'
  exit 1
fi

print 'AgentLive · 请保留这个终端窗口，关闭浏览器不影响运行。任务完成后按 Ctrl+C 停止。'
exec node build/server.js --open
