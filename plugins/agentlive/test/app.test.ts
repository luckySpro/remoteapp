import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { WebSocket } from 'ws'
import { sshNotices, type ClaudeSession, type HostSession, type Info, type Remote, type Scan, type Session, type SetupPreview, type Summary } from '../shared.js'
import { createApp, type Options } from '../server/app.js'
import { publish } from '../server/files.js'
import { toolPath } from '../server/remote.js'
import { reviewTool } from '../server/tools.js'
import { PublicError } from '../server/provider.js'
import { conversationLimits } from '../server/usage.js'
import type { CredentialStore } from '../server/translator.js'
import { conversationUsage, sumUsage, threadMessages, usageByTurn } from '../src/usage.js'

const tailHost = 'host.test.ts.net',
  tailUser = 'owner@example.invalid'
const target = { address: 'dev@100.80.10.20', port: 22, project: '/work/demo' }
const config = {
  name: '开发机',
  address: target.address,
  port: target.port,
  projects: [{ path: target.project }],
}
const translator = { url: 'https://example.invalid/v1', key: 'dummy-translation', model: 'test-model' }
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), 'agentlive-app-')))

function mockStore() {
  const entries = new Map<string, string>()
  const store: CredentialStore = {
    async read(slot) {
      if (!entries.has(slot)) throw new Error('missing')
      return entries.get(slot)!
    },
    async write(slot, value) { entries.set(slot, value) },
    async remove(slot) { entries.delete(slot) },
  }
  return { entries, store }
}

async function start(
  t: TestContext,
  agent: Options['agent'],
  data = temp(),
  credentials = mockStore().store,
  scans: Pick<Options, 'scanProjects' | 'scanHostSessions' | 'scanSessions' | 'readUsage' | 'stop'> = {},
) {
  const verified: string[] = []
  const checked: Remote[] = []
  const app = createApp({
    data,
    credentials,
    agent,
    scanProjects: async () => assert.fail('unrequested project scan'),
    scanHostSessions: async () => assert.fail('unrequested host session scan'),
    scanSessions: async () => assert.fail('unrequested session scan'),
    readUsage: async () => assert.fail('unrequested usage check'),
    ...scans,
    tailHost,
    tailUser,
    checkLogin: async (remote) => {
      checked.push(remote)
      return { loggedIn: remote.project === target.project || !!remote.terminal, userInstall: !!remote.terminal }
    },
    verify: async (remote, extra = []) => {
      verified.push(remote.project, ...extra)
      if ([remote.project, ...extra].includes('/not/there')) throw new PublicError('目录不存在。')
    },
  })
  const base = await app.listen({ host: '127.0.0.1', port: 0 })
  t.after(() => app.close())
  const get = (path: string) => fetch(base + '/api/' + path, { signal: t.signal })
  async function state(
    id = '',
    project = '',
  ): Promise<{ info: Info; session: Session | null; sessions: Summary[] }> {
    const res = await get('state?id=' + id + '&project=' + project)
    assert.equal(res.status, 200)
    return res.json() as Promise<{ info: Info; session: Session | null; sessions: Summary[] }>
  }
  async function post<T = { id: string; etag: string; projects: string[]; error?: string }>(
    path: string, body: object, status = 200, etag?: string,
  ) {
    const form = body instanceof FormData
    const res = await fetch(base + '/api/' + path, {
      method: 'POST',
      signal: t.signal,
      headers: form
        ? { origin: base }
        : { origin: base, 'content-type': 'application/json', ...(etag && { 'if-match': etag }) },
      body: form ? body : JSON.stringify(body),
    })
    const result = (await res.json()) as { id: string; etag: string; projects: string[]; error?: string }
    assert.equal(res.status, status, result.error)
    return result as T
  }
  async function create(projectId?: string) {
    const project = projectId ?? (await state()).info.hosts[0].projects[0].id
    return (await post('sessions', { project })).id
  }
  async function waitFor(id: string, expected: Session['status']) {
    const deadline = Date.now() + 3000
    while (Date.now() < deadline) {
      const session = (await state(id)).session!
      if (session.status === expected) return session
      await delay(20, undefined, { signal: t.signal })
    }
    throw new Error(`Session never became ${expected}`)
  }
  return { base, app, post, get, create, state, waitFor, verified, checked }
}

// Exercise the HTTP translation gate even in tests that focus on the agent.
async function startTranslated(...args: Parameters<typeof start>) {
  const api = await start(...args)
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const { messages, model } = JSON.parse(body)
    res.end(JSON.stringify({
      model,
      choices: [{ message: { content: messages[1].content } }],
      usage: { prompt_tokens: 2, completion_tokens: 1 },
    }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  args[0].after(() => {
    server.closeAllConnections()
    server.close()
  })
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const provider = { ...translator, url: `http://127.0.0.1:${addr.port}/v1` }
  await api.post('translator', { translator: provider })
  return { ...api, provider }
}

function turn(text: string) {
  const body = new FormData()
  body.set('text', text)
  body.set('mode', 'auto')
  return body
}

test(
  'loopback HTTP and WebSocket check the host, origin and configured Serve identity',
  { timeout: 10000 },
  async (t) => {
    const { base, post, state } = await start(t, async () => assert.fail('unexpected agent'))
    await post('hosts', config)
    await post('translator', { translator })
    const local = await state()
    assert.equal(local.info.local, true)
    assert.equal(local.info.hosts[0].address, target.address)
    assert.equal(local.info.hosts[0].projects[0].path, target.project)
    assert.equal(local.info.translator?.url, translator.url)
    assert.ok(!JSON.stringify(local).includes(translator.key))
    const proxy = {
      host: tailHost,
      'tailscale-user-login': tailUser,
      'x-forwarded-proto': 'https',
      origin: `https://${tailHost}`,
    }
    function http(headers: Record<string, string | undefined>, method = 'GET', path = 'hosts') {
      return new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = request(
          base + (method === 'GET' ? '/api/state' : '/api/' + path),
          { method, headers, signal: t.signal },
          (res) => {
            let body = ''
            res.on('data', (chunk) => (body += chunk))
            res.on('end', () => resolve({ status: res.statusCode!, body }))
          },
        )
        req.on('error', reject)
        req.end()
      })
    }
    const remote = await http(proxy)
    assert.equal(remote.status, 200)
    assert.equal(JSON.parse(remote.body).info.local, false)
    for (const field of [translator.key, translator.url, target.address, target.project])
      assert.ok(!remote.body.includes(field))
    assert.equal(JSON.parse(remote.body).info.hosts[0].name, config.name)
    assert.equal(JSON.parse(remote.body).info.hosts[0].etag, undefined)
    const hostId = local.info.hosts[0].id
    for (const path of [
      'hosts',
      'hosts/' + hostId,
      'hosts/' + hostId + '/remove',
      'hosts/' + hostId + '/usage',
      'hosts/' + hostId + '/scan-sessions',
      'hosts/' + hostId + '/add-and-link',
      'setup/preview',
      'setup/apply',
      'scan/projects',
      'projects/' + local.info.hosts[0].projects[0].id + '/scan',
      'projects/' + local.info.hosts[0].projects[0].id + '/link',
      'translator',
      'translator/reload',
      'projects/' + local.info.hosts[0].projects[0].id + '/login-status',
    ])
      assert.equal((await http(proxy, 'POST', path)).status, 403)
    for (const headers of [
      { origin: 'https://example.invalid' },
      { host: 'external.invalid' },
      { 'x-forwarded-for': '100.64.0.1' },
      { ...proxy, 'tailscale-funnel-request': '?1' },
      { ...proxy, 'tailscale-user-login': 'other@example.invalid' },
      { ...proxy, 'x-forwarded-proto': 'http' },
    ]) {
      assert.equal((await http(headers)).status, 403)
    }
    const url = base.replace('http:', 'ws:') + '/events'
    const rejected = new WebSocket(url, { origin: 'https://other.invalid' })
    await once(rejected, 'error', { signal: t.signal })
    const socket = new WebSocket(url, { headers: proxy })
    t.after(() => socket.terminate())
    assert.equal(String((await once(socket, 'message', { signal: t.signal }))[0]), 'ready')
    const changed = once(socket, 'message', { signal: t.signal })
    await post('translator', { translator: null })
    assert.equal(String((await changed)[0]), 'changed')
  },
)

test(
  'local data and upload directories cannot be redirected outside the data folder',
  { timeout: 10000 },
  async (t) => {
    const root = temp(),
      data = temp(),
      outside = temp()
    symlinkSync(outside, join(root, 'alias'), 'junction')
    assert.throws(() => createApp({ data: join(root, 'alias'), credentials: mockStore().store }), /符号链接/)
    const { post, create } = await start(t, async () => assert.fail('unexpected agent'), data)
    await post('hosts', config)
    const id = await create()
    symlinkSync(outside, join(data, 'sessions'), 'junction')
    const body = turn('Read this')
    body.append('file', new Blob(['example']), 'upload.txt')
    const result = await post(`sessions/${id}/turn`, body, 400)
    assert.match(result.error!, /不安全/)
    assert.deepEqual(readdirSync(outside), [])
  },
)

