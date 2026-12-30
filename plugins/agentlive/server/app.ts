import Fastify, { type FastifyRequest } from 'fastify'
import multipart from '@fastify/multipart'
import serveStatic from '@fastify/static'
import { WebSocketServer, WebSocket } from 'ws'
import { z } from 'zod'
import { type IncomingMessage } from 'node:http'
import { lstatSync, mkdirSync, realpathSync, createReadStream } from 'node:fs'
import { mkdir, writeFile, unlink, rmdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  AGENTS,
  CLAUDE_MODELS,
  EFFORT_LEVELS,
  MAX_BYTES,
  MAX_FILES,
  MAX_SETUP_BYTES,
  MAX_TEXT,
  PERMISSION_MODES,
  type Attachment,
  type Info,
  type Remote,
} from '../shared.js'
import { Tasks } from './tasks.js'
import { projectSchema } from './hosts.js'
import { attachment, ensureDirectory, folders, storedPath } from './files.js'
import { PublicError } from './provider.js'
import { TranslatorSettings, type CredentialStore } from './translator.js'
import type { runClaude } from './agent.js'
import { checkRemoteLogin, readRemoteUsage, scanHostSessions, scanProjects, scanSessions, type verifyRemote } from './ssh.js'
import { remoteSchema } from './remote.js'

const turnFields = z.strictObject({
  text: z.string().trim().max(MAX_TEXT),
  model: z.enum(CLAUDE_MODELS).optional(),
  effort: z.enum(EFFORT_LEVELS).optional(),
  mode: z.enum(PERMISSION_MODES),
  agent: z.enum(AGENTS).optional(),
})
// `open` receives ?name=…&host=…&os=… of the computer picked in RemoteApp. `os` lists the systems it can work on.
const plugin = {
  remoteappPlugin: 1,
  id: 'agentlive',
  name: { zh: '开发', en: 'Develop' },
  open: '/#/computer',
  help: '/#help',
  os: ['macos', 'linux', 'windows'],
}
const fieldCount = Object.keys(turnFields.shape).length

export type Options = {
  data: string
  credentials: CredentialStore
  tailHost?: string
  tailUser?: string
  agent?: typeof runClaude
  verify?: typeof verifyRemote
  checkLogin?: typeof checkRemoteLogin
  readUsage?: typeof readRemoteUsage
  scanProjects?: typeof scanProjects
  scanHostSessions?: typeof scanHostSessions
  scanSessions?: typeof scanSessions
  staticDir?: string
  stop?: () => void
}

// Tailscale Serve terminates HTTPS and replaces the identity headers. Never trust
// those headers on a public listener or behind another reverse proxy.
export function access(
  req: Pick<IncomingMessage, 'headers' | 'method' | 'socket'>,
  options: Options,
  upgrade = false,
) {
  const h = req.headers
  if (req.socket.remoteAddress !== '127.0.0.1' || 'tailscale-funnel-request' in h) return null
  const host = h.host
  const port = req.socket.localPort
  const local =
    (host === `127.0.0.1:${port}` || host === `localhost:${port}`) &&
    !(
      'x-forwarded-for' in h ||
      'x-forwarded-host' in h ||
      'x-forwarded-proto' in h ||
      'tailscale-user-login' in h ||
      'forwarded' in h
    )
  const tail =
    options.tailHost &&
    options.tailUser &&
    host === options.tailHost &&
    h['tailscale-user-login'] === options.tailUser &&
    h['x-forwarded-proto'] === 'https'
  if (!local && !tail) return null
  if (
    (upgrade || (req.method !== 'GET' && req.method !== 'HEAD') || h.origin) &&
    h.origin !== `${local ? 'http' : 'https'}://${host}`
  )
    return null
  if (h['sec-fetch-site'] === 'cross-site') return null
  return local ? 'local' : 'tail'
}

