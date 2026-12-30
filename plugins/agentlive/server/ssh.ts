import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import dns from 'node:dns/promises'
import { readFileSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { gzipSync } from 'node:zlib'
import { agents, isWindowsPath, MAX_BYTES, sshNotices, type AgentId, type Attachment, type ClaudePlanUsage, type LoginStatus, type Remote, type SSHHost, type UsageLogin } from '../shared.js'
import { parseHostSessions, parseProjects, parseSessions, scanCommand, scanScript, windowsScanCommand, windowsScanScript } from './discovery.js'
import { storedPath, type Folders } from './files.js'
import { PublicError } from './provider.js'
import { privateIP, tailIP, unixPath, type Transfer } from './remote.js'
import { queryPlanUsage } from './usage.js'

export type StartSSH = (args: string[], signal: AbortSignal) => ChildProcessWithoutNullStreams
// A portable Windows folder can contain arbitrary accompanying files. Never load an adjacent ssh.exe.
const sshClient = process.platform === 'win32'
  ? win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')
  : 'ssh'
const startSSH: StartSSH = (args, signal) =>
  spawn(sshClient, args, {
    signal,
    windowsHide: true,
    stdio: 'pipe',
    shell: false,
  })

// OpenSSH sends one string to the login shell even with shell:false locally.
// Variable values are quoted positional arguments to fixed scripts, never snippets of code.
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'"
// OpenSSH on Windows starts cmd.exe or PowerShell, which read quotes and variables differently. Both pass this
// line on unchanged: the script and its values travel as base64, and Git runs them with the Bash it comes with.
// `bash <(…)` keeps stdin free for the data channel.
const gitBash = (script: string, params: string[]) => {
  const source = 'unset GIT_PREFIX GIT_DIR GIT_WORK_TREE GIT_CONFIG_PARAMETERS\nset -- ' + params.map(quote).join(' ') + '\n' + script
  const cmd = `git -c "alias.agentlive=!bash -c 'bash <(echo ${gzipSync(source).toString('base64')}|base64 -d|gzip -dc)'" agentlive`
  if (cmd.length > 8000) throw new PublicError('发给 Windows 电脑的命令过长。') // cmd.exe reads 8191 characters.
  return cmd
}
const account = `
set -eu
unset CDPATH
home=$(cd -P "$HOME" && pwd -P) || exit 43
`
const enter = account + `
enter_project() {
  cd -P "$1" 2>/dev/null && [ "$(pwd -P)" = "$1" ] && [ "$1" != "$home" ]
}
enter_project "$1" || exit 41
shift
`
const findCli = (terminal: boolean) => `
user_cli="$home/.local/bin/claude"
cli=$(command -v claude) || cli="$user_cli"
${terminal ? 'if [ -f "$user_cli" ] && [ -x "$user_cli" ]; then cli="$user_cli"; fi' : ''}
case "$cli" in /*) [ -f "$cli" ] && [ -x "$cli" ] || exit 42 ;; *) exit 42 ;; esac
`
// Explicit opt-in only. Start the account's shell at home, not inside the project.
// Keep startup banners and prompts off the SDK's bidirectional JSON channel.
const terminalShell = `
case "$SHELL" in /bin/zsh|/usr/bin/zsh|/bin/bash|/usr/bin/bash) ;; *) exit 45 ;; esac
cd -P "$HOME" || exit 43
exec "$SHELL" -lic 'exec /bin/sh -c "$@" <&3 >&4 3<&- 4>&-' agentlive "$@" 3<&0 4>&1 </dev/null >/dev/null 2>&1
`
// Fixed commands only. Package managers often install where a non-interactive SSH shell does not look.
const findAgent = `
for dir in "$home/.local/bin" /opt/homebrew/bin /usr/local/bin "$home/.npm-global/bin" "$home/AppData/Roaming/npm" "$home/AppData/Local/Microsoft/WinGet/Links" "$home/.opencode/bin" "$home/.bun/bin" "$home"/.nvm/versions/node/*/bin; do
  [ ! -d "$dir" ] || PATH="$PATH:$dir"
done
export PATH
has() { command -v "$1" >/dev/null 2>&1; }
`
const startAgent: Record<Exclude<AgentId, 'claude'>, string> = {
  codex: 'has codex-acp || exit 50\nNO_BROWSER=1 INITIAL_AGENT_MODE=read-only exec codex-acp',
  // Google moved personal accounts from Gemini CLI to Antigravity CLI. Gemini CLI still serves paid API keys.
  gemini: 'if has agy; then exec agy acp; fi\nhas gemini || exit 50\nexec gemini --acp',
  copilot: 'has copilot || exit 50\nexec copilot --acp --stdio',
  // OpenCode allows everything unless told to ask.
  opencode: `has opencode || exit 50\nOPENCODE_PERMISSION='{"edit":"ask","bash":"ask","webfetch":"ask","websearch":"ask","task":"ask","external_directory":"ask"}' exec opencode acp`,
  qwen: 'has qwen || exit 50\nexec qwen --acp',
}
const startClaude = 'exec "$cli" "$@"'
// Keep account output and the SDK's stdin out of the status check.
const authStatus = `
status=0
"$cli" --safe-mode --setting-sources user auth status </dev/null >/dev/null 2>&1 || status=$?
`
const usageHome = 'cd -P "$home" || exit 43\n'
const usageCommand = usageHome + startClaude
// Check the saved login in the same shell as get_usage, after shell startup.
const savedUsageCommand = usageHome + 'unset CLAUDE_CODE_OAUTH_TOKEN\n' + authStatus + `
case "$status" in
  0) ;;
  1) exit 48 ;;
  *) exit 49 ;;
esac
` + startClaude
const init = `
umask 077
cd -P "$HOME" || exit 43
for dir in .agentlive transfers "$1"; do
  [ ! -L "$dir" ] || exit 43
  mkdir -p "$dir" || exit 43
  cd -P "$dir" || exit 43
done
for dir in in out; do
  [ ! -L "$dir" ] || exit 43
  mkdir -p "$dir" || exit 43
done
pwd -P
`
// The local allow-list is not a filesystem check. Inspect the remote parent chain too,
// including dangling links and hard-linked regular files. Recheck after approval.
const check = `
safe() {
  case "$1" in /*) ;; *) return 1 ;; esac
  p="$1"
  while [ -n "$p" ]; do
    [ ! -L "$p" ] || return 1
    p=\${p%/*}
  done
  if [ "$2" = Glob ]; then [ -d "$1" ]; return; fi
  if [ "$2" = Write ] && [ ! -e "$1" ]; then return 0; fi
  [ -f "$1" ] && [ "$(find "$1" -prune -type f -links 1 -print)" = "$1" ]
}
`

// Return a failed path only from the controller's explicit verification step.
const preflight = `
while IFS= read -r dir; do
  if ! enter_project "$dir"; then printf 'invalid:%s' "$dir"; exit 0; fi
done
printf agentlive
`
// Discard all account output remotely. Report only the exit code and which CLI was selected.
const loginStatus = authStatus + `
if [ "$cli" = "$user_cli" ]; then install=home; else install=path; fi
printf 'auth:%s:%s' "$status" "$install"
`
const failure = (code: number | null, verifying?: string) => {
  if (code === 41 && verifying) return new PublicError('远端项目不可访问，请检查真实目录：' + verifying)
  if (code === 41)
    return new PublicError('远端项目不可访问，请确认目录仍存在、可进入，且不是家目录或符号链接。')
  if (code === 42)
    return new PublicError(
      '远端找不到 claude。请检查非交互 SSH 的 PATH，或确认 ~/.local/bin/claude 存在且可执行。',
    )
  if (code === 43) return new PublicError('远端会话文件目录不可用，请检查目录和写入权限。')
  if (code === 44) return new PublicError('远端文件路径不安全或文件已不可用。')
  if (code === 45) return new PublicError('终端环境需要远端账号使用系统自带的 Zsh 或 Bash。')
  if (code === 46) return new PublicError('扫描需要远端提供 Python 3.7+。仍可手动填写项目并新建会话。')
  if (code === 47) return new PublicError('无法访问远端 Claude 会话目录，请检查路径、权限和符号链接。')
  if (code === 255) return new PublicError(sshNotices.connection)
  return new PublicError('远端操作失败，请检查 SSH 环境和项目权限。')
}
const windowsFailure = () =>
  new PublicError('那台 Windows 电脑上的操作没有完成。请确认已安装 Git for Windows（winget install Git.Git），安装后重启过那台电脑，并且目录可以访问。')
const missingClient = () => new PublicError('控制端找不到系统 ssh 客户端。')

async function openChannel(remote: SSHHost | Remote, start: StartSSH = startSSH) {
  const project = 'project' in remote ? unixPath(remote.project) : undefined
  const windows = 'project' in remote ? isWindowsPath(remote.project) : !!remote.windows
  const host = remote.address.split('@')[1]
  const args = [
    '-F',
    'none',
    '-T',
    '-a',
    '-x',
    '-oBatchMode=yes',
    '-oStrictHostKeyChecking=yes',
    '-oUpdateHostKeys=no',
    '-oClearAllForwardings=yes',
    '-oConnectTimeout=10',
    '-oServerAliveInterval=15',
    '-oServerAliveCountMax=2',
    '-p',
    String(remote.port),
  ]
  if (!privateIP(host)) {
    // Pin the checked MagicDNS answer for the whole turn. Verify the key under its original name.
    let ip: string
    try {
      ip = (await dns.lookup(host, { family: 4 })).address
    } catch {
      throw new PublicError(sshNotices.dns)
    }
    if (!tailIP(ip)) throw new PublicError('主机名未解析到 Tailscale IPv4 地址。')
    args.push(
      '-oHostName=' + ip,
      '-oHostKeyAlias=' + (remote.port === 22 ? host : '[' + host + ']:' + remote.port),
    )
  }
  const launch = (script: string, params: string[], signal: AbortSignal, agent = false) => {
    signal.throwIfAborted()
    const usage = script === usageCommand || script === savedUsageCommand
    const scan = script === scanCommand || script === windowsScanCommand
    if (project === undefined && !scan && !usage)
      throw new PublicError('请先选择远端项目。')
    const claude = script === startClaude || script === loginStatus || usage
    const terminal = (claude || agent || scan) && !!remote.terminal && !windows
    const resolve = agent ? findAgent : claude || script === preflight ? findCli(terminal) : ''
    const source = (project !== undefined ? enter : usage ? account : 'set -eu\n') + resolve + script
    const values = [...(project !== undefined ? [project] : []), ...params]
    const cmd = windows
      ? gitBash(source, values)
      : ['/bin/sh', '-c', ...(terminal ? [terminalShell, 'agentlive'] : []), source, 'agentlive', ...values].map(quote).join(' ')
    const child = start([...args, '--', remote.address, cmd], signal)
    child.stderr.resume()
    return child
  }

  function run(
    script: string,
    params: string[],
    signal?: AbortSignal,
    input?: Buffer | string,
    limit = 8192,
  ) {
    const timeout = AbortSignal.timeout(Buffer.isBuffer(input) || limit === MAX_BYTES ? 120000 : 20000)
    const child = launch(script, params, signal ? AbortSignal.any([timeout, signal]) : timeout)
    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = []
      let size = 0
      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > limit) {
          child.kill()
          reject(new PublicError('远端响应超过大小限制。'))
        } else chunks.push(chunk)
      })
      // A command may exit before it reads all input. Its exit code and output decide, not a closed pipe:
      // uploads compare the size remotely, and every response is parsed strictly.
      child.stdin.on('error', () => {})
      child.on('error', (err: NodeJS.ErrnoException) => {
        if (signal?.aborted) reject(signal.reason)
        else if (timeout.aborted) reject(new PublicError(sshNotices.timeout))
        else reject(err.code === 'ENOENT' ? missingClient() : failure(null))
      })
      child.on('close', (code) => {
        if (code !== 0)
          reject(windows && !(code && (code === 255 || (code > 40 && code < 48))) ? windowsFailure() : failure(code, script === preflight ? project : undefined))
        else resolve(Buffer.concat(chunks))
      })
      child.stdin.end(input)
    })
  }
  const scan = (kind: string, path = '', selected = '', limit = 2 * 1024 ** 2) =>
    windows
      ? run(windowsScanCommand, [kind, path, selected], undefined, Buffer.from(windowsScanScript, 'utf16le').toString('base64'), limit)
      : run(scanCommand, [kind, path, selected], undefined, scanScript, limit)

  return { run, launch, scan }
}

