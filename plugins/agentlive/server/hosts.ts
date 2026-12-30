import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { baseName, isWindowsPath, type ClaudePlanUsage, type Host, type HostConfig, type Remote, type SetupPreview, type SSHHost, type Summary, type UsageLogin } from '../shared.js'
import { PublicError, translatorEndpoint } from './provider.js'
import { remoteSchema } from './remote.js'
import { verifyRemote } from './ssh.js'
import { supplementUsage, type ConversationLimits } from './usage.js'

const label = z
  .string()
  .trim()
  .max(64)
  .regex(/^[^\x00-\x1f]*$/)
export const projectSchema = z.strictObject({
  path: remoteSchema.shape.project,
  name: label.optional(),
})
const hostSchema = remoteSchema
  .omit({ project: true })
  .extend({
    name: label.min(1),
    terminal: z.boolean().optional(),
    projects: z.array(projectSchema).min(1).max(32),
  })
  .strict()

const setupSchema = z.strictObject({
  hosts: z.array(hostSchema).max(32),
  translator: translatorEndpoint.optional(),
})

function entry(host: z.infer<typeof hostSchema>) {
  const projects = host.projects.map(({ path, name }) => {
    // Retain the single-host version's session keys. Labels never affect the destination.
    const id = createHash('sha256')
      .update(JSON.stringify(['ssh', host.address, host.port, path]))
      .digest('hex')
      .slice(0, 24)
    const title = name || baseName(path)
    if (title.length > 64) throw new PublicError('目录名过长，请为该项目填写 64 字以内的项目名。')
    return { id, path, name: title }
  })
  if (new Set(projects.map((p) => isWindowsPath(p.path))).size > 1)
    throw new PublicError('同一台电脑的目录要么都是 Windows 写法（C:\\…），要么都以 / 开头。')
  if (new Set(projects.map((p) => p.path)).size !== projects.length)
    throw new PublicError('同一主机的项目目录不能重复。')
  if (new Set(projects.map((p) => p.name)).size !== projects.length)
    throw new PublicError('同一主机有重名项目，请为它们填写不同的项目名。')
  // Each local editor submits the version it opened, not a later WebSocket snapshot.
  return { ...host, projects, etag: '"' + crypto.randomUUID() + '"' }
}
type Entry = ReturnType<typeof entry>
type Change = { id: string; previous?: Entry; next: Entry; config: HostConfig; additions: string[] }

export class Hosts {
  private entries = new Map<string, Entry>()
  // One in-memory report per saved host revision, shared by its projects only.
  // null means a turn succeeded but there was no usable report.
  private limits = new WeakMap<Entry, ConversationLimits | null>()
  constructor(
    private db: DatabaseSync,
    private jobs: ReadonlyMap<string, { state: Summary }>,
  ) {
    db.exec('CREATE TABLE IF NOT EXISTS ssh_hosts (id TEXT PRIMARY KEY, definition TEXT NOT NULL)')
    // Loading the allow-list never contacts a host or starts a task.
    for (const row of db.prepare('SELECT id, definition FROM ssh_hosts ORDER BY rowid').all()) {
      const host = entry(hostSchema.parse(JSON.parse(String(row.definition))))
      this.checkChange(undefined, host)
      this.entries.set(String(row.id), host)
    }
  }

  list(local: boolean): Host[] {
    const active = [...this.jobs.values()].map((job) => job.state)
    return Array.from(this.entries, ([id, host]) => ({
      id,
      name: host.name,
      ...(local ? { address: host.address, port: host.port, terminal: host.terminal, etag: host.etag } : {}),
      projects: host.projects.map(({ id, name, path }) => {
        const jobs = active.filter((job) => job.project === id)
        return {
          id,
          name,
          ...(local ? { path } : {}),
          running: jobs.length,
          approvals: jobs.filter((job) => job.status === 'approval').length,
        }
      }),
    }))
  }

  endpoint(id: string, etag: string): SSHHost {
    const { address, port, terminal, projects } = this.existing(id, etag)
    return { address, port, terminal, ...(isWindowsPath(projects[0].path) && { windows: true }) }
  }

  projects(id: string, etag: string) {
    return this.existing(id, etag).projects
  }

  remote(projectId: string, etag?: string): Remote {
    return this.target(projectId, etag).remote
  }