test(
  'uploads, approval, download snapshots, stop and history survive client disconnects',
  { timeout: 12000 },
  async (t) => {
    const data = temp()
    let prompt = '',
      decision = false
    const { app, post, get, waitFor, create, base, verified } = await startTranslated(
      t,
      async (run) => {
        prompt = run.prompt
        assert.deepEqual(run.remote, target)
        if (run.files.length)
          assert.deepEqual(
            run.files.map((f) => f.name),
            ['截图.png', 'readme.md'],
          )
        run.delta('Working')
        run.delta('…')
        decision = await run.approve(
          { id: 'request', tool: 'Write', path: 'out/final.txt', detail: 'done' },
          run.controller.signal,
        )
        run.controller.signal.throwIfAborted()
        if (decision) {
          const bytes = Buffer.from('done')
          run.activity('file', publish(run.dirs, 'final.txt', bytes))
          bytes.fill(0)
        }
      },
      data,
    )
    const host = await post('hosts', config)
    const id = await create(),
      other = await create(),
      path = `sessions/${id}/`
    const stale = turn('你好')
    stale.set('english', 'false')
    assert.match((await post(path + 'turn', stale, 400)).error!, /请求参数/)
    const bad = turn('review')
    bad.append('file', new Blob(['sample']), '.hidden.txt')
    await post(path + 'turn', bad, 400)
    const body = turn('check these')
    body.append('file', new Blob(['sample-image']), '截图.png')
    body.append('file', new Blob(['read me']), 'readme.md')
    const socket = new WebSocket(base.replace('http:', 'ws:') + '/events', { origin: base })
    await once(socket, 'message', { signal: t.signal })
    await post(path + 'turn', body)
    socket.close()
    const session = await waitFor(id, 'approval')
    assert.equal(app.hasRunningTasks(), true, 'a pending approval must prevent an unconfirmed desktop quit')
    assert.equal(prompt, 'check these')
    await post('hosts/' + host.id, { ...config, projects: [{ path: '/work/other' }] }, 409, host.etag)
    await post('hosts/' + host.id + '/remove', {}, 409, host.etag)
    assert.deepEqual(verified, [target.project], 'never verify a change that would orphan an active task')
    assert.equal(session.messages[1].text, 'Working…')
    assert.equal(session.approvals[0].detail, 'done')
    const [image, doc] = session.messages[0].files!
    const preview = await get(`${path}files/${image.id}?preview=1`)
    assert.equal(preview.headers.get('content-type'), 'image/png')
    assert.equal(await preview.text(), 'sample-image')
    const download = await get(`${path}files/${doc.id}?preview=1`)
    assert.match(download.headers.get('content-disposition')!, /^attachment/)
    assert.equal(await download.text(), 'read me')
    assert.equal((await get(`sessions/${other}/files/${image.id}`)).status, 404)
    await post(path + 'turn', turn('busy'), 409)
    await post(path + 'approval', { id: 'request', accept: true })
    const done = await waitFor(id, 'idle')
    assert.equal(app.hasRunningTasks(), false)
    assert.ok(decision)
    const file = done.messages.at(-1)!.files![0]
    assert.equal(await (await get(`${path}files/${file.id}`)).text(), 'done')
    await post(path + 'approval', { id: 'request', accept: true }, 409)
    await post(path + 'turn', turn('Check again'))
    await waitFor(id, 'approval')
    assert.equal(prompt, 'Check again')
    await post(path + 'stop', {})
    const stopped = await waitFor(id, 'idle')
    assert.equal(stopped.approvals.length, 0)
    assert.equal(stopped.messages.at(-1)?.text, '已停止。')
    assert.equal(decision, false)
    await app.close()
    const reopened = await start(t, async () => assert.fail('unexpected agent'), data)
    assert.equal((await reopened.state()).info.hosts[0].address, target.address)
    assert.deepEqual(reopened.verified, [])
    const fresh = await reopened.state(id)
    assert.deepEqual(fresh.session, stopped)
    assert.equal(await (await reopened.get(`${path}files/${file.id}`)).text(), 'done')
  },
)

test('discovery is explicit, local-only and links a verified remote session once without copying messages',
  { timeout: 8000 }, async (t) => {
    const data = temp()
    const remoteId = crypto.randomUUID()
    const previous = crypto.randomUUID()
    const entry = { id: remoteId, title: 'Investigate layout', updated: 1700000000000 }
    const endpoints: object[] = []
    const lookups: object[] = []
    const runs: unknown[] = []
    const agent: NonNullable<Options['agent']> = async (run) => {
      runs.push([run.remote, run.resume, run.prompt])
      run.session(run.resume || previous)
      run.delta('done')
    }
    const scans: Pick<Options, 'scanProjects' | 'scanSessions'> = {
      scanProjects: async (host) => {
        endpoints.push(host)
        return { items: [{ path: target.project, updated: entry.updated }], partial: false }
      },
      scanSessions: async (remote, selected) => {
        lookups.push({ remote, selected })
        const list = [entry, { ...entry, id: previous, title: '' }]
        return { items: remote.project === target.project ? list.filter((s) => !selected || s.id === selected) : [], partial: false }
      },
    }
    const first = await startTranslated(t, agent, data, undefined, scans)
    const { post, state } = first
    const endpoint = { address: target.address, port: 22 }
    await post('scan/projects', { ...endpoint, address: 'dev@203.0.113.3' }, 400)
    await post('scan/projects', { ...endpoint, terminal: true }, 400)
    await post('scan/projects', { ...endpoint, project: '/work/other' }, 400)
    assert.deepEqual(endpoints, [])
    await post('scan/projects', endpoint)
    assert.deepEqual(endpoints, [endpoint])
    assert.deepEqual((await state()).info.hosts, [], 'scanning must not save any destinations')
    const host = await post('hosts', { ...config, terminal: true, projects: [...config.projects, { path: '/work/b' }] })
    const [a, b] = host.projects
    const scan = 'projects/' + a + '/scan'
    const link = 'projects/' + a + '/link'
    const body = { sessionId: remoteId }
    await post('scan/projects', { host: host.id }, 412, 'old')
    await post('scan/projects', { host: host.id }, 200, host.etag)
    assert.deepEqual(endpoints, [endpoint, { ...endpoint, terminal: true }])
    assert.deepEqual((await state('', a)).sessions, [])
    await post(scan, {}, 412, 'old')
    await post(scan, { project: b }, 400, host.etag)
    await post(link, { sessionId: '../test' }, 400, host.etag)
    await post(link, { ...body, title: 'browser title' }, 400, host.etag)
    assert.deepEqual(lookups, [])
    const list = await post<Scan<ClaudeSession>>(scan, {}, 200, host.etag)
    assert.equal(list.items[0].title, entry.title)
    assert.equal(list.items[1].title, '', 'do not derive missing titles from a prompt')
    assert.deepEqual(lookups, [{ remote: { ...target, terminal: true }, selected: undefined }])
    assert.deepEqual((await state('', a)).sessions, [])
    await post('projects/' + b + '/link', body, 404, host.etag)
    await post(link, { sessionId: crypto.randomUUID() }, 404, host.etag)
    const [one, two] = await Promise.all([post(link, body, 200, host.etag), post(link, body, 200, host.etag)])
    assert.equal(one.id, two.id)
    assert.notEqual(one.id, remoteId)
    const snapshot = await state(one.id, a)
    assert.equal(snapshot.sessions.length, 1)
    assert.equal(snapshot.session?.title, entry.title)
    assert.equal(snapshot.session?.remoteOnly, true)
    assert.deepEqual(snapshot.session?.messages, [])
    assert.ok(!JSON.stringify(snapshot).includes(remoteId), 'remote resume ID must not enter the regular state')
    assert.equal((await first.get('state?id=' + one.id + '&project=' + b)).status, 404)
    assert.deepEqual(runs, [])
    const old = await first.create(a)
    await post('sessions/' + old + '/turn', turn('original'))
    await first.waitFor(old, 'idle')
    assert.equal((await post(link, { sessionId: previous }, 200, host.etag)).id, old)
    assert.equal((await state(old)).session?.title, 'original')
    const listed = await post<Scan<ClaudeSession>>(scan, {}, 200, host.etag)
    assert.deepEqual(listed.items.map((s) => s.linked), [one.id, old])
    await first.app.close()
    const count = lookups.length
    const next = await startTranslated(t, agent, data, undefined, scans)
    assert.deepEqual((await next.state(one.id)).session, snapshot.session)
    assert.equal(lookups.length, count, 'opening an independent URL must not scan again')
    await next.post('sessions/' + one.id + '/turn', turn('continue'))
    const resumed = await next.waitFor(one.id, 'idle')
    assert.deepEqual(runs.at(-1), [{ ...target, terminal: true }, remoteId, 'continue'])
    assert.equal(resumed.title, entry.title)
    assert.equal(resumed.messages.at(-1)?.text, 'done')
    assert.equal(resumed.remoteOnly, undefined)
  })