export function createApp(options: Options) {
  const app = Fastify({ logger: false, bodyLimit: 32000, requestTimeout: 120000 })
  mkdirSync(options.data, { recursive: true, mode: 0o700 })
  if (lstatSync(options.data).isSymbolicLink()) throw new PublicError('数据目录不能是符号链接。')
  const data = realpathSync(options.data)
  const ws = new WebSocketServer({ noServer: true, maxPayload: 1024 })
  let scheduled: NodeJS.Timeout | undefined
  const notify = () => {
    if (!scheduled)
      scheduled = setTimeout(() => {
        scheduled = undefined
        for (const client of ws.clients) if (client.readyState === WebSocket.OPEN) client.send('changed')
      }, 90)
  }
  const tasks = new Tasks(data, notify, options.agent)
  const translation = new TranslatorSettings(tasks.db, options.credentials)
  app.addHook('onReady', async () => translation.load())
  app.server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/events' || !access(req, options, true)) return socket.destroy()
    ws.handleUpgrade(req, socket, head, (client) => {
      client.on('error', () => client.terminate())
      client.send('ready')
    })
  })
  app.addHook('preClose', async () => {
    for (const client of ws.clients) client.terminate()
    ws.close()
    await tasks.close()
    clearTimeout(scheduled)
  })
  // The RemoteApp window on this computer asks which plugins run here. It learns nothing else.
  // It can also ask this program to quit, before an update for example. Running tasks are only given up on request.
  app.addHook('onRequest', async (req, reply) => {
    const card = req.method === 'GET' && req.url === '/remoteapp-plugin.json'
    const stop = req.method === 'POST' && !!options.stop && /^\/remoteapp-plugin\/stop(\?force)?$/.test(req.url)
    if (!card && !stop) return
    const { origin, ...headers } = req.raw.headers
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin ?? '')) return
    if (access({ headers, method: 'GET', socket: req.raw.socket }, options) !== 'local') return
    reply.headers({ 'access-control-allow-origin': origin, vary: 'Origin', 'cache-control': 'no-store' })
    if (card) return reply.send(plugin)
    if (tasks.jobs.size && !req.url.endsWith('force')) return reply.send({ busy: true })
    reply.raw.once('close', () => options.stop!())
    return reply.header('connection', 'close').send({ stopping: true })
  })
  app.addHook('onRequest', async (req, reply) => {
    const source = access(req.raw, options)
    if (!source) throw new PublicError('此设备无访问权限。', 403)
    const socketOrigin = `${source === 'local' ? 'ws' : 'wss'}://${req.headers.host}`
    reply.headers({
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'content-security-policy': `default-src 'self'; connect-src 'self' ${socketOrigin}; img-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'`,
    })
  })
  app.setErrorHandler((e: Error & { statusCode?: number }, _, reply) => {
    const status = e.statusCode ?? (e instanceof z.ZodError ? 400 : 500)
    const error =
      e instanceof PublicError
        ? e.message
        : status === 413
          ? '附件或请求超过大小限制。'
          : status < 500
            ? '请求参数或文件格式有误。'
            : '主机操作失败，请检查文件权限和磁盘空间。'
    reply.code(status).send({ error })
  })
  app.register(multipart, {
    limits: {
      files: MAX_FILES,
      fileSize: MAX_BYTES,
      fieldSize: MAX_TEXT * 4,
      fields: fieldCount,
      parts: MAX_FILES + fieldCount + 1,
    },
  })
  if (options.staticDir) app.register(serveStatic, { root: resolve(options.staticDir) })
  app.get<{ Querystring: { id?: string; project?: string } }>('/api/state', async (req) => {
    const local = access(req.raw, options) === 'local'
    const translator = translation.current
    const info: Info = {
      local,
      platform:
        ({ darwin: 'macOS', win32: 'Windows', linux: 'Linux' } as Record<string, string>)[process.platform] ||
        process.platform,
      hosts: tasks.hosts.list(local),
      translator: translator && { url: local ? translator.url : '', model: translator.model },
      translatorIssue: local ? translation.issue : undefined,
    }
    const session = req.query.id ? tasks.get(req.query.id) : null
    const project = req.query.project || session?.project || ''
    if (session && session.project !== project) throw new PublicError('会话不属于当前项目。', 404)
    return { info, sessions: tasks.list(project), session }
  })
  const localOnly = async (req: FastifyRequest) => {
    if (access(req.raw, options) !== 'local') throw new PublicError('此操作只允许在控制端本机进行。', 403)
  }
  type Route = { Params: { id: string } }
  app.post('/api/scan/projects', { onRequest: localOnly }, async (req) => {
    // A first-time setup has a Tailscale endpoint but no known working directory yet.
    const scan = options.scanProjects ?? scanProjects
    const target = z
      .union([z.strictObject({ host: z.uuid() }), remoteSchema.pick({ address: true, port: true }).extend({ windows: z.boolean().optional() })])
      .safeParse(req.body)
    if (!target.success) throw new PublicError('请检查 SSH 地址和端口。')
    if (!('host' in target.data)) return scan(target.data)
    const etag = z.string().parse(req.headers['if-match'])
    const result = await scan(tasks.hosts.endpoint(target.data.host, etag))
    tasks.hosts.endpoint(target.data.host, etag) // Do not display results from a replaced host.
    return result
  })
  app.post<Route>('/api/hosts/:id/scan-sessions', { onRequest: localOnly }, async (req) => {
    z.strictObject({}).parse(req.body)
    const { id } = req.params
    const etag = z.string().parse(req.headers['if-match'])
    const host = tasks.hosts.endpoint(id, etag)
    const { items, partial } = await (options.scanHostSessions ?? scanHostSessions)(host)
    // Recheck the host revision after SSH and match by exact directory, never by title or slug.
    const projects = tasks.hosts.projects(id, etag)
    const paths = new Set(items.map((item) => item.path))
    const links = new Map(projects.filter((p) => paths.has(p.path)).map((p) => [p.path, tasks.linkedSessions(p.id)]))
    return { items: items.map((item) => ({ ...item, linked: links.get(item.path)?.get(item.id) })), partial }
  })
  const scanInProject = options.scanSessions ?? scanSessions
  async function selectedSession(remote: Remote, sessionId: string) {
    // Neither the browser nor a previous list authorizes a resume ID. Verify the exact current cwd again.
    const result = await scanInProject(remote, sessionId)
    const entry = result.items.find((item) => item.id === sessionId)
    if (!entry && result.partial) throw new PublicError('远端会话记录读取不完整，请检查目录权限。')
    if (!entry) throw new PublicError('该项目中未找到此 Claude 会话，请重新扫描。', 404)
    return entry
  }
  app.post<Route>('/api/hosts/:id/add-and-link', { onRequest: localOnly }, async (req) => {
    const { sessionId, ...directory } = projectSchema.extend({ sessionId: z.uuid() }).parse(req.body)
    const { id } = req.params
    const etag = z.string().parse(req.headers['if-match'])
    const host = tasks.hosts.endpoint(id, etag)
    const entry = await selectedSession({ ...host, project: directory.path }, sessionId)
    return tasks.addAndLink(id, etag, directory, entry, options.verify)
  })
  app.post<Route>('/api/projects/:id/scan', { onRequest: localOnly }, async (req) => {
    z.strictObject({}).parse(req.body)
    const project = req.params.id
    const etag = z.string().parse(req.headers['if-match'])
    const remote = tasks.hosts.remote(project, etag)
    const { items, partial } = await scanInProject(remote)
    tasks.hosts.remote(project, etag)
    const links = tasks.linkedSessions(project)
    return { items: items.map((item) => ({ ...item, linked: links.get(item.id) })), partial }
  })
  app.post<Route>('/api/projects/:id/link', { onRequest: localOnly }, async (req) => {
    const { sessionId } = z.strictObject({ sessionId: z.uuid() }).parse(req.body)
    const project = req.params.id
    const etag = z.string().parse(req.headers['if-match'])
    const entry = await selectedSession(tasks.hosts.remote(project, etag), sessionId)
    tasks.hosts.remote(project, etag)
    return { id: tasks.create(project, entry) }
  })
  app.post<Route>('/api/projects/:id/login-status', { onRequest: localOnly }, async (req) => {
    const { terminal } = z.object({ terminal: z.literal(true).optional() }).strict().parse(req.body)
    const remote = tasks.hosts.remote(req.params.id)
    // A one-off terminal check does not change how future tasks start.
    if (terminal) remote.terminal = true
    const { loggedIn, userInstall } = await (options.checkLogin ?? checkRemoteLogin)(remote)
    return { loggedIn, userInstall }
  })
  app.post<{ Params: { id?: string } }>(
    '/api/hosts/:id?',
    { onRequest: localOnly, bodyLimit: 144 * 1024 },
    async (req) => {
      const result = await tasks.hosts.save(req.body, req.params.id, req.headers['if-match'], options.verify)
      notify()
      return result
    },
  )
  app.post<Route>('/api/hosts/:id/usage', { onRequest: localOnly }, async (req, reply) => {
    const { login = 'ssh' } = z.strictObject({ login: z.literal('saved').optional() }).parse(req.body)
    const etag = z.string().parse(req.headers['if-match'])
    const host = tasks.hosts.endpoint(req.params.id, etag)
    // The request stream closes as soon as the POST body has been consumed.
    // Only an unfinished response closing means the user left during the check.
    const controller = new AbortController()
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) controller.abort()
    })
    const result = await (options.readUsage ?? readRemoteUsage)(host, controller.signal, login)
    return tasks.hosts.usage(req.params.id, etag, result, login)
  })
  app.post<Route>('/api/hosts/:id/remove', { onRequest: localOnly }, async (req) => {
    tasks.hosts.remove(req.params.id, req.headers['if-match'])
    notify()
    return { ok: true }
  })
  const setup = { onRequest: localOnly, bodyLimit: MAX_SETUP_BYTES }
  app.post('/api/setup/preview', setup, async (req) => tasks.hosts.preview(req.body))
  app.post('/api/setup/apply', setup, async (req) => {
    const result = await tasks.hosts.apply(req.body, req.headers['if-match'], options.verify)
    if (result.saved) notify()
    return result
  })
  app.post('/api/translator', { onRequest: localOnly }, async (req) => {
    await translation.save(req.body)
    notify()
    return { ok: true }
  })
  app.post('/api/translator/reload', { onRequest: localOnly }, async (req) => {
    z.object({}).strict().parse(req.body)
    if (!translation.issue) throw new PublicError('没有需要重新载入的配置。', 409)
    await translation.load()
    if (translation.issue) throw new PublicError(translation.issue, 503)
    notify()
    return { ok: true }
  })
  app.post('/api/sessions', async (req) => ({
    id: tasks.create(z.object({ project: z.string() }).strict().parse(req.body).project),
  }))
  app.post<Route>('/api/sessions/:id/turn', async (req) => {
    const { id } = req.params
    if (tasks.get(id).status !== 'idle') throw new PublicError('此会话已有任务。', 409)
    // A configured translator that cannot be read must not silently turn into untranslated messages.
    if (translation.issue) throw new PublicError(translation.issue, 503)
    const provider = translation.current
    const dirs = folders(data, id)
    const fields: Record<string, unknown> = Object.create(null)
    const files: Attachment[] = []
    let total = 0
    const pending: { file: Attachment; bytes: Buffer }[] = []
    for await (const part of req.parts()) {
      if (part.type === 'field') {
        if (part.valueTruncated) throw new PublicError('消息过长。', 413)
        if (part.fieldname in fields) throw new PublicError('消息参数不能重复。')
        fields[part.fieldname] = part.value
      } else {
        const bytes = await part.toBuffer()
        total += bytes.length
        if (total > MAX_BYTES || part.file.truncated) throw new PublicError('附件总计不能超过 25 MB。', 413)
        pending.push({ file: attachment(part.filename, bytes.length), bytes })
      }
    }
    // An old tab with both switches off must not silently start an Auto turn.
    if (!('mode' in fields)) throw new PublicError('请刷新页面，确认权限模式后再发送。')
    const { text, ...claude } = turnFields.parse(fields)
    if (!text && !pending.length) throw new PublicError('请输入消息或添加附件。')
    ensureDirectory(data, dirs.input)
    try {
      for (const { file, bytes } of pending) {
        const dir = join(dirs.input, file.id)
        await mkdir(dir, { mode: 0o700 })
        await writeFile(join(dir, file.name), bytes, { flag: 'wx', mode: 0o600 })
        files.push(file)
      }
      if (provider !== translation.current)
        throw new PublicError('上传期间翻译设置已变更，请确认后再发送。', 409)
      tasks.turn(id, provider, text, files, claude)
    } catch (error) {
      for (const file of files) {
        const dir = join(dirs.input, file.id)
        await unlink(join(dir, file.name))
        await rmdir(dir)
      }
      throw error
    }
    return { ok: true }
  })
  app.post<Route>('/api/sessions/:id/stop', async (req) => {
    tasks.stop(req.params.id)
    return { ok: true }
  })
  app.post<Route>('/api/sessions/:id/approval', async (req) => {
    const { id, accept } = z.strictObject({ id: z.string(), accept: z.boolean() }).parse(req.body)
    tasks.answer(req.params.id, id, accept)
    return { ok: true }
  })
  app.post<Route>('/api/sessions/:id/translate', async (req) => {
    tasks.translateReply(
      req.params.id,
      z.object({ messageId: z.string() }).parse(req.body).messageId,
      translation.current,
    )
    return { ok: true }
  })
  app.get<{ Params: { id: string; file: string }; Querystring: { preview?: string } }>(
    '/api/sessions/:id/files/:file',
    async (req, reply) => {
      const state = tasks.get(req.params.id)
      for (const msg of state.messages) {
        const file = msg.files?.find((f) => f.id === req.params.file)
        if (!file) continue
        const path = storedPath(folders(data, state.id), file, msg.role === 'user')
        const preview = req.query.preview === '1' && file.image
        const type = file.name.split('.').at(-1)!.toLowerCase().replace(/^jpg$/, 'jpeg')
        reply.header('Content-Security-Policy', "default-src 'none'; sandbox")
        reply.header(
          'Content-Disposition',
          `${preview ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name).replace(/'/g, '%27')}`,
        )
        return reply.type(preview ? `image/${type}` : 'application/octet-stream').send(createReadStream(path))
      }
      throw new PublicError('未找到会话附件。', 404)
    },
  )
  // The native host can ask to quit without exposing process control over HTTP.
  return Object.assign(app, { hasRunningTasks: () => tasks.jobs.size > 0 })
}
