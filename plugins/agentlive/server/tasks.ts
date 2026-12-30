import { DatabaseSync } from 'node:sqlite'
import { Hosts } from './hosts.js'
import type { verifyRemote } from './ssh.js'
import { join } from 'node:path'
import { agents, type AgentId } from '../shared.js'
import type {
  Approval,
  Attachment,
  ChatMessage,
  ClaudeOptions,
  ClaudeSession,
  Provider,
  ClaudeCall,
  Session,
  Summary,
  PermissionMode,
} from '../shared.js'
import { runAcp } from './acp.js'
import { runClaude, type Run } from './agent.js'
import { folders, safePath } from './files.js'
import { PublicError, translate } from './provider.js'

type Job = {
  state: Session
  controller: AbortController
  pending: Map<string, (value: boolean) => void>
  done?: Promise<void>
}
const message = (role: ChatMessage['role'], text: string, files?: Attachment[]): ChatMessage => ({
  id: crypto.randomUUID(),
  role,
  text,
  files,
})
function summary({ id, title, project, updated, status }: Session): Summary {
  return { id, title, project, updated, status }
}

function requireTranslator(provider: Provider | undefined) {
  if (!provider) throw new PublicError('请先在控制端本机配置「翻译供应商」。')
  return provider
}

async function translateMessage(msg: ChatMessage, provider: Provider, signal: AbortSignal) {
  const target = msg.role === 'user' ? 'English' : 'Chinese'
  // File-only turns use a fixed instruction, never the file name or contents.
  const source = target === 'English' && !msg.text ? 'Analyze the attached files.' : msg.text
  msg.translation = await translate(source, target, provider, signal, (usage) => {
    msg.calls ??= []
    msg.calls.push({
      service: target === 'English' ? 'toEnglish' : 'toChinese',
      configuredModel: provider.model,
      usage,
    })
  })
  return msg.translation
}

