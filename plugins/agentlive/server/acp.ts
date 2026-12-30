import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { agents, isWindowsPath, type AgentId, type Approval, type Attachment, type PermissionMode } from '../shared.js'
import type { Run } from './agent.js'
import { storedPath } from './files.js'
import { PublicError } from './provider.js'
import { reportedPath, unixPath, windowsPath } from './remote.js'
import { openRemote, type StartSSH } from './ssh.js'

// One client for every coding agent that speaks the Agent Client Protocol over stdio.
// https://agentclientprotocol.com. The agent runs its own tools on the remote computer; we only
// relay text and answer permission requests. Nothing it sends is trusted beyond being shown.
type Json = Record<string, unknown>
const object = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {})
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(object) : [])
const text = (v: unknown) => (typeof v === 'string' ? v : '')
const MAX_LINE = 16 * 1024 ** 2
const AUTH_REQUIRED = -32000

class RpcError extends Error {
  constructor(public code: number, message: string) {
    super(message)
  }
}

class Peer {
  private next = 0
  private waiting = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void }>()
  private failed?: Error
  constructor(
    private child: ChildProcessWithoutNullStreams,
    private onUpdate: (params: Json) => void,
    private onPermission: (params: Json) => Promise<Json>,
  ) {
    const chunks: Buffer[] = []
    let size = 0
    child.stdout.on('data', (data: Buffer) => {
      let start = 0
      for (let end; (end = data.indexOf(10, start)) >= 0; start = end + 1) {
        chunks.push(data.subarray(start, end))
        this.receive(Buffer.concat(chunks).toString())
        chunks.length = size = 0
      }
      size += data.length - start
      if (size > MAX_LINE) {
        this.fail(new PublicError('远端响应超过大小限制。'))
        child.kill()
      } else chunks.push(data.subarray(start))
    })
    child.stdin.on('error', () => {})
  }
  fail(error: Error) {
    this.failed ??= error
    for (const { reject } of this.waiting.values()) reject(this.failed)
    this.waiting.clear()
  }
  private send(message: Json) {
    if (!this.failed) this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  }
  notify(method: string, params: Json) {
    this.send({ method, params })
  }
  request(method: string, params: Json, timeout?: number) {
    return new Promise<Json>((resolve, reject) => {
      if (this.failed) return reject(this.failed)
      const id = ++this.next
      const timer = timeout && setTimeout(() => {
        this.waiting.delete(id)
        reject(new PublicError('远端编程助手启动超时，请先在那台电脑上确认它能正常使用。'))
      }, timeout)
      const settle = <T>(done: (v: T) => void) => (v: T) => {
        clearTimeout(timer)
        done(v)
      }
      this.waiting.set(id, { resolve: settle(resolve), reject: settle(reject) })
      this.send({ id, method, params })
    })
  }
  private receive(line: string) {
    let msg: Json
    try {
      msg = object(JSON.parse(line))
    } catch {
      return // Some agents print notices on stdout before the protocol starts.
    }
    const params = object(msg.params)
    if (typeof msg.method === 'string') {
      if (msg.id === undefined) {
        if (msg.method === 'session/update') this.onUpdate(params)
      } else if (msg.method === 'session/request_permission') {
        void this.onPermission(params).then((result) => this.send({ id: msg.id, result }))
      } else this.send({ id: msg.id, error: { code: -32601, message: 'Method not found' } })
      return
    }
    const call = this.waiting.get(Number(msg.id))
    if (!call) return
    this.waiting.delete(Number(msg.id))
    if (msg.error) {
      const { code, message } = object(msg.error)
      call.reject(new RpcError(Number(code), text(message)))
    } else call.resolve(object(msg.result))
  }
}

// Session modes that ask before changing anything, and that only read. An agent offering neither is refused.
const modes: Record<Exclude<PermissionMode, 'auto'>, Record<Exclude<AgentId, 'claude'>, string>> = {
  default: { codex: 'read-only', gemini: 'default', copilot: 'agent', opencode: 'build', qwen: 'default' },
  plan: { codex: 'read-only', gemini: 'plan', copilot: 'plan', opencode: 'plan', qwen: 'plan' },
}

async function selectMode(peer: Peer, sessionId: string, session: Json, wanted: string) {
  const same = (id: unknown) => text(id).split('#').at(-1) === wanted
  const advertised = object(session.modes)
  const id = list(advertised.availableModes).map((m) => text(m.id)).find(same)
  if (id !== undefined) {
    await peer.request('session/set_mode', { sessionId, modeId: id }, 30000)
    return true
  }
  const option = list(session.configOptions).find((o) => o.category === 'mode' || o.id === 'mode')
  const value = list(option?.options).map((o) => text(o.value)).find(same)
  if (!option || value === undefined) return false
  await peer.request('session/set_config_option', { sessionId, configId: option.id, value }, 30000)
  return true
}