test('host-wide discovery lists unsaved directories without saving, then verifies and resumes only the chosen session',
  { timeout: 8000 }, async (t) => {
    const data = temp()
    const sid = crypto.randomUUID()
    const entry = { id: sid, title: 'Original', updated: 1700000000000 }
    const path = '/elsewhere/demo'
    const items = [target.project, path, '/not/there'].map((path) => ({ ...entry, path }))
    const scans: object[] = []
    const runs: unknown[] = []
    const agent: NonNullable<Options['agent']> = async (run) => {
      runs.push([run.remote, run.resume])
      run.delta('ok')
    }
    const first = await startTranslated(t, agent, data, undefined, {
      scanHostSessions: async (host) => {
        scans.push(host)
        return { items, partial: true }
      },
      scanSessions: async (remote, selected) => {
        scans.push({ remote, selected })
        return {
          items: selected === sid && items.some((s) => s.path === remote.project) ? [{ ...entry, title: 'Verified' }] : [],
          partial: remote.project === '/partial',
        }
      },
    })
    const { post, state, verified } = first
    const host = await post('hosts', { ...config, terminal: true })
    const [a] = host.projects
    const scan = 'hosts/' + host.id + '/scan-sessions'
    const add = 'hosts/' + host.id + '/add-and-link'
    const body = { sessionId: sid, path, name: 'Other demo' }
    await post(scan, {}, 412, 'old')
    await post(scan, { address: target.address }, 400, host.etag)
    await post(scan, { project: a }, 400, host.etag)
    await post(add, body, 412, 'old')
    for (const change of [{ title: 'forged' }, { address: target.address }, { sessionId: '..' }, { path: '/.hidden' }])
      await post(add, { ...body, ...change }, 400, host.etag)
    assert.deepEqual(scans, [])
    assert.deepEqual(await post(scan, {}, 200, host.etag), { items, partial: true })
    assert.deepEqual(scans, [{ address: target.address, port: target.port, terminal: true }])
    const before = await state('', a)
    assert.deepEqual(before.sessions, [])
    assert.equal(before.info.hosts[0].projects.length, 1)
    await post(add, { ...body, path: '/different' }, 404, host.etag)
    await post(add, { ...body, path: '/partial' }, 400, host.etag)
    await post(add, { ...body, path: '/not/there' }, 400, host.etag)
    await post(add, { ...body, name: 'demo' }, 400, host.etag)
    assert.deepEqual(await state('', a), before, 'failed checks do not save directories or sessions')
    const old = await post('projects/' + a + '/link', { sessionId: sid }, 200, host.etag)
    const listed = await post<Scan<HostSession>>(scan, {}, 200, host.etag)
    assert.deepEqual(listed.items.map((s) => s.linked), [old.id, undefined, undefined])
    const { project, id } = await post<{ project: string; id: string }>(add, body, 200, host.etag)
    assert.deepEqual(verified, [target.project, '/not/there', path])
    const destination = { ...target, project: path, terminal: true }
    assert.deepEqual(scans.at(-1), { remote: destination, selected: sid })
    assert.notEqual(id, old.id)
    assert.notEqual(project, a)
    const saved = await state(id, project)
    const current = saved.info.hosts[0]
    assert.deepEqual(current.projects.map((p) => [p.name, p.path]), [['demo', target.project], ['Other demo', path]])
    assert.equal(current.terminal, true)
    assert.equal(saved.session?.title, 'Verified', 'not the stale scan title')
    assert.equal(saved.session?.remoteOnly, true)
    assert.deepEqual(saved.session?.messages, [])
    assert.ok(!JSON.stringify(saved).includes(sid))
    await post(add, body, 412, host.etag)
    const after = await post<Scan<HostSession>>(scan, {}, 200, current.etag)
    assert.deepEqual(after.items.map((s) => s.linked), [old.id, id, undefined])
    assert.deepEqual(runs, [])
    await first.app.close()
    const next = await startTranslated(t, agent, data)
    assert.deepEqual((await next.state(id, project)).session, saved.session)
    await next.post('sessions/' + id + '/turn', turn('continue'))
    await next.waitFor(id, 'idle')
    assert.deepEqual(runs, [[destination, sid]])
  })

test('failed association rolls back the new directory; the 32-project cap still allows discovery',
  { timeout: 8000 }, async (t) => {
    const data = temp()
    const sessionId = crypto.randomUUID()
    const path = '/work/unregistered'
    const entry = { id: sessionId, title: 'Example', updated: 1700000000000 }
    const { post, state } = await start(t, async () => assert.fail('no user turn'), data, undefined, {
      scanHostSessions: async () => ({ items: [{ ...entry, path }], partial: false }),
      scanSessions: async () => ({ items: [entry], partial: false }),
    })
    const host = await post('hosts', config)
    const endpoint = 'hosts/' + host.id
    const body = { sessionId, path }
    const db = new DatabaseSync(join(data, 'history.sqlite'))
    try {
      db.exec("CREATE TRIGGER fail_link BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'test'); END")
      await post(endpoint + '/add-and-link', body, 500, host.etag)
      const record = db.prepare('SELECT definition FROM ssh_hosts WHERE id=?').get(host.id)!
      assert.equal(JSON.parse(String(record.definition)).projects.length, 1)
      assert.equal((await state()).info.hosts[0].etag, host.etag)
    } finally {
      db.close()
    }
    const projects = Array.from({ length: 32 }, (_, i) => ({ path: '/work/' + i }))
    const full = await post(endpoint, { ...config, projects }, 200, host.etag)
    const list = await post<Scan<HostSession>>(endpoint + '/scan-sessions', {}, 200, full.etag)
    assert.equal(list.items[0].path, path)
    await post(endpoint + '/add-and-link', body, 400, full.etag)
    assert.equal((await state()).info.hosts[0].projects.length, 32)
  })

test('a first turn cannot be linked twice while its remote ID is still pending', { timeout: 8000 }, async (t) => {
  const sid = crypto.randomUUID()
  let finish!: () => void
  const gate = new Promise<void>((resolve) => { finish = resolve })
  const { create, waitFor, post, state } = await startTranslated(t, async (run) => {
    await gate
    run.session(sid)
    run.delta('done')
  }, temp(), undefined, {
    scanSessions: async () => ({ items: [{ id: sid, title: 'remote', updated: 1 }], partial: false }),
  })
  const host = await post('hosts', config)
  const project = host.projects[0]
  const local = await create(project)
  const path = 'projects/' + project + '/link'
  await post('sessions/' + local + '/turn', turn('local'))
  try {
    await post(path, { sessionId: sid }, 409, host.etag)
  } finally {
    finish()
  }
  await waitFor(local, 'idle')
  assert.equal((await post(path, { sessionId: sid }, 200, host.etag)).id, local)
  assert.equal((await state('', project)).sessions.length, 1)
})

test('usage is explicitly requested for a saved host, not a project or a browser-supplied target', { timeout: 8000 }, async (t) => {
  const calls: object[] = []
  const usage = { plan: 'Max', windows: [{ label: '5 小时', used: 37.5, resetsAt: null }] }
  const { post, state } = await start(t, async () => assert.fail('no user turn'), temp(), undefined, {
    readUsage: async (host, signal, login) => {
      // The POST body has finished by the time a real SSH check responds.
      await delay(15, undefined, { signal })
      assert.equal(signal.aborted, false)
      calls.push({ ...host, login })
      return usage
    },
  })
  const a = await post('hosts', { ...config, terminal: true, projects: [...config.projects, { path: '/second' }] })
  const other = { name: '另一台', address: 'user@100.80.10.21', port: 2222 }
  const b = await post('hosts', { ...config, ...other })
  const before = await state('', a.projects[0])
  const url = (id: string) => 'hosts/' + id + '/usage'
  await post(url('missing'), {}, 404, a.etag)
  await post(url(a.id), {}, 400)
  await post(url(a.id), { address: other.address }, 400, a.etag)
  await post(url(a.id), { project: a.projects[1] }, 400, a.etag)
  await post(url(a.id), { login: true }, 400, a.etag)
  await post(url(a.id), { login: 'auto' }, 400, a.etag)
  await post(url(a.id), { login: 'saved', terminal: false }, 400, a.etag)
  await post(url(a.id), { login: 'saved', command: 'custom' }, 400, a.etag)
  await post(url(a.id), { login: 'saved' }, 412, b.etag)
  await post(url(a.id), {}, 412, b.etag)
  assert.equal(calls.length, 0)
  assert.deepEqual(await post(url(a.id), { login: 'saved' }, 200, a.etag), usage)
  assert.deepEqual(await post(url(a.id), {}, 200, a.etag), usage)
  assert.deepEqual(await post(url(b.id), {}, 200, b.etag), usage)
  assert.deepEqual(calls, [
    { address: target.address, port: 22, terminal: true, login: 'saved' },
    { address: target.address, port: 22, terminal: true, login: 'ssh' },
    { address: other.address, port: 2222, terminal: undefined, login: 'ssh' },
  ])
  assert.deepEqual(await state('', a.projects[0]), before)
})

test('saved login never borrows or replaces conversation limits, even when empty or failing', { timeout: 8000 }, async (t) => {
  const now = Date.now()
  const resetsAt = Math.floor(now / 1000) + 6000
  const saved = { plan: 'Max', windows: [{ label: '7 天 · Fable', used: 2, resetsAt: resetsAt * 1000 }] }
  const empty = { windows: [], unavailable: 'session' as const }
  let queries = 0
  const { post, create, waitFor } = await startTranslated(t, async (run) => {
    run.delta('done')
    return conversationLimits({ unifiedWindows: { seven_day: { utilization: 0.3, resetsAt } } }, now)
  }, temp(), undefined, {
    readUsage: async (_, _signal, login) => {
      if (login === 'ssh') return empty
      queries++
      if (queries === 3) throw new PublicError('无法查询用量', 502)
      return queries === 1 ? saved : empty
    },
  })
  const host = await post('hosts', { ...config, terminal: true })
  const id = await create(host.projects[0])
  const url = 'hosts/' + host.id + '/usage'
  await post('sessions/' + id + '/turn', turn('hello'))
  await waitFor(id, 'idle')
  const ssh = { windows: [{ label: '7 天', used: 30, resetsAt: resetsAt * 1000, reportedAt: now }] }
  assert.deepEqual(await post(url, {}, 200, host.etag), ssh)
  assert.deepEqual(await post(url, { login: 'saved' }, 200, host.etag), saved)
  assert.deepEqual(await post(url, { login: 'saved' }, 200, host.etag), empty)
  assert.deepEqual(await post(url, { login: 'saved' }, 502, host.etag), { error: '无法查询用量' })
  assert.deepEqual(await post(url, {}, 200, host.etag), ssh)
  assert.equal(queries, 3)
})