  private target(projectId: string, etag?: string) {
    for (const host of this.entries.values()) {
      const project = host.projects.find((p) => p.id === projectId)
      if (project) {
        if (etag !== undefined && etag !== host.etag)
          throw new PublicError('主机配置已变更，请重新扫描。', 412)
        const remote: Remote = {
          address: host.address,
          port: host.port,
          project: project.path,
          ...(host.terminal && { terminal: true }),
        }
        return { host, remote }
      }
    }
    throw new PublicError('项目已移除，请重新选择远端项目。', 404)
  }

  turnTarget(projectId: string) {
    const { host, remote } = this.target(projectId)
    return {
      remote,
      remember: (report: ConversationLimits | void) => {
        const previous = this.limits.get(host)
        const newest = (rows: ConversationLimits) => Math.max(...rows.map((row) => row.reportedAt))
        if (report) {
          if (!previous || newest(report) > newest(previous)) this.limits.set(host, report)
        } else if (!previous?.some((row) => row.resetsAt > Date.now())) {
          this.limits.set(host, null)
        }
      },
    }
  }

  usage(id: string, etag: string, direct: ClaudePlanUsage, login: UsageLogin) {
    const host = this.existing(id, etag)
    // A saved login can belong to a different account than the one used for turns.
    return login === 'ssh' ? supplementUsage(direct, this.limits.get(host)) : direct
  }

  private checkChange(previous: Entry | undefined, next?: Entry) {
    if (previous) {
      const removed = previous.projects.filter((p) => !next?.projects.some((n) => n.id === p.id))
      for (const job of this.jobs.values()) {
        if (removed.some((p) => p.id === job.state.project))
          throw new PublicError('请先结束该项目的任务，再移除项目或更改 SSH 地址。', 409)
        if (!!previous.terminal !== !!next?.terminal && previous.projects.some((p) => p.id === job.state.project))
          throw new PublicError('请先结束这台主机的任务，再切换 Claude 启动环境。', 409)
      }
    }
    if (!next) return
    for (const host of this.entries.values()) {
      if (host === previous) continue
      if (host.address === next.address && host.port === next.port)
        throw new PublicError('该 SSH 主机已添加，请在原主机下添加项目。', 409)
      if (host.name === next.name) throw new PublicError('主机名称已使用，请换一个名称。', 409)
    }
  }

  private existing(id: string, etag?: string) {
    const host = this.entries.get(id)
    if (!host) throw new PublicError('主机已移除，请返回项目列表。', 404)
    if (etag !== host.etag) throw new PublicError('主机已被更新，请返回项目列表重新编辑。', 412)
    return host
  }

  async save(body: unknown, existingId?: string, etag?: string, verify = verifyRemote) {
    const result = hostSchema.safeParse(body)
    if (!result.success) {
      const issue = result.error.issues[0]
      if (issue.path[0] === 'projects') {
        if (typeof issue.path[1] === 'number')
          throw new PublicError('请检查第 ' + (issue.path[1] + 1) + ' 个项目的名称和绝对路径。')
        throw new PublicError('每台主机请添加 1 至 32 个项目目录。')
      }
      throw new PublicError('请检查主机名称、SSH 地址和端口。地址须为内网 IPv4 或完整 MagicDNS 名。')
    }
    const previous = existingId ? this.existing(existingId, etag) : undefined
    const change = this.prepare(result.data, existingId, previous)
    await this.commit([change], verify)
    const { id, next } = change
    return { id, etag: next.etag, projects: next.projects.map((p) => p.id) }
  }

  async addProject(
    id: string, etag: string, project: z.infer<typeof projectSchema>,
    link: (projectId: string) => void, verify = verifyRemote,
  ) {
    const previous = this.existing(id, etag)
    const { name, address, port, terminal, projects } = previous
    if (projects.length >= 32) throw new PublicError('每台主机最多添加 32 个项目。')
    // Append just the confirmed directory. The browser cannot replace other projects or the SSH endpoint.
    const config = { name, address, port, terminal, projects: [...projects.map(({ name, path }) => ({ name, path })), project] }
    const change = this.prepare(config, id, previous)
    const projectId = change.next.projects.at(-1)!.id
    await this.commit([change], verify, () => link(projectId))
    return projectId
  }