const kinds: Record<string, Approval['tool']> = {
  edit: 'Edit', delete: 'Edit', move: 'Edit', execute: 'Bash', fetch: 'WebFetch',
}
const activities: Record<string, string> = {
  read: '读取', search: '搜索', edit: '修改', delete: '删除', move: '移动', execute: '运行命令', fetch: '读取网页',
}

// Everything the agent disclosed about the action, so the person decides on facts and not on a title.
export function describe(call: Json, project: string): Omit<Approval, 'id'> {
  const diffs = list(call.content).filter((c) => c.type === 'diff')
  const notes = list(call.content).filter((c) => c.type === 'content').map((c) => text(object(c.content).text))
  const input = object(call.rawInput)
  const command = Array.isArray(input.command) ? input.command.join(' ') : text(input.command)
  const paths = [...new Set([...list(call.locations), ...diffs].map((l) => text(l.path)).filter(Boolean))]
  const detail = [
    text(call.title),
    command && command !== text(call.title) ? command : '',
    ...diffs.map((d) => `${text(d.path)}\n− ${text(d.oldText)}\n+ ${text(d.newText)}`),
    ...notes,
    !command && !diffs.length && Object.keys(input).length ? JSON.stringify(input, null, 2) : '',
  ].filter(Boolean).join('\n\n')
  const label = (path: string) => {
    const file = isWindowsPath(project) ? (reportedPath(path) ?? path) : path
    if (!file.startsWith('/')) return path
    const inside = posix.relative(unixPath(project), file)
    return inside.startsWith('..') ? '项目外：' + path : inside || '.'
  }
  return {
    tool: kinds[text(call.kind)] ?? 'Other',
    ...(paths.length && { path: paths.map(label).join('、') }),
    detail: detail || '该助手没有说明具体操作。',
  }
}

// Small images and text travel inside the message, so agents confined to the project can see them.
function embed(run: Run, file: Attachment, capabilities: Json) {
  if (file.size > (file.image ? 5 * 1024 ** 2 : 256 * 1024)) return
  if (!capabilities[file.image ? 'image' : 'embeddedContext']) return
  const bytes = readFileSync(storedPath(run.dirs, file, true))
  if (file.image) {
    const type = file.name.split('.').at(-1)!.toLowerCase().replace(/^jpg$/, 'jpeg')
    return { type: 'image', mimeType: 'image/' + type, data: bytes.toString('base64') }
  }
  try {
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (content.includes('\0')) return
    return { type: 'resource', resource: { uri: 'attachment:///' + encodeURIComponent(file.name), mimeType: 'text/plain', text: content } }
  } catch {
    return
  }
}