test('missing dialogue limits distinguish a successful turn from no turn or an expired report', { timeout: 8000 }, async (t) => {
  const now = Date.now()
  const empty = { windows: [], unavailable: 'environmentOAuth' as const }
  let queries = 0
  const { post, create, waitFor } = await startTranslated(t, async (run) => {
    run.delta('done')
    if (run.prompt === 'expired') return conversationLimits({
      status: 'allowed', rateLimitType: 'seven_day', utilization: 0.35, resetsAt: Math.floor(now / 1000) - 10,
    }, now - 60000)
    if (run.prompt === 'fresh') return conversationLimits({
      status: 'allowed', rateLimitType: 'five_hour', utilization: 0.1, resetsAt: Math.floor(now / 1000) + 3600,
    }, now)
  }, temp(), undefined, { readUsage: async (_, _signal, login) => {
    queries++
    return login === 'ssh' ? empty : { windows: [], unavailable: 'noSavedLogin' }
  } })
  const host = await post('hosts', config)
  const id = await create(host.projects[0])
  const url = 'hosts/' + host.id + '/usage'
  const check = () => post(url, {}, 200, host.etag)
  const send = async (text: string) => {
    const before = queries
    await post('sessions/' + id + '/turn', turn(text))
    await waitFor(id, 'idle')
    assert.equal(queries, before)
  }
  assert.deepEqual(await check(), empty)
  await send('missing')
  assert.deepEqual(await check(), { ...empty, conversation: 'unreported' })
  await send('expired')
  assert.deepEqual(await check(), { ...empty, conversation: 'expired' })
  await send('fresh')
  const fresh = await check()
  assert.deepEqual(fresh, { windows: [
    { label: '5 小时', used: 10, resetsAt: (Math.floor(now / 1000) + 3600) * 1000, reportedAt: now },
  ] })
  await send('missing')
  assert.deepEqual(await post(url, { login: 'saved' }, 200, host.etag), { windows: [], unavailable: 'noSavedLogin' })
  assert.deepEqual(await check(), fresh)
})

test('manual checks supplement only the selected host from normal turns, never from disk or an SSH error', { timeout: 8000 }, async (t) => {
  const data = temp()
  const reportedAt = Date.now() - 20000
  const resetsAt = Math.floor(Date.now() / 1000) + 9000
  const empty = { windows: [], unavailable: 'environmentOAuth' } as const
  const readout = (used: number, when: number) => ({
    windows: [{ label: '7 天', used, resetsAt: resetsAt * 1000, reportedAt: when }],
  })
  let checks = 0, turns = 0, offline = false
  const readUsage = async () => {
    checks++
    if (offline) throw new PublicError('SSH 连接失败', 502)
    return { windows: [], unavailable: 'environmentOAuth' as const }
  }
  const { post, state, create, waitFor, app } = await startTranslated(t, async (run) => {
    turns++
    run.delta('done')
    return conversationLimits({ unifiedWindows: { seven_day: { utilization: turns / 10, resetsAt } } },
      reportedAt + turns)
  }, data, undefined, { readUsage })
  const main = { ...config, terminal: true, projects: [...config.projects, { path: '/another' }] }
  const a = await post('hosts', main)
  const b = await post('hosts', { ...config, name: '另一台', address: 'test@100.90.80.70' })
  const check = (host: typeof a) => post('hosts/' + host.id + '/usage', {}, 200, host.etag)
  assert.equal(checks, 0)
  assert.deepEqual(await check(a), empty)
  for (const project of a.projects) {
    const id = await create(project)
    const before: number = checks
    await post('sessions/' + id + '/turn', turn('hello'))
    await waitFor(id, 'idle')
    assert.equal(checks, before, 'no automatic usage query during a conversation')
    assert.deepEqual(await check(a), readout(turns * 10, reportedAt + turns))
    assert.deepEqual(await check(b), empty)
    assert.doesNotMatch(JSON.stringify(await state(id, project)), /reportedAt|resetsAt|unifiedWindows/)
  }
  assert.equal(turns, 2)
  offline = true
  assert.equal((await post('hosts/' + a.id + '/usage', {}, 502, a.etag)).error, 'SSH 连接失败')
  offline = false
  assert.deepEqual(await check(a), readout(20, reportedAt + 2))
  assert.equal(turns, 2, 'usage checks never send a prompt')
  await app.close()
  const next = await start(t, async () => assert.fail(), data, undefined, { readUsage })
  const restored = (await next.state()).info.hosts.find((h) => h.id === a.id)!
  assert.equal(restored.projects.length, 2)
  assert.deepEqual(await next.post('hosts/' + a.id + '/usage', {}, 200, restored.etag), empty)
})

test('older, cancelled, failed or superseded turns cannot publish a newer host report', { timeout: 8000 }, async (t) => {
  const now = Date.now()
  const resetsAt = Math.floor(now / 1000) + 3600
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  const { post, create, waitFor } = await startTranslated(t, async (run) => {
    if (run.prompt === 'fail') throw new PublicError('fixture failure')
    if (run.prompt === 'old') await pending
    if (run.prompt === 'cancel') await once(run.controller.signal, 'abort')
    return conversationLimits({ unifiedWindows: { five_hour: {
      utilization: run.prompt === 'good' ? 0.41 : 0.3, resetsAt,
    } } }, now - (run.prompt === 'old' ? 10000 : run.prompt === 'good' ? 5000 : 0))
  }, temp(), undefined, { readUsage: async () => ({ windows: [] }) })
  let host = await post('hosts', config)
  const path = 'hosts/' + host.id
  const check = () => post(path + '/usage', {}, 200, host.etag)
  const begin = async (text: string) => {
    const id = await create()
    await post('sessions/' + id + '/turn', turn(text))
    return id
  }
  const slow = await begin('old')
  try {
    await waitFor(slow, 'running')
    await waitFor(await begin('good'), 'idle')
  } finally { release() }
  await waitFor(slow, 'idle')
  const expected = { windows: [{ label: '5 小时', used: 41, resetsAt: resetsAt * 1000, reportedAt: now - 5000 }] }
  assert.deepEqual(await check(), expected)
  const cancelled = await begin('cancel')
  await waitFor(cancelled, 'running')
  await post('sessions/' + cancelled + '/stop', {})
  await waitFor(cancelled, 'idle')
  await waitFor(await begin('fail'), 'idle')
  assert.deepEqual(await check(), expected)
  host = await post(path, { ...config, terminal: true }, 200, host.etag)
  assert.deepEqual(await check(), { windows: [] })
})

test('abandoning a usage request cancels its pending SSH check', { timeout: 8000 }, async (t) => {
  let started!: () => void
  let closed!: () => void
  const pending = new Promise<void>((resolve) => { started = resolve })
  const cancelled = new Promise<void>((resolve) => { closed = resolve })
  const { post, base } = await start(t, async () => assert.fail(), temp(), undefined, {
    readUsage: async (_, signal) => {
      signal.addEventListener('abort', closed, { once: true })
      started()
      await cancelled
      return { windows: [] }
    },
  })
  const host = await post('hosts', config)
  const controller = new AbortController()
  const request = fetch(base + '/api/hosts/' + host.id + '/usage', {
    method: 'POST', signal: controller.signal, body: '{}',
    headers: { origin: base, 'content-type': 'application/json', 'if-match': host.etag },
  })
  await pending
  controller.abort()
  await assert.rejects(request, { name: 'AbortError' })
  await cancelled
})

test('a host changed in another tab cannot finish a stale scan, usage check or link', { timeout: 8000 }, async (t) => {
  let change: () => Promise<void>
  const sid = crypto.randomUUID()
  const { post, state } = await start(t, async () => assert.fail(), temp(), undefined, {
    readUsage: async () => {
      await change()
      return { windows: [] }
    },
    scanProjects: async () => {
      await change()
      return { items: [{ path: target.project, updated: 1 }], partial: false }
    },
    scanHostSessions: async () => {
      await change()
      return { items: [{ id: sid, title: 'old', path: target.project, updated: 1 }], partial: false }
    },
    scanSessions: async () => {
      await change()
      return { items: [{ id: sid, title: 'old', updated: 1 }], partial: false }
    },
  })
  let host = await post('hosts', config)
  change = async () => {
    host = await post('hosts/' + host.id, { ...config, name: 'Renamed' }, 200, host.etag)
  }
  await post('scan/projects', { host: host.id }, 412, host.etag)
  await post('hosts/' + host.id + '/scan-sessions', {}, 412, host.etag)
  await post('hosts/' + host.id + '/add-and-link', { sessionId: sid, path: '/other' }, 412, host.etag)
  assert.equal((await state()).info.hosts[0].projects.length, 1)
  await post('hosts/' + host.id + '/usage', {}, 412, host.etag)
  await post('hosts/' + host.id + '/usage', { login: 'saved' }, 412, host.etag)
  await post('projects/' + host.projects[0] + '/link', { sessionId: sid }, 412, host.etag)
  assert.deepEqual((await state('', host.projects[0])).sessions, [])
})

test(
  'Claude login check is explicit, project-bound and does not create a session',
  { timeout: 8000 },
  async (t) => {
    const { post, state, checked } = await start(t, async () => assert.fail('unexpected agent invocation'))
    const { projects } = await post('hosts', {
      ...config,
      projects: [...config.projects, { path: '/work/b' }],
    })
    const [first, second] = projects
    const check = (id: string) => 'projects/' + id + '/login-status'
    const before = await state('', first)
    await post(check('unknown'), {}, 404)
    await post(check(first), { address: target.address }, 400)
    assert.deepEqual(checked, [])
    await post(check(first), { terminal: 'zsh' }, 400)
    assert.deepEqual(await post(check(first), {}), { loggedIn: true, userInstall: false })
    assert.deepEqual(await post(check(second), {}), { loggedIn: false, userInstall: false })
    assert.deepEqual(await post(check(second), { terminal: true }), { loggedIn: true, userInstall: true })
    assert.deepEqual(checked, [target, { ...target, project: '/work/b' }, { ...target, project: '/work/b', terminal: true }])
    assert.deepEqual(await state('', first), before)
  },
)