  private prepare(config: HostConfig, id: string = crypto.randomUUID(), previous?: Entry): Change {
    const next = entry(config)
    this.checkChange(previous, next)
    const additions = next.projects.filter((p) => !previous?.projects.some((old) => old.id === p.id)).map((p) => p.path)
    return { id, previous, next, config, additions }
  }

  private async commit(changes: Change[], verify: typeof verifyRemote, link?: () => void) {
    if (!changes.length) return
    for (const { id, previous, next, additions } of changes) {
      if (!additions.length) continue
      if (previous) this.existing(id, previous.etag)
      const [project, ...others] = additions
      try {
        await verify({ address: next.address, port: next.port, project }, others)
      } catch (error) {
        if (changes.length > 1 && error instanceof PublicError)
          throw new PublicError(next.name + '：' + error.message, error.statusCode)
        throw error
      }
    }
    // Never hold a database transaction across SSH. Recheck edits and active jobs after the last await.
    for (const { id, previous, next } of changes) {
      if (previous) this.existing(id, previous.etag)
      this.checkChange(previous, next)
    }
    const save = this.db.prepare(
      'INSERT INTO ssh_hosts(id,definition) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET definition=excluded.definition',
    )
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const { id, config } of changes) save.run(id, JSON.stringify(config))
      link?.() // The new directory and its first association must either both persist or neither.
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    for (const { id, next } of changes) this.entries.set(id, next)
  }

  private planImport(body: unknown) {
    const parsed = setupSchema.safeParse(body)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const place = issue.path.join('.') || '配置文件'
      throw new PublicError(place + ' 格式不正确。每次最多 32 台主机，文件不能含 Key、密码或额外字段。')
    }
    const { hosts, translator } = parsed.data
    if (!hosts.length && !translator) throw new PublicError('请至少配置一台主机或翻译服务。')
    if (new Set(hosts.map((h) => h.name)).size !== hosts.length ||
        new Set(hosts.map((h) => h.address + ':' + h.port)).size !== hosts.length)
      throw new PublicError('配置文件中主机名或 SSH 地址和端口重复。')
    const changes: SetupPreview['changes'] = []
    const pending: Change[] = []
    const versions: (string | undefined)[] = []
    const normalized = hosts.map((host) => {
      const match = [...this.entries].find(([, h]) => h.address === host.address && h.port === host.port)
      const previous = match?.[1]
      versions.push(previous?.etag)
      // Merge by endpoint and exact project path. Omission is never a delete operation.
      const projects = host.projects.map(({ path, name }) => ({
        path, name: name ?? previous?.projects.find((p) => p.path === path)?.name,
      }))
      for (const { path, name } of previous?.projects ?? [])
        if (!projects.some((p) => p.path === path)) projects.push({ path, name })
      if (projects.length > 32) throw new PublicError(host.name + ' 合并后超过 32 个项目。')
      const change = this.prepare(
        { ...host, terminal: host.terminal ?? !!previous?.terminal, projects }, match?.[0], previous,
      )
      const { next, additions } = change
      const same = previous && previous.name === next.name && !!previous.terminal === next.terminal &&
        previous.projects.length === next.projects.length &&
        previous.projects.every((p, i) => p.id === next.projects[i].id && p.name === next.projects[i].name)
      changes.push({ kind: !previous ? 'new' : same ? 'same' : 'update', verify: additions.length })
      if (!same) pending.push(change)
      return {
        name: next.name, address: next.address, port: next.port, terminal: !!next.terminal,
        projects: next.projects.map(({ path, name }) => ({ path, name })),
      }
    })
    const config = { hosts: normalized, translator }
    const etag = '"' + createHash('sha256').update(JSON.stringify([versions, config])).digest('hex') + '"'
    return { pending, preview: { config, changes, etag } }
  }

  preview(body: unknown): SetupPreview {
    return this.planImport(body).preview
  }

  async apply(body: unknown, etag?: string, verify = verifyRemote) {
    const { pending, preview } = this.planImport(body)
    if (etag !== preview.etag) throw new PublicError('清单或文件已改变，请重新导入并核对。', 412)
    await this.commit(pending, verify)
    return { saved: pending.length, project: pending[0]?.next.projects[0].id }
  }

  remove(id: string, etag?: string) {
    const previous = this.existing(id, etag)
    this.checkChange(previous)
    this.db.prepare('DELETE FROM ssh_hosts WHERE id=?').run(id)
    this.entries.delete(id)
  }
}