export async function scanProjects(host: SSHHost, start?: StartSSH) {
  const { scan } = await openChannel(host, start)
  return parseProjects(await scan('projects'))
}

export async function scanHostSessions(host: SSHHost, start?: StartSSH) {
  const { scan } = await openChannel(host, start)
  return parseHostSessions(await scan('sessions'))
}

export async function readRemoteUsage(host: SSHHost, signal: AbortSignal, login: UsageLogin, start?: StartSSH): Promise<ClaudePlanUsage> {
  const { launch } = await openChannel(host, start)
  const timeout = AbortSignal.timeout(20000)
  const active = AbortSignal.any([signal, timeout])
  active.throwIfAborted()
  let sshError: PublicError | undefined
  let noSavedLogin = false
  try {
    return await queryPlanUsage(({ args, signal: sdk }) => {
      const child = launch(login === 'saved' ? savedUsageCommand : usageCommand, args, AbortSignal.any([active, sdk]))
      child.once('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') sshError = missingClient()
      })
      child.once('exit', (code) => {
        if (login === 'saved' && code === 48) noSavedLogin = true
        if (login === 'saved' && code === 49)
          sshError = new PublicError('无法确认已保存的登录状态，请检查远端 Claude Code 的 auth status 命令。', 502)
        if (code === 42 || code === 43 || code === 45 || code === 255) sshError = failure(code)
      })
      return child
    })
  } catch (error) {
    signal.throwIfAborted()
    if (timeout.aborted) throw new PublicError('查询 Claude 用量超时，请检查 SSH 和远端网络。', 504)
    if (sshError) throw sshError
    if (noSavedLogin) return { windows: [], unavailable: 'noSavedLogin' }
    if (error instanceof PublicError) throw error
    throw new PublicError('无法查询用量，请检查 SSH、远端 Claude Code 版本和登录状态，或在远端查看 /usage。', 502)
  }
}