test(
  'terminal startup is explicit per host, survives restart and keeps project history',
  { timeout: 8000 },
  async (t) => {
    const data = temp()
    const seen: Remote[] = []
    const first = await startTranslated(t, async (run) => {
      seen.push(run.remote)
      run.delta('done')
    }, data)
    const host = await first.post('hosts', config)
    const [project] = host.projects
    const id = await first.create(project)
    await first.post('projects/' + project + '/login-status', { terminal: true })
    await first.post('sessions/' + id + '/turn', turn('Before'))
    await first.waitFor(id, 'idle')
    assert.deepEqual(seen, [target])
    const update = 'hosts/' + host.id
    const enabled = await first.post(update, { ...config, terminal: true }, 200, host.etag)
    assert.deepEqual(enabled.projects, [project])
    assert.deepEqual(first.verified, [target.project])
    await first.app.close()
    const after = await startTranslated(t, async (run) => {
      seen.push(run.remote)
      run.delta('done')
    }, data)
    assert.deepEqual(after.verified, [])
    assert.deepEqual(after.checked, [])
    const restored = await after.state(id)
    assert.equal(restored.info.hosts[0].terminal, true)
    assert.equal(restored.session?.messages.at(-1)?.text, 'done')
    await after.post('projects/' + project + '/login-status', {})
    await after.post('sessions/' + id + '/turn', turn('After'))
    await after.waitFor(id, 'idle')
    assert.deepEqual(after.checked, [{ ...target, terminal: true }])
    assert.deepEqual(seen[1], after.checked[0])
    await after.post(update, { ...config, terminal: false }, 200, restored.info.hosts[0].etag)
    assert.equal((await after.state()).info.hosts[0].terminal, false)
    assert.deepEqual(after.verified, [])
  },
)

test(
  'translation settings survive restart only via the selected credential slot; disabling removes it',
  { timeout: 10000 },
  async (t) => {
    const { entries, store } = mockStore()
    const read = t.mock.method(store, 'read')
    const noAgent = async () => assert.fail('unexpected agent')
    const data = temp()
    const first = await start(t, noAgent, data, store)
    assert.equal(read.mock.callCount(), 0)
    await first.post('translator', { translator: { ...translator, key: '' } }, 400)
    assert.equal(entries.size, 0)
    await first.post('translator', { translator })
    assert.equal(entries.size, 1)
    const [slot] = entries.keys()
    await first.app.close()
    const db = readFileSync(join(data, 'history.sqlite'))
    assert.ok(db.includes(slot))
    for (const field of Object.values(translator)) assert.ok(!db.includes(field))
    const next = await start(t, noAgent, data, store)
    const state = await next.state()
    assert.equal(read.mock.callCount(), 1)
    assert.deepEqual(state.info.translator, { url: translator.url, model: translator.model })
    assert.ok(!JSON.stringify(state).includes(translator.key))
    await next.post('translator', { translator: { ...translator, key: '', url: 'https://else.invalid' } }, 400)
    await next.post('translator', { translator: { ...translator, key: '', model: 'updated' } })
    assert.deepEqual(JSON.parse(entries.get(slot)!), { translator: { ...translator, model: 'updated' } })
    await next.post('translator', { translator: null })
    assert.equal(entries.size, 0)
    assert.equal((await next.state()).info.translator, undefined)
    await next.app.close()
    const disabled = await start(t, noAgent, data, store)
    assert.equal((await disabled.state()).info.translator, undefined)
    assert.equal(read.mock.callCount(), 1, 'disabled services do not touch the credential store')
    await disabled.post('translator', { translator: { ...translator, key: '' } }, 400)
  },
)

test(
  'locked or invalid credentials never leak, silently fall back or replace the last working provider',
  { timeout: 10000 },
  async (t) => {
    const { entries, store } = mockStore()
    const data = temp()
    const noAgent = async () => assert.fail('unexpected agent')
    const first = await start(t, noAgent, data, store)
    const fail = async () => { throw new Error('private ' + translator.key) }
    const write = t.mock.method(store, 'write', fail)
    const failed = await first.post('translator', { translator }, 503)
    assert.match(failed.error!, /未保存/)
    assert.ok(!JSON.stringify(failed).includes(translator.key))
    assert.equal((await first.state()).info.translator, undefined)
    write.mock.restore()
    await first.post('translator', { translator })
    t.mock.method(store, 'write', fail)
    await first.post('translator', { translator: { ...translator, model: 'another' } }, 503)
    assert.equal((await first.state()).info.translator?.model, translator.model)
    t.mock.method(store, 'remove', fail)
    await first.post('translator', { translator: null }, 503)
    assert.equal((await first.state()).info.translator?.model, translator.model)
    await first.app.close()
    const read = t.mock.method(store, 'read', fail)
    const restarted = await start(t, noAgent, data, store)
    const broken = await restarted.state()
    assert.equal(broken.info.translator, undefined)
    assert.match(broken.info.translatorIssue!, /无法读取/)
    assert.ok(!JSON.stringify(broken).includes(translator.key))
    await restarted.post('hosts', config)
    const blocked = await restarted.post('sessions/' + (await restarted.create()) + '/turn', turn('你好'), 503)
    assert.match(blocked.error!, /无法读取/)
    await restarted.post('translator/reload', {}, 503)
    read.mock.restore()
    const [slot] = entries.keys()
    entries.set(slot, JSON.stringify({ translator: { ...translator, url: 'http://insecure.invalid' } }))
    await restarted.post('translator/reload', {}, 503)
    entries.set(slot, JSON.stringify({ translator }))
    await restarted.post('translator/reload', {})
    const restored = await restarted.state()
    assert.equal(restored.info.translator?.model, translator.model)
    assert.equal(restored.info.translatorIssue, undefined)
    await restarted.post('translator/reload', {}, 409)
  },
)

test('without a translator messages reach Claude exactly as typed',
  { timeout: 7000 }, async (t) => {
    const runs: { prompt: string; translated: boolean }[] = []
    const { post, create, waitFor } = await start(t, async (run) => {
      runs.push({ prompt: run.prompt, translated: run.translated })
      run.delta('完成')
    })
    await post('hosts', config)
    const id = await create()
    for (const input of ['Already English', 'Review 这里', '']) {
      const form = turn(input)
      if (!input) form.append('file', new Blob(['data']), 'sample.txt')
      await post('sessions/' + id + '/turn', form)
      const done = await waitFor(id, 'idle')
      assert.deepEqual(usageByTurn(done.messages).at(-1)!.calls.map((c) => c.service), ['claude'])
    }
    assert.deepEqual(runs.map((r) => r.prompt), ['Already English', 'Review 这里', '请分析附件。'])
    assert.ok(runs.every((r) => !r.translated))
  })

test('RemoteApp on this computer can read the plugin card and nothing else', { timeout: 5000 }, async (t) => {
  const { base: url } = await start(t, async () => {})
  const origin = 'http://127.0.0.1:17591'
  const card = await fetch(url + '/remoteapp-plugin.json', { headers: { origin } })
  assert.equal(card.headers.get('access-control-allow-origin'), origin)
  assert.equal((await card.json() as { id: string }).id, 'agentlive')
  assert.equal((await fetch(url + '/api/state', { headers: { origin } })).status, 403)
  for (const bad of ['https://example.com', 'http://127.0.0.1.example.com:80', 'http://192.168.1.2:7544'])
    assert.equal((await fetch(url + '/remoteapp-plugin.json', { headers: { origin: bad } })).status, 403)
  assert.equal((await fetch(url + '/remoteapp-plugin.json', { headers: { origin, 'x-forwarded-for': '100.64.0.9' } })).status, 403)
})

test('RemoteApp on this computer can stop the program, running tasks need a second yes', { timeout: 5000 }, async (t) => {
  let stopped = false
  let finish = () => {}
  const { base: url, post, create } = await start(t, () => new Promise<void>((resolve) => { finish = resolve }), undefined, undefined, { stop: () => { stopped = true } })
  const stop = (force = '', origin = 'http://127.0.0.1:17591') =>
    fetch(url + '/remoteapp-plugin/stop' + force, { method: 'POST', headers: { origin } })
  assert.equal((await stop('?force', 'https://example.com')).status, 403)
  await post('hosts', config)
  await post('sessions/' + (await create()) + '/turn', turn('work'))
  assert.deepEqual(await (await stop()).json(), { busy: true })
  assert.deepEqual(await (await stop('?force')).json(), { stopping: true })
  while (!stopped) await new Promise((resolve) => setTimeout(resolve, 5))
  finish()
})

test('English and file-only turns must pass translation; untranslated prose never starts Claude',
  { timeout: 7000 }, async (t) => {
    const prompts: string[] = []
    const { post, create, waitFor } = await startTranslated(t, async (run) => {
      prompts.push(run.prompt)
      run.delta('Done')
    })
    await post('hosts', config)
    const id = await create()
    const path = 'sessions/' + id + '/turn'
    for (const input of ['Check this', '`git status`', '']) {
      const form = turn(input)
      if (!input) form.append('file', new Blob(['data']), '图片.png')
      await post(path, form)
      const done = await waitFor(id, 'idle')
      const last = usageByTurn(done.messages).at(-1)!
      assert.deepEqual(last.calls.map(c => c.service), ['toEnglish', 'claude'])
    }
    const expected = ['Check this', '`git status`', 'Analyze the attached files.']
    assert.deepEqual(prompts, expected)
    const mixed = turn('Review 并修改 `文档.md`')
    mixed.append('file', new Blob(['data']), 'sample.txt')
    await post(path, mixed)
    const blocked = await waitFor(id, 'idle')
    assert.match(blocked.messages.at(-1)!.text, /未发送给 Claude.*英文译文/)
    assert.equal(blocked.messages.at(-2)!.translation, undefined)
    assert.deepEqual(blocked.messages.at(-2)!.calls?.map(c => c.service), ['toEnglish'])
    assert.equal(blocked.messages.at(-2)!.calls?.[0].usage?.total, 3)
    assert.deepEqual(prompts, expected)
  })