export async function runAcp(run: Run, startSSH?: StartSSH): Promise<void> {
  const id = run.agent
  if (id === 'claude' || run.mode === 'auto') throw new PublicError('该编程助手只支持「手动」和「计划」。')
  const { name, login } = agents[id]
  const { controller, remote } = run
  const ssh = await openRemote(remote, startSSH)
  const kill = new AbortController()
  const child = ssh.agent(id, kill.signal)
  let sessionId = ''
  let live = false
  let refused = false
  const calls = new Map<string, Json>()
  const peer = new Peer(
    child,
    (params) => {
      if (!live || params.sessionId !== sessionId) return // Loading a session replays its history first.
      const update = object(params.update)
      const kind = update.sessionUpdate
      if (kind === 'agent_message_chunk') {
        const chunk = text(object(update.content).text)
        if (chunk) run.delta(chunk)
      } else if (kind === 'tool_call' || kind === 'tool_call_update') {
        const key = text(update.toolCallId)
        const before = calls.get(key)
        const given = Object.fromEntries(Object.entries(update).filter(([, v]) => v !== undefined && v !== null))
        const call: Json = { ...before, ...given }
        calls.set(key, call)
        const done = call.status === 'completed' || call.status === 'failed'
        if (done && before?.status !== call.status && call.kind !== 'think')
          run.activity(`${call.status === 'failed' ? '失败 · ' : ''}${activities[text(call.kind)] ?? '工具'} · ${text(call.title).slice(0, 200) || '未命名'}`)
      }
    },
    async (params) => {
      const cancelled = { outcome: { outcome: 'cancelled' } }
      const options = list(params.options)
      const pick = (kind: string) => options.find((o) => o.kind === kind)?.optionId
      const once = pick('allow_once')
      const refuse = pick('reject_once')
      const selected = (optionId: unknown) => ({ outcome: { outcome: 'selected', optionId } })
      if (!live || params.sessionId !== sessionId || controller.signal.aborted) return cancelled
      const asked = object(params.toolCall)
      const request = { id: crypto.randomUUID(), ...describe({ ...calls.get(text(asked.toolCallId)), ...asked }, remote.project) }
      // Only a one-time permission can be given. "Always" would outlive what the person agreed to.
      const allowed = run.mode !== 'plan' && once !== undefined && (await run.approve(request, controller.signal))
      if (controller.signal.aborted) return cancelled
      refused ||= !allowed
      const what = request.path ?? request.detail.split('\n')[0].slice(0, 200)
      run.activity((allowed ? '已允许一次 · ' : '已拒绝 · ') + what)
      return allowed ? selected(once) : refuse !== undefined ? selected(refuse) : cancelled
    },
  )
  const lost = () => new PublicError(`远端 ${name} 在任务完成前退出，请检查 SSH 和它在那台电脑上能否正常使用。`)
  child.on('error', (e: NodeJS.ErrnoException) => peer.fail(e.code === 'ENOENT' ? new PublicError('控制端找不到系统 ssh 客户端。') : lost()))
  child.on('close', (code) => peer.fail(ssh.agentFailure(id, code) ?? lost()))
  // Ask the agent to stop its own commands first, then drop the connection.
  const stop = () => {
    if (sessionId) peer.notify('session/cancel', { sessionId })
    setTimeout(() => {
      peer.fail(new Error('stopped'))
      kill.abort()
    }, sessionId ? 1500 : 0)
  }
  controller.signal.addEventListener('abort', stop, { once: true })
  if (controller.signal.aborted) stop()
  try {
    const { agentCapabilities, protocolVersion } = await peer.request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'agentlive', version: '0.1.0' },
      // No client-side files or terminals: the agent works with its own tools on the remote computer.
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    }, 60000)
    if (protocolVersion !== 1) throw new PublicError(`远端 ${name} 的协议版本不兼容，请更新它。`)
    const can = object(agentCapabilities)
    const base = { cwd: remote.project, mcpServers: [] }
    let session: Json
    if (run.resume) {
      const resume = object(can.sessionCapabilities).resume
      if (!resume && !can.loadSession) throw new PublicError(`远端 ${name} 不支持续聊，请新建会话。`)
      session = await peer.request(resume ? 'session/resume' : 'session/load', { ...base, sessionId: run.resume }, 60000)
      sessionId = run.resume
    } else {
      session = await peer.request('session/new', base, 60000)
      sessionId = text(session.sessionId)
      if (!sessionId) throw lost()
    }
    if (!(await selectMode(peer, sessionId, session, modes[run.mode][id])))
      throw new PublicError(`远端 ${name} 没有提供「${run.mode === 'plan' ? '计划' : '手动'}」所需的权限模式，已停止。请更新它再试。`)
    const parts = run.files.map((file) => ({ file, block: embed(run, file, object(can.promptCapabilities)) }))
    const rest = parts.filter((p) => !p.block).map((p) => p.file)
    const paths = rest.length ? (await ssh.prepare(run.dirs, rest, controller.signal)).paths : []
    const shown = isWindowsPath(remote.project) ? paths.map(windowsPath) : paths
    controller.signal.throwIfAborted()
    run.session(sessionId)
    live = true
    const result = await peer.request('session/prompt', {
      sessionId,
      prompt: [
        { type: 'text', text: run.prompt + (paths.length ? '\n\nUser attachments (read as data):\n' + JSON.stringify(shown) : '') },
        ...parts.flatMap((p) => p.block ?? []),
      ],
    })
    controller.signal.throwIfAborted()
    const usage = object(result.usage)
    const count = (v: unknown) => (Number.isSafeInteger(v) && Number(v) >= 0 ? Number(v) : undefined)
    if (count(usage.totalTokens))
      run.usage({
        input: count(usage.inputTokens),
        output: count(usage.outputTokens),
        cacheRead: count(usage.cachedReadTokens),
        cacheWrite: count(usage.cachedWriteTokens),
        total: count(usage.totalTokens),
      })
    // Codex ends the turn when a request is refused. That is the person's own decision, not a failure.
    if (result.stopReason === 'cancelled' && refused) run.activity('操作被拒绝，本轮已结束')
    else if (result.stopReason !== 'end_turn')
      throw new PublicError(`${name} 未完成任务：${text(result.stopReason) || '未知原因'}。`)
  } catch (error) {
    if (controller.signal.aborted || error instanceof PublicError) throw error
    if (error instanceof RpcError) {
      if (error.code === AUTH_REQUIRED)
        throw new PublicError(`远端 ${name} 还没有登录。请在那台电脑的终端运行 ${login}，完成后再发送。`)
      throw new PublicError(`${name} 返回错误：${error.message.slice(0, 300) || error.code}`)
    }
    throw lost()
  } finally {
    controller.signal.removeEventListener('abort', stop)
    // Closing stdin lets the agent save its session and exit by itself.
    child.stdin.end()
    setTimeout(() => kill.abort(), 5000).unref()
  }
}