export async function scanSessions(remote: Remote, selected = '', start?: StartSSH) {
  const { scan } = await openChannel(remote, start)
  return parseSessions(await scan('sessions', remote.project, selected, 384 * 1024))
}

export async function openRemote(remote: Remote, start?: StartSSH) {
  const { run, launch } = await openChannel(remote, start)
  return {
    async checkLogin(): Promise<LoginStatus> {
      const result = (await run(loginStatus, [])).toString()
      const match = /^auth:([01]):(home|path)$/.exec(result)
      if (match) return { loggedIn: match[1] === '0', userInstall: match[2] === 'home' }
      throw new PublicError(
        '无法确认 Claude 登录状态。请检查远端 CLI 是否支持 auth status，以及 SSH 是否有额外输出。',
      )
    },
    async verify(additional: string[] = []) {
      // Check all new directories for one host in one SSH connection. Paths cannot contain newlines.
      const result = (
        await run(preflight, [], undefined, additional.map((path) => unixPath(path) + '\n').join(''))
      ).toString()
      const invalid = result.startsWith('invalid:') && additional.find((path) => unixPath(path) === result.slice(8))
      if (invalid) throw new PublicError('远端项目不可访问，请检查真实目录：' + invalid)
      if (result !== 'agentlive') throw new PublicError('远端登录脚本输出了额外内容，无法使用 SSH 数据通道。')
    },
    async prepare(local: Folders, files: Attachment[], signal: AbortSignal) {
      const root = (await run(init, [local.id], signal)).toString().replace(/\n$/, '')
      if (
        !root.startsWith('/') ||
        /[\x00-\x1f]/.test(root) ||
        !root.endsWith('/.agentlive/transfers/' + local.id)
      )
        throw new PublicError('远端返回了无效的会话目录。')
      const dirs: Transfer = { input: posix.join(root, 'in'), output: posix.join(root, 'out') }
      const paths: string[] = []
      for (const file of files) {
        const src = storedPath(local, file, true)
        const bytes = readFileSync(src)
        if (bytes.length !== file.size || bytes.length > MAX_BYTES) throw new PublicError('本机附件已变更。')
        const dir = posix.join(dirs.input, file.id)
        const path = posix.join(dir, file.name)
        await run(
          check +
            `
          umask 077
          safe "$1" Glob || exit 43
          mkdir "$2" || exit 43
          set -C
          cat > "$3" || exit 43
          [ "$(wc -c < "$3")" -eq "$4" ] || exit 43
        `,
          [dirs.input, dir, path, String(bytes.length)],
          signal,
          bytes,
        )
        paths.push(path)
      }
      return { dirs, paths }
    },
    async allowed(path: string, tool: string, signal: AbortSignal) {
      const result = await run(
        check + 'if safe "$1" "$2"; then printf yes; else printf no; fi',
        [path, tool],
        signal,
      )
      return result.toString() === 'yes'
    },
    async filterFiles(paths: string[], signal: AbortSignal) {
      if (!paths.length) return new Set<string>()
      const input = paths.join('\n') + '\n'
      const output = await run(
        check + 'while IFS= read -r f; do if safe "$f" Read; then printf "%s\\n" "$f"; fi; done',
        [],
        signal,
        input,
        Buffer.byteLength(input),
      )
      return new Set(output.toString().split('\n').filter(Boolean))
    },
    async download(path: string, signal: AbortSignal) {
      return run(
        check + 'safe "$1" Read || exit 44; head -c "$2" "$1"',
        [path, String(MAX_BYTES + 1)],
        signal,
        undefined,
        MAX_BYTES,
      )
    },
    agent(id: Exclude<AgentId, 'claude'>, signal: AbortSignal) {
      return launch(startAgent[id], [], signal, true)
    },
    agentFailure(id: AgentId, code: number | null) {
      const { name, install } = agents[id]
      if (code === 50) return new PublicError(`那台电脑上没有找到 ${name}。请在它的终端运行：${install}`)
      return code === 41 || code === 43 || code === 45 || code === 255 ? failure(code) : undefined
    },
    claude(argv: string[], signal: AbortSignal) {
      return launch(startClaude, argv, signal)
    },
  }
}

export async function verifyRemote(remote: Remote, additional: string[] = []) {
  const ssh = await openRemote(remote)
  await ssh.verify(additional)
}

export async function checkRemoteLogin(remote: Remote) {
  const ssh = await openRemote(remote)
  return ssh.checkLogin()
}