test(
  'only the configured translator sees the prose; failed or cancelled translation never reaches Claude',
  { timeout: 10000 },
  async (t) => {
    const prompts: string[] = [],
      translations: string[] = []
    let reached!: () => void
    const translating = new Promise<void>((resolve) => { reached = resolve })
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      const { messages } = JSON.parse(body)
      const input = messages[1].content
      translations.push(input)
      if (input === 'Wait for translation') return reached()
      if (input === '触发失败') {
        res.writeHead(503).end()
        return
      }
      const content = messages[0].content.includes('to English') ? 'Explain this' : '已完成'
      res.end(
        JSON.stringify({
          model: 'translator-actual',
          usage: {
            prompt_tokens: 10,
            completion_tokens: 3,
            total_tokens: 13,
            prompt_tokens_details: { cached_tokens: 4 },
          },
          choices: [{ message: { content } }],
        }),
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => {
      server.closeAllConnections()
      server.close()
    })
    const addr = server.address()
    assert.ok(addr && typeof addr !== 'string')
    const { post, create, waitFor } = await start(t, async (run) => {
      prompts.push(run.prompt)
      run.delta('Finished')
      run.usage({ reportedModel: 'actual', input: 21, output: 3, cacheRead: 6, cacheWrite: 1, total: 31 })
    })
    await post('hosts', config)
    const id = await create(),
      path = `sessions/${id}/`
    const reply = await post(path + 'translate', { messageId: 'sample' }, 400)
    assert.match(reply.error!, /翻译供应商/)
    assert.deepEqual(prompts, [])
    await post('translator', {
      translator: { url: `http://127.0.0.1:${addr.port}/v1`, model: 'translator', key: 'dummy' },
    })
    const body = turn('解释一下')
    body.set('model', 'sonnet')
    body.set('effort', 'medium')
    body.append('file', new Blob(['file content']), 'sample.md')
    await post(path + 'turn', body)
    const done = await waitFor(id, 'idle')
    assert.equal(prompts[0], 'Explain this')
    assert.equal(done.messages[0].translation, 'Explain this')
    await post(path + 'translate', { messageId: done.messages[1].id })
    const translated = await waitFor(id, 'idle')
    assert.equal(translated.messages[1].translation, '已完成')
    const [first] = usageByTurn(translated.messages)
    assert.deepEqual(
      first.calls.map((c) => [c.service, c.configuredModel, c.usage?.reportedModel]),
      [
        ['toEnglish', 'translator', 'translator-actual'],
        ['claude', 'sonnet', 'actual'],
        ['toChinese', 'translator', 'translator-actual'],
      ],
    )
    const original = conversationUsage(translated.messages)
    assert.equal(original.lastCall?.configuredEffort, 'medium')
    assert.equal(original.replies.get(done.messages[1].id)?.usage?.total, 31)
    assert.equal(sumUsage(first.calls).total, 57)
    assert.equal(sumUsage(first.calls.filter((c) => c.service !== 'claude')).total, 26)
    const blocked = turn('触发失败')
    blocked.set('mode', 'plan')
    await post(path + 'turn', blocked)
    const failed = await waitFor(id, 'idle')
    assert.match(failed.messages.at(-1)!.text, /HTTP 503/)
    const turns = usageByTurn(failed.messages)
    assert.deepEqual(turns.map((turn) => turn.mode), ['auto', 'plan'])
    assert.deepEqual(
      turns[1].calls.map((c) => c.service),
      ['toEnglish'],
    )
    assert.equal(sumUsage(turns[1].calls).total, undefined)
    const stats = sumUsage(turns.flatMap((turn) => turn.calls))
    assert.equal(stats.total, 57)
    assert.equal(stats.partial, true)
    assert.deepEqual(translations, ['解释一下', 'Finished', '触发失败'])
    assert.equal(prompts.length, 1)
    assert.deepEqual(conversationUsage(failed.messages).lastCall, original.lastCall)
    await post(path + 'turn', turn('Explain it please'))
    await waitFor(id, 'idle')
    assert.equal(translations.at(-1), 'Explain it please')
    assert.deepEqual(prompts, ['Explain this', 'Explain this'])
    await post(path + 'turn', turn('Wait for translation'))
    await translating
    await waitFor(id, 'translating')
    assert.equal(prompts.length, 2)
    await post(path + 'stop', {})
    const stopped = await waitFor(id, 'idle')
    assert.equal(stopped.messages.at(-1)?.text, '已停止。')
    assert.deepEqual(stopped.messages.at(-2)?.calls?.map(c => c.service), ['toEnglish'])
    assert.equal(prompts.length, 2)
  },
)

test(
  'model and effort are independent per turn, remembered by conversation and kept out of other sessions',
  { timeout: 10000 },
  async (t) => {
    const data = temp()
    const runs: unknown[] = []
    const { app, post, create, waitFor } = await startTranslated(
      t,
      async (run) => {
        runs.push([run.model, run.effort, run.resume, run.files.length])
        if (!run.resume) run.session('remote-' + runs.length)
        run.usage({ reportedModel: 'resolved-model', reportedEffort: 'medium', total: 15 })
        run.delta('Done')
      },
      data,
    )
    await post('hosts', config)
    const id = await create()
    const path = `sessions/${id}/turn`
    const both = turn('Review these')
    both.set('model', 'opus')
    both.set('effort', 'xhigh')
    for (let n = 0; n < 8; n++) both.append('file', new Blob(['test']), n + '.txt')
    await post(path, both)
    const one = await waitFor(id, 'idle')
    assert.equal(conversationUsage(one.messages).lastCall?.configuredModel, 'opus')
    assert.equal(conversationUsage(one.messages).lastCall?.configuredEffort, 'xhigh')
    assert.equal(conversationUsage(one.messages).lastCall?.usage?.reportedEffort, 'medium')
    const effortOnly = turn('Think harder')
    effortOnly.set('effort', 'max')
    await post(path, effortOnly)
    await waitFor(id, 'idle')
    const other = await create()
    await post(`sessions/${other}/turn`, turn('Other conversation'))
    await waitFor(other, 'idle')
    const modelOnly = turn('Change model')
    modelOnly.set('model', 'haiku')
    await post(path, modelOnly)
    await waitFor(id, 'idle')
    await post(path, turn('Follow the remote session'))
    await waitFor(id, 'idle')
    assert.deepEqual(runs, [
      ['opus', 'xhigh', undefined, 8],
      [undefined, 'max', 'remote-1', 0],
      [undefined, undefined, undefined, 0],
      ['haiku', undefined, 'remote-1', 0],
      [undefined, undefined, 'remote-1', 0],
    ])
    await app.close()
    const reopened = await start(t, async () => assert.fail('unexpected agent'), data)
    const messages = (await reopened.state(id)).session!.messages
    assert.equal(conversationUsage(messages).lastCall?.configuredModel, undefined)
    assert.equal(conversationUsage(messages).lastCall?.configuredEffort, undefined)
    assert.equal(conversationUsage(messages).lastCall?.usage?.reportedEffort, 'medium')
    assert.deepEqual(
      usageByTurn(messages).map(({ calls }) => {
        const call = calls.find((c) => c.service === 'claude')!
        return [call.configuredModel, call.configuredEffort, call.usage?.reportedModel]
      }),
      [
        ['opus', 'xhigh', 'resolved-model'],
        [undefined, 'max', 'resolved-model'],
        ['haiku', undefined, 'resolved-model'],
        [undefined, undefined, 'resolved-model'],
      ],
    )
  },
)

test('reject invalid or duplicate Claude options before starting a task', { timeout: 10000 }, async (t) => {
  let launches = 0
  const { post, create, state } = await startTranslated(t, async () => { launches++ })
  await post('hosts', config)
  const id = await create()
  for (const [name, value] of [
    ['model', '--help'],
    ['model', 'sonnet; invalid'],
    ['effort', 'extreme'],
    ['effort', ''],
    ['extraArgs', 'ignore'],
    ['english', 'true'],
    ['commands', 'true'],
    ['web', 'true'],
    ['tools', 'Bash'],
    ['command', 'echo direct'],
    ['permissionMode', 'auto'],
  ]) {
    const body = turn('Test')
    body.append(name, value)
    await post(`sessions/${id}/turn`, body, 400)
  }
  for (const mode of ['bypassPermissions', 'acceptEdits', 'dontAsk', 'other', '']) {
    const body = turn('Test')
    body.set('mode', mode)
    await post('sessions/' + id + '/turn', body, 400)
  }
  const legacy = turn('Test')
  legacy.delete('mode')
  const stale = await post('sessions/' + id + '/turn', legacy, 400)
  assert.match(stale.error!, /刷新页面/)
  const duplicate = turn('Test')
  duplicate.append('mode', 'plan')
  await post('sessions/' + id + '/turn', duplicate, 400)
  assert.equal(launches, 0)
  assert.deepEqual((await state(id)).session!.messages, [])
})