export class Tasks {
  db: DatabaseSync
  jobs = new Map<string, Job>()
  readonly hosts: Hosts
  constructor(
    public data: string,
    private notify: () => void,
    private agent: typeof runClaude = (run) => (run.agent === 'claude' ? runClaude(run) : runAcp(run)),
  ) {
    const history = join(data, 'history.sqlite')
    if (!safePath(data, history)) throw new PublicError('会话数据库路径不安全。')
    this.db = new DatabaseSync(history)
    this.hosts = new Hosts(this.db, this.jobs)
    this.db.exec(`CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, title TEXT NOT NULL, updated INTEGER NOT NULL,
      messages TEXT NOT NULL, resume TEXT, unfinished INTEGER NOT NULL DEFAULT 0
    )`)
    if (!this.db.prepare('PRAGMA table_info(sessions)').all().some((c) => c.name === 'agent'))
      this.db.exec("ALTER TABLE sessions ADD COLUMN agent TEXT NOT NULL DEFAULT 'claude'")
  }
  list(project: string) {
    if (!project) return []
    this.hosts.remote(project)
    return this.db
      .prepare('SELECT id, project, title, updated FROM sessions WHERE project=? ORDER BY updated DESC')
      .all(project)
      .map((s) =>
        this.jobs.has(String(s.id)) ? summary(this.jobs.get(String(s.id))!.state) : { ...s, status: 'idle' },
      )
  }
  get(id: string): Session {
    const active = this.jobs.get(id)
    if (active) return active.state
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id)
    if (!row) throw new PublicError('会话不存在。', 404)
    this.hosts.remote(String(row.project))
    const messages = JSON.parse(String(row.messages)) as ChatMessage[]
    if (row.unfinished) messages.push(message('error', '主机服务已中断，上次任务未完成。'))
    return {
      id,
      project: String(row.project),
      title: String(row.title),
      updated: Number(row.updated),
      agent: row.agent as AgentId,
      messages,
      ...(row.resume && !messages.length ? { remoteOnly: true } : {}),
      status: 'idle',
      approvals: [],
    }
  }
  linkedSessions(project: string) {
    const rows = this.db
      .prepare("SELECT id, resume FROM sessions WHERE project=? AND resume IS NOT NULL AND agent='claude'")
      .all(project)
    return new Map(rows.map((row) => [String(row.resume), String(row.id)]))
  }
  create(project: string, link?: ClaudeSession) {
    this.hosts.remote(project)
    const id = this.insert(project, link)
    this.notify()
    return id
  }
  async addAndLink(
    host: string, etag: string, directory: { path: string; name?: string },
    entry: ClaudeSession, verify?: typeof verifyRemote,
  ) {
    let id!: string
    const project = await this.hosts.addProject(host, etag, directory, (pid) => {
      id = this.insert(pid, entry)
    }, verify)
    this.notify()
    return { project, id }
  }
  private insert(project: string, link?: ClaudeSession) {
    let title = '新会话'
    if (link) {
      // Check after SSH completes, in the same synchronous step as the insert.
      const existing = this.db.prepare('SELECT id FROM sessions WHERE project=? AND resume=?').get(project, link.id)
      if (existing) return String(existing.id)
      // The CLI can publish the first transcript before the SDK reports its session ID.
      for (const { state } of this.jobs.values()) {
        if (state.project === project && !this.db.prepare('SELECT resume FROM sessions WHERE id=?').get(state.id)?.resume)
          throw new PublicError('此项目正在创建会话，请等首轮完成后再关联。', 409)
      }
      const when = new Date(link.updated).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
      title = link.title || 'Claude · ' + when + ' · ' + link.id.slice(0, 8)
    }
    const id = crypto.randomUUID()
    this.db
      .prepare(
        "INSERT INTO sessions (id, project, title, updated, resume, messages) VALUES (?, ?, ?, ?, ?, '[]')",
      )
      .run(id, project, title, link?.updated ?? Date.now(), link?.id ?? null)
    return id
  }
  save(state: Session) {
    this.db
      .prepare('UPDATE sessions SET title=?, updated=?, messages=?, unfinished=? WHERE id=?')
      .run(
        state.title,
        state.updated,
        JSON.stringify(state.messages),
        Number(state.status !== 'idle'),
        state.id,
      )
    this.notify()
  }
  answer(id: string, approval: string, accept: boolean) {
    const decide = this.jobs.get(id)?.pending.get(approval)
    if (!decide) throw new PublicError('审批已结束。', 409)
    decide(accept)
  }
  private approve(job: Job, request: Approval, hookSignal: AbortSignal) {
    const signal = AbortSignal.any([hookSignal, job.controller.signal, AbortSignal.timeout(300000)])
    if (signal.aborted) return Promise.resolve(false)
    const { state, pending } = job
    return new Promise<boolean>((resolve) => {
      const cancel = () => decide(false)
      const decide = (value: boolean) => {
        signal.removeEventListener('abort', cancel)
        pending.delete(request.id)
        state.approvals = state.approvals.filter((a) => a.id !== request.id)
        if (!pending.size && !job.controller.signal.aborted) state.status = 'running'
        this.notify()
        resolve(value)
      }
      pending.set(request.id, decide)
      state.approvals.push(request)
      state.status = 'approval'
      signal.addEventListener('abort', cancel, { once: true })
      this.notify()
    })
  }
  stop(id: string) {
    const job = this.jobs.get(id)
    if (!job) throw new PublicError('任务已结束。', 409)
    job.state.status = 'stopping'
    job.controller.abort()
    this.notify()
  }
  start(id: string, work: (job: Job) => Promise<void>) {
    if (this.jobs.has(id)) throw new PublicError('此会话已有任务。', 409)
    const state = this.get(id)
    const job: Job = { state, controller: new AbortController(), pending: new Map() }
    const { controller } = job
    this.jobs.set(id, job)
    const timer = setTimeout(() => controller.abort('timeout'), 30 * 60 * 1000)
    job.done = work(job)
      .catch((e) => {
        const reason = controller.signal.aborted
          ? controller.signal.reason === 'timeout'
            ? '已达到 30 分钟运行时限。'
            : '已停止。'
          : e instanceof PublicError
            ? e.message
            : '任务执行失败，请检查主机的运行环境及服务配置。'
        const beforeClaude = state.status === 'translating' && state.messages.at(-1)?.role === 'user'
        state.messages.push(message('error', beforeClaude ? `未发送给 ${agents[state.agent].name}。` + reason : reason))
      })
      .finally(() => {
        clearTimeout(timer)
        for (const deny of job.pending.values()) deny(false)
        state.status = 'idle'
        this.jobs.delete(id)
        this.save(state)
      })
    this.notify()
  }
  turn(
    id: string,
    provider: Provider | undefined,
    text: string,
    files: Attachment[],
    { agent = 'claude', ...claude }: ClaudeOptions & { mode: PermissionMode; agent?: AgentId },
  ) {
    const { agent: current, messages, remoteOnly } = this.get(id)
    // Each agent keeps its own history on the remote computer, so a session cannot change hands.
    if (agent !== current && (messages.length || remoteOnly))
      throw new PublicError(`此会话由 ${agents[current].name} 进行。要换助手，请新建会话。`, 409)
    if (agent !== 'claude' && (claude.mode === 'auto' || claude.model || claude.effort))
      throw new PublicError(`${agents[agent].name} 只支持「手动」和「计划」，模型跟随那台电脑上的设置。`)
    this.start(id, async (job) => {
      const { state, controller } = job
      const dirs = folders(this.data, id)
      state.agent = agent
      this.db.prepare('UPDATE sessions SET agent=? WHERE id=?').run(agent, id)
      if (state.remoteOnly) {
        state.messages.push(message('activity', '已关联 Claude Code，之前的对话仅保留在远端。'))
        delete state.remoteOnly
      } else if (!state.messages.length) state.title = text.slice(0, 48) || files[0].name
      const input = message('user', text, files)
      // Store the mode with the turn, even if translation fails before calling Claude.
      input.mode = claude.mode
      input.calls = []
      state.messages.push(input)
      state.updated = Date.now()
      if (provider) state.status = 'translating'
      this.save(state)
      // Without a translator the message goes to Claude Code exactly as typed.
      const prompt = provider
        ? await translateMessage(input, provider, controller.signal)
        : text || '请分析附件。'
      controller.signal.throwIfAborted()
      state.status = 'running'
      const row = this.db.prepare('SELECT resume FROM sessions WHERE id=?').get(id)!
      const call: ClaudeCall = {
        service: 'claude',
        agent,
        configuredModel: claude.model,
        configuredEffort: claude.effort,
      }
      input.calls.push(call)
      this.save(state)
      const target = this.hosts.turnTarget(state.project)
      const run: Run = {
        ...claude,
        agent,
        translated: !!provider,
        remote: target.remote,
        dirs,
        files,
        controller,
        prompt,
        resume: (row.resume as string) || undefined,
        usage: (report) => {
          call.usage = report
        },
        suggest: (text) => {
          call.suggestion = text
        },
        session: (sid) => {
          if (!row.resume) {
            this.db.prepare('UPDATE sessions SET resume=? WHERE id=?').run(sid, id)
            row.resume = sid
          }
        },
        approve: (request, signal) => this.approve(job, request, signal),
        activity: (text, file) => {
          state.messages.push(message('activity', text, file ? [file] : undefined))
          this.save(state)
        },
        delta: (text) => {
          const last = state.messages.at(-1)
          if (last?.role === 'assistant') last.text += text
          else state.messages.push(message('assistant', text))
          this.notify()
        },
      }
      const limits = await this.agent(run)
      controller.signal.throwIfAborted()
      if (agent === 'claude') target.remember(limits)
      call.completed = true
    })
  }
  translateReply(id: string, messageId: string, provider: Provider | undefined) {
    const translator = requireTranslator(provider)
    this.start(id, async ({ state, controller }) => {
      const msg = state.messages.find((m) => m.id === messageId && m.role === 'assistant')
      if (!msg || msg.translation) throw new PublicError('未找到需要翻译的回复。')
      state.status = 'translating'
      await translateMessage(msg, translator, controller.signal)
    })
  }
  async close() {
    for (const id of this.jobs.keys()) this.stop(id)
    await Promise.all([...this.jobs.values()].map((job) => job.done))
    this.db.close()
  }
}