test('tool requests are per turn, per session and single-use, including parallel and stopped approvals',
  { timeout: 10000 }, async (t) => {
    const decisions: boolean[][] = []
    const launches: string[] = []
    const { post, state, create, waitFor } = await startTranslated(t, async (run) => {
      launches.push(run.mode)
      const ask = (tool: string, input: object) => run.approve(
        reviewTool(target.project, target.project, tool, input)!, run.controller.signal,
      )
      const pending: Promise<boolean>[] = []
      if (run.mode === 'default') pending.push(ask('Bash', { command: 'printf fixture-command' }))
      if (run.mode !== 'plan') pending.push(ask('WebSearch', { query: 'fixture-query' }))
      decisions.push(await Promise.all(pending))
    })
    await post('hosts', config)
    const id = await create()
    const other = await create()
    const path = 'sessions/' + id + '/'
    const body = turn('Two actions')
    body.set('model', 'sonnet')
    body.set('effort', 'high')
    body.set('mode', 'default')
    for (let n = 0; n < 8; n++) body.append('file', new Blob(['sample']), n + '.txt')
    await post(path + 'turn', body)
    const active = await waitFor(id, 'approval')
    assert.equal(usageByTurn(active.messages).at(-1)?.mode, 'default')
    const [command, search] = active.approvals
    assert.equal(command.detail, 'printf fixture-command')
    assert.equal(search.detail, 'fixture-query')
    const accept = { id: command.id, accept: true }
    await post('sessions/' + other + '/approval', accept, 409)
    await post(path + 'approval', { ...accept, command: 'changed' }, 400)
    await post(path + 'approval', accept)
    await post(path + 'approval', accept, 409)
    assert.deepEqual((await state(id)).session!.approvals, [search])
    await post(path + 'approval', { id: search.id, accept: false })
    const done = await waitFor(id, 'idle')
    assert.deepEqual(decisions, [[true, false]])
    assert.equal(usageByTurn(done.messages).at(-1)?.mode, 'default')
    assert.doesNotMatch(JSON.stringify(done), /fixture-command|fixture-query/)
    const plan = turn('Plan only')
    plan.set('mode', 'plan')
    await post(path + 'turn', plan)
    const planned = await waitFor(id, 'idle')
    assert.deepEqual(usageByTurn(planned.messages).map((t) => t.mode), ['default', 'plan'])
    await post('sessions/' + other + '/turn', turn('Default to Auto'))
    const pending = await waitFor(other, 'approval')
    assert.equal(usageByTurn(pending.messages).at(-1)?.mode, 'auto')
    await post('sessions/' + other + '/stop', {})
    await waitFor(other, 'idle')
    await post('sessions/' + other + '/approval', { id: pending.approvals[0].id, accept: true }, 409)
    assert.deepEqual(launches, ['default', 'plan', 'auto'])
    assert.deepEqual(decisions, [[true, false], [], [false]])
  },
)

test(
  'usage belongs to the original turn across tool calls, model changes and restarts',
  { timeout: 10000 },
  async (t) => {
    const data = temp()
    const { app, post, create, waitFor } = await startTranslated(
      t,
      async (run) => {
        assert.deepEqual(run.remote, target)
        assert.equal('provider' in run, false)
        run.delta('Looking')
        run.activity('Read')
        run.delta('Answer')
        run.usage({
          reportedModel: run.prompt === 'One' ? 'remote-model-1' : 'remote-model-2',
          input: 42,
          output: 4,
          cacheRead: 10,
          cacheWrite: 3,
          total: 59,
        })
        if (run.prompt === 'One') run.suggest('Review the changes')
      },
      data,
    )
    await post('hosts', config)
    const id = await create()
    await post(`sessions/${id}/turn`, turn('One'))
    await waitFor(id, 'idle')
    const second = turn('Two')
    second.set('mode', 'plan')
    await post(`sessions/${id}/turn`, second)
    await waitFor(id, 'idle')
    await app.close()
    const reopened = await start(t, async () => assert.fail('unexpected agent'), data)
    assert.equal((await reopened.state()).info.hosts[0].address, target.address)
    assert.deepEqual(reopened.verified, [])
    const { session } = await reopened.state(id)
    const { turns, replies } = conversationUsage(session!.messages)
    assert.deepEqual(turns.map((t) => t.mode), ['auto', 'plan'])
    const parts = session!.messages.filter((m) => m.role === 'assistant')
    assert.deepEqual(parts.map((m) => m.text), ['Looking', 'Answer', 'Looking', 'Answer'])
    assert.deepEqual([...replies.keys()], [parts[1].id, parts[3].id])
    assert.equal(replies.get(parts[1].id)?.suggestion, 'Review the changes')
    assert.equal(replies.get(parts[3].id)?.suggestion, undefined)
    assert.equal(replies.get(parts[3].id)?.usage?.total, 59)
    assert.deepEqual(
      turns.map((turn) => turn.calls.map((c) => c.usage?.reportedModel)),
      [[translator.model, 'remote-model-1'], [translator.model, 'remote-model-2']],
    )
    const allCalls = turns.flatMap((turn) => turn.calls)
    assert.equal(sumUsage(allCalls).total, 124)
    assert.deepEqual(sumUsage(allCalls.filter((call) => call.service === 'claude')), {
      input: 84,
      output: 8,
      cacheRead: 20,
      cacheWrite: 6,
      total: 118,
      partial: false,
    })
    assert.ok(!JSON.stringify(session).includes(target.address))
  },
)

test(
  'SSH configuration is explicit, checked before saving, and isolates transcripts by target',
  { timeout: 10000 },
  async (t) => {
    const { post, get, state, create, verified } = await start(t, async () => assert.fail('unexpected agent'))
    assert.deepEqual((await state()).info.hosts, [])
    await post('sessions', { project: 'unconfigured' }, 404)
    await post('hosts', { ...config, claude: translator }, 400)
    await post('hosts', { ...config, address: 'user@public.example.com' }, 400)
    await post('hosts', { ...config, projects: [] }, 400)
    await post('hosts', { ...config, projects: [{ path: '/work/' + 'a'.repeat(65) }] }, 400)
    await post(
      'hosts',
      { ...config, projects: Array.from({ length: 33 }, (_, i) => ({ path: '/p/' + i })) },
      400,
    )
    await post('hosts', { ...config, projects: [{ path: '/a' }, { path: '/a/' }] }, 400)
    await post('hosts', { ...config, projects: [{ path: '/a/web' }, { path: '/b/web' }] }, 400)
    assert.deepEqual(verified, [])
    const host = await post('hosts', config)
    const id = await create()
    const update = 'hosts/' + host.id
    let version = host.etag
    await post('hosts', { ...config, name: '同一端点' }, 409)
    await post('hosts', { ...config, address: 'dev@100.80.10.21' }, 409)
    await post(
      update,
      { ...config, projects: [...config.projects, { path: '/work/api' }, { path: '/not/there' }] },
      400,
      version,
    )
    assert.equal((await state(id)).info.hosts[0].projects.length, 1)
    for (const change of [
      { port: 2222 },
      { address: 'dev@100.80.10.21' },
      { address: 'other@100.80.10.20' },
      { projects: [{ path: '/else/demo' }] },
    ]) {
      version = (await post(update, { ...config, ...change }, 200, version)).etag
      assert.equal((await get('state?id=' + id)).status, 404)
      await post('sessions/' + id + '/turn', turn('Hello'), 404)
    }
    await post(update, config, 200, version)
    assert.equal((await state(id)).session?.id, id)
  },
)

test(
  'stale local editors cannot overwrite or remove another tab’s projects',
  { timeout: 5000 },
  async (t) => {
    const { post, state, verified } = await start(t, async () => assert.fail('unexpected agent'))
    const initial = await post('hosts', config)
    const update = 'hosts/' + initial.id
    const version = (await state()).info.hosts[0].etag
    assert.ok(version)
    const next = await post(
      update,
      { ...config, projects: [...config.projects, { path: '/work/api' }] },
      200,
      version,
    )
    assert.notEqual(next.etag, version)
    await post(update, { ...config, port: 2222 }, 412, version)
    await post(update + '/remove', {}, 412, version)
    await post(update, config, 412)
    assert.deepEqual(verified, [target.project, '/work/api'])
    assert.deepEqual(
      (await state()).info.hosts[0].projects.map((p) => p.id),
      next.projects,
    )
    await post(update, config, 200, next.etag)
    assert.equal((await state()).info.hosts[0].projects.length, 1)
    assert.equal(verified.length, 2, 'removing a project is a local operation')
  },
)

test(
  'multiple hosts route independent conversations, approvals and history by project',
  { timeout: 12000 },
  async (t) => {
    const calls: { address: string; path: string; resume?: string }[] = []
    const data = temp()
    const { store } = mockStore()
    const { app, post, state, create, waitFor, get, verified, provider } = await startTranslated(
      t,
      async (run) => {
        const { address, project: path } = run.remote
        calls.push({ address, path, resume: run.resume })
        if (!run.resume) run.session('session-' + calls.length)
        if (run.prompt === 'hold') {
          const ok = await run.approve(
            { id: 'review', tool: 'Edit', path: 'readme.md', detail: 'change' },
            run.controller.signal,
          )
          assert.ok(ok)
        }
        run.delta('done')
      },
      data,
      store,
    )
    const first = { ...config, projects: [{ path: '/a/web' }, { name: '文档站', path: '/b/web' }] }
    const second = { ...config, address: 'dev@100.80.10.21', name: '测试机', projects: [{ path: '/a/web' }] }
    const a = await post('hosts', first)
    const [web, docs] = a.projects
    const id = await create(web)
    await post('sessions/' + id + '/turn', turn('hold'))
    await waitFor(id, 'approval')
    await post('hosts/' + a.id, { ...first, terminal: true }, 409, a.etag)
    const b = await post('hosts', second)
    const [other] = b.projects
    assert.equal(new Set([web, docs, other]).size, 3)
    const current = await state(id, web)
    assert.equal(current.info.hosts[0].projects[0].approvals, 1)
    assert.equal(current.info.hosts[1].projects[0].running, 0)
    assert.equal((await get('state?project=' + docs + '&id=' + id)).status, 404)
    assert.equal((await state('', other)).sessions.length, 0)
    const before = verified.length
    const renamed = await post(
      'hosts/' + a.id,
      {
        ...first,
        name: '改名后',
        projects: [{ path: '/a/web', name: '前端' }, first.projects[1]],
      },
      200,
      a.etag,
    )
    await post('translator', { translator: provider })
    assert.equal(verified.length, before, 'renaming or configuring translation must not contact SSH')
    for (const project of [docs, other]) {
      const session = await create(project)
      await post('sessions/' + session + '/turn', turn('hello'))
      const done = await waitFor(session, 'idle')
      assert.equal(done.messages.at(-1)?.text, 'done')
      assert.deepEqual(
        (await state('', project)).sessions.map((s) => s.id),
        [session],
      )
      assert.equal((await state(id)).session?.status, 'approval')
    }
    await post('hosts/' + b.id + '/remove', {}, 200, b.etag)
    await post('sessions', { project: other }, 404)
    await post('hosts/' + a.id + '/remove', {}, 409, renamed.etag)
    await post('sessions/' + id + '/approval', { id: 'review', accept: true })
    assert.equal((await waitFor(id, 'idle')).messages.at(-1)?.text, 'done')
    await post('sessions/' + id + '/turn', turn('follow-up'))
    await waitFor(id, 'idle')
    assert.deepEqual(calls, [
      { address: first.address, path: '/a/web', resume: undefined },
      { address: first.address, path: '/b/web', resume: undefined },
      { address: second.address, path: '/a/web', resume: undefined },
      { address: first.address, path: '/a/web', resume: 'session-1' },
    ])
    assert.deepEqual(
      (await state('', web)).sessions.map((s) => s.id),
      [id],
    )
    await app.close()
    const after = await start(t, async () => assert.fail('unexpected agent'), data, store)
    const reloaded = await after.state(id, web)
    assert.deepEqual(reloaded.info.translator, { model: provider.model, url: provider.url })
    assert.equal(reloaded.info.hosts.length, 1)
    assert.equal(reloaded.info.hosts[0].projects[0].name, '前端')
    assert.equal(reloaded.info.hosts[0].projects[1].id, docs)
    assert.deepEqual(after.verified, [])
    const restored = await after.post('hosts', second)
    assert.deepEqual(restored.projects, [other])
    assert.equal((await after.state('', other)).sessions.length, 1)
  },
)

test('remote tool paths exclude hidden files, traversals and uploads from other sessions', () => {
  const project = '/work/demo',
    dirs = { input: '/sessions/one/in', output: '/sessions/one/out' }
  const check = (file_path: string) => toolPath(project, dirs, 'Write', { file_path })
  for (const name of [
    '../hello',
    'dir/../hello',
    '.hidden/test',
    'NUL.txt',
    'test:other',
    '/sessions/one/in/file',
    '/sessions/two/out/file',
    '/work/demo-other/a.txt',
    'subdir\\file',
  ]) {
    assert.equal(check(name), undefined, name)
  }
  assert.equal(check('hello.txt'), '/work/demo/hello.txt')
  assert.equal(check('/sessions/one/out/report.md'), '/sessions/one/out/report.md')
  assert.equal(toolPath(project, dirs, 'Glob', { pattern: '../*' }), undefined)
  assert.equal(toolPath(project, dirs, 'Read', { file_path: project }), undefined)
  assert.equal(toolPath(project, dirs, 'Read', { file_path: '/sessions/two/in/a.png' }), undefined)
})

test('setup preview has no side effects; confirmed import is atomic, additive and leaves translation alone',
  { timeout: 10000 }, async (t) => {
    const { entries, store } = mockStore()
    const data = temp()
    const { post, state, app, verified } = await start(t, async () => assert.fail(), data, store)
    const second = {
      name: '另一台', address: 'tester@dev.demo.ts.net', port: 2200, terminal: true,
      projects: [{ path: '/work/docs', name: '说明' }, { path: '/work/other' }],
    }
    const settings = {
      hosts: [config, second],
      translator: { url: 'https://example.invalid/v1/', model: 'translator' },
    }
    const plan = await post<SetupPreview>('setup/preview', settings)
    assert.equal(plan.config.translator?.url, 'https://example.invalid/v1')
    assert.equal(plan.config.hosts[0].terminal, false)
    assert.equal(plan.config.hosts[0].projects[0].name, 'demo')
    assert.deepEqual(plan.changes, [{ kind: 'new', verify: 1 }, { kind: 'new', verify: 2 }])
    await post('setup/apply', plan.config, 412)
    await post('setup/apply', { hosts: [config] }, 412, plan.etag)
    assert.deepEqual((await state()).info.hosts, [])
    assert.deepEqual(verified, [])
    const bad = await post<SetupPreview>('setup/preview', {
      hosts: [config, { ...second, projects: [{ path: '/not/there' }] }],
    })
    const failed = await post('setup/apply', bad.config, 400, bad.etag)
    assert.match(failed.error!, /另一台.*目录不存在/)
    assert.deepEqual((await state()).info.hosts, [])
    verified.length = 0
    const result = await post<{ saved: number; project: string }>('setup/apply', plan.config, 200, plan.etag)
    const saved = (await state()).info
    assert.equal(result.saved, 2)
    assert.equal(result.project, saved.hosts[0].projects[0].id)
    assert.equal(saved.hosts[1].terminal, true)
    assert.deepEqual(verified, ['/work/demo', '/work/docs', '/work/other'])
    assert.equal(entries.size, 0)
    assert.equal(saved.translator, undefined)
    await post('setup/apply', plan.config, 412, plan.etag)
    const same = await post<SetupPreview>('setup/preview', settings)
    assert.ok(same.changes.every((c) => c.kind === 'same'))
    await post('setup/apply', same.config, 200, same.etag)
    const merge = await post<SetupPreview>('setup/preview', {
      hosts: [{ ...second, terminal: undefined, projects: [{ path: '/work/added' }] }],
    })
    assert.equal(merge.config.hosts[0].terminal, true)
    assert.deepEqual(merge.changes, [{ kind: 'update', verify: 1 }])
    assert.deepEqual(merge.config.hosts[0].projects.map((p) => p.name), ['added', '说明', 'other'])
    await post('setup/apply', merge.config, 200, merge.etag)
    assert.deepEqual(verified, ['/work/demo', '/work/docs', '/work/other', '/work/added'])
    await app.close()
    const reopened = await start(t, async () => assert.fail(), data, store)
    const next = (await reopened.state()).info
    assert.equal(next.hosts.length, 2)
    assert.equal(next.hosts[1].projects.length, 3)
    assert.equal(next.hosts[1].id, saved.hosts[1].id)
    assert.equal(next.hosts[1].terminal, true)
    assert.equal(next.translator, undefined)
    assert.deepEqual(reopened.verified, [])
  })

test('setup rejects secrets, unsafe endpoints, duplicates and stale changes before SSH', { timeout: 7000 }, async (t) => {
  const { post, verified, state } = await start(t, async () => assert.fail())
  for (const invalid of [
    {}, { hosts: [] }, { hosts: [config], translator }, { hosts: [config, config] },
    { hosts: [config], translator: { url: 'http://example.invalid', model: 'test' } },
    { hosts: [{ ...config, address: 'bad@127.0.0.1' }] }, { hosts: [{ ...config, privateKey: 'invalid' }] },
    { hosts: [{ ...config, projects: [{ path: '/work/../escape' }] }] },
    { hosts: [{ ...config, projects: [{ path: '/work/a', id: 'invalid' }] }] },
    { hosts: [config, { ...config, name: 'other' }] },
  ]) {
    const response = await post('setup/preview', invalid, 400)
    assert.ok(!JSON.stringify(response).includes(translator.key))
    await post('setup/apply', invalid, 400)
  }
  assert.deepEqual(verified, [])
  const original = await post('hosts', config)
  const plan = await post<SetupPreview>('setup/preview', {
    hosts: [{ ...config, projects: [{ path: '/work/also' }] }],
  })
  await post('hosts/' + original.id, { ...config, name: 'changed' }, 200, original.etag)
  await post('setup/apply', plan.config, 412, plan.etag)
  assert.equal((await state()).info.hosts[0].name, 'changed')
  assert.deepEqual(verified, [target.project])
})

test('SSH recovery hides only the resolved notice in its own conversation, even after reopening', { timeout: 7000 }, async (t) => {
  const data = temp()
  const { app, post, create, waitFor } = await startTranslated(t, async (run) => {
    if (run.prompt === 'offline') throw new PublicError(sshNotices.connection)
    run.delta('Back online')
  }, data)
  await post('hosts', config)
  const a = await create(), b = await create()
  for (const id of [a, b]) {
    await post('sessions/' + id + '/turn', turn('offline'))
    assert.equal(threadMessages(await waitFor(id, 'idle')).at(-1)?.text, sshNotices.connection)
  }
  await post('sessions/' + a + '/turn', turn('retry'))
  const done = await waitFor(a, 'idle')
  assert.equal(conversationUsage(done.messages).lastCall?.completed, true)
  assert.equal(done.messages.length, 4)
  assert.deepEqual(threadMessages(done).map(m => m.text), ['offline', 'retry', 'Back online'])
  await app.close()
  const reopened = await start(t, async () => assert.fail(), data)
  assert.equal(threadMessages((await reopened.state(a)).session!).length, 3)
  assert.equal(threadMessages((await reopened.state(b)).session!).at(-1)?.text, sshNotices.connection)
})
