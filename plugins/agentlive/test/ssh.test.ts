import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import dns from 'node:dns/promises'
import { once } from 'node:events'
import { existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import test from 'node:test'
import { folders } from '../server/files.js'
import { remoteSchema } from '../server/remote.js'
import { openRemote, scanHostSessions, scanProjects, scanSessions, type StartSSH } from '../server/ssh.js'

const posixTest = { timeout: 8000, skip: process.platform === 'win32' }

// Run exactly the argument that OpenSSH passes to the remote shell, without opening a socket.
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agentlive-ssh-')))
  const home = join(root, 'home')
  const project = join(home, "demo's $(printf literal); 中文")
  const target = remoteSchema.parse({ address: 'dev@100.80.10.20', port: 22, project })
  mkdirSync(project, { recursive: true })
  symlinkSync('/bin/sh', join(home, 'claude'))
  const env = { HOME: home, PATH: home + ':/usr/bin:/bin' }
  const launches: string[][] = []
  const start: StartSSH = (args, signal) => {
    launches.push(args)
    return spawn('/bin/sh', ['-c', args.at(-1)!], {
      cwd: home,
      signal,
      timeout: 4000,
      env,
    })
  }
  return { target, root, home, project, start, launches, env }
}

test('Claude discovery reads only bounded metadata in the requested SSH account and project', posixTest, async () => {
  const { target, root, project, home, start, launches, env } = fixture()
  const endpoint = { address: target.address, port: target.port }
  assert.deepEqual(await scanProjects(endpoint, start), { items: [], partial: false })
  assert.deepEqual(await scanHostSessions(endpoint, start), { items: [], partial: false })
  const index = join(home, '.claude', 'projects')
  const folder = (cwd: string) => join(index, cwd.replace(/[^a-zA-Z0-9]/g, '-'))
  const make = (cwd: string, extra = {}, dir = folder(cwd), title = '') => {
    mkdirSync(dir, { recursive: true })
    const id = crypto.randomUUID()
    const path = join(dir, id + '.jsonl')
    writeFileSync(path, [
      'damaged row',
      JSON.stringify({ type: 'user', sessionId: id, cwd, message: { content: 'never copy the prompt' }, ...extra }),
      JSON.stringify({ type: 'last-prompt', lastPrompt: 'no message excerpts' }),
      JSON.stringify({ type: 'assistant', sessionId: id, message: { content: 'assistant answer'.repeat(12000) } }),
      JSON.stringify({ type: 'ai-title', aiTitle: title, sessionId: id }),
    ].join('\n'))
    return { id, path }
  }
  const main = make(project, {}, folder(project), '自动标题')
  const renamed = make(project, {}, folder(project), '原有标题')
  const other = project.replace("'", '-')
  mkdirSync(other)
  assert.equal(folder(project), folder(other), 'Claude slugs can collide')
  const collision = make(other)
  const extra = make(join(root, '另一个项目'))
  const ignored = make(project)
  linkSync(ignored.path, join(root, 'hardlink'))
  symlinkSync(extra.path, join(folder(project), crypto.randomUUID() + '.jsonl'))
  make(project, { isSidechain: true })
  make(home)
  make(join(root, '.hidden'))
  make(join(root, 'invalid:name'))
  make(project, {}, join(folder(project), 'subagents'))
  make(project, {}, join(index, '-unrelated'))
  writeFileSync(renamed.path, '\n' + JSON.stringify({
    type: 'custom-title', customTitle: '  手动\n名称  ', sessionId: renamed.id,
  }), { flag: 'a' })
  const projects = await scanProjects(endpoint, start)
  assert.equal(projects.partial, false)
  assert.deepEqual(new Set(projects.items.map((p) => p.path)), new Set([project, other, join(root, '另一个项目')]))
  const list = await scanSessions(target, '', start)
  assert.equal(list.items.length, 2)
  assert.deepEqual(new Map(list.items.map((s) => [s.id, s.title])), new Map([
    [main.id, '自动标题'], [renamed.id, '手动 名称'],
  ]))
  const before = launches.length
  const all = await scanHostSessions(endpoint, start)
  assert.equal(launches.length, before + 1, 'one SSH scan regardless of the number of directories')
  assert.equal(all.partial, false)
  assert.deepEqual(new Map(all.items.map((s) => [s.id, [s.path, s.title]])), new Map([
    [main.id, [project, '自动标题']], [renamed.id, [project, '手动 名称']],
    [collision.id, [other, '']], [extra.id, [join(root, '另一个项目'), '']],
  ]))
  assert.ok(all.items.every((s, i) => !i || all.items[i - 1].updated >= s.updated))
  assert.doesNotMatch(JSON.stringify([projects, list, all]), /prompt|answer|excerpts|message|\.jsonl/)
  const moved = join(root, '另一个项目')
  writeFileSync(join(folder(moved), main.id + '.jsonl'), JSON.stringify({ type: 'user', sessionId: main.id, cwd: moved }))
  const copies = (await scanHostSessions(endpoint, start)).items.filter((s) => s.id === main.id)
  assert.deepEqual(new Set(copies.map((s) => s.path)), new Set([project, moved]))
  assert.deepEqual((await scanSessions(target, collision.id, start)).items, [])
  assert.deepEqual((await scanSessions(target, main.id, start)).items, list.items.filter((s) => s.id === main.id))
  const untitled = (await scanSessions({ ...target, project: other }, '', start)).items
  assert.equal(untitled[0].title, '', 'never manufacture a title from the first message')
  assert.ok(launches.every((args) => args.includes('-oStrictHostKeyChecking=yes') && args.includes('-T')))
  const noisy: StartSSH = (args, signal) => start([...args, 'printf unexpected'], signal)
  await assert.rejects(scanProjects(endpoint, noisy), /无法解析远端/)
  await assert.rejects(scanHostSessions(endpoint, noisy), /无法解析远端/)
  const alias = join(home, 'alias')
  symlinkSync(join(home, '.claude'), alias)
  await assert.rejects(scanProjects(endpoint, (args, signal) => spawn('/bin/sh', ['-c', args.at(-1)!], {
    cwd: home, signal, env: { ...env, CLAUDE_CONFIG_DIR: alias },
  })), /符号链接/)
  env.PATH = home
  await assert.rejects(scanProjects(endpoint, start), /Python 3/)
})

test('SSH preflight checks physical directories, the CLI and a clean data channel', posixTest, async () => {
  const { target, home, project, start, launches } = fixture()
  await (await openRemote(target, start)).verify()
  const [args] = launches
  assert.deepEqual(args.slice(0, 5), ['-F', 'none', '-T', '-a', '-x'])
  assert.ok(args.includes('-oClearAllForwardings=yes'))
  const alias = join(home, 'shortcut')
  symlinkSync(project, alias)
  for (const path of [home, alias, join(home, 'missing')]) {
    const ssh = await openRemote({ ...target, project: path }, start)
    await assert.rejects(ssh.verify(), { message: '远端项目不可访问，请检查真实目录：' + path })
  }
  const noisy = await openRemote(target, (args, signal) => start([...args, 'printf banner'], signal))
  await assert.rejects(noisy.verify(), /额外内容/)
  const denied = await openRemote(target, (args, signal) => start([...args, 'exit 255'], signal))
  await assert.rejects(denied.verify(), /SSH 连接失败/)
})

test('SSH prefers PATH and launches ~/.local/bin/claude when PATH omits it', posixTest, async (t) => {
  const { target, home, project, start, env } = fixture()
  const bin = join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  symlinkSync('/bin/sh', join(bin, 'claude'))
  const ssh = await openRemote(target, start)
  async function check(expected: string) {
    await ssh.verify()
    const child = ssh.claude(['-c', 'printf "%s\\n%s" "$0" "$PWD"'], t.signal)
    child.stdin.end()
    const [output, [code]] = await Promise.all([text(child.stdout), once(child, 'close')])
    assert.equal(code, 0)
    assert.equal(output, expected + '\n' + project)
  }
  await check(join(home, 'claude'))
  env.PATH = '/usr/bin:/bin'
  await check(join(bin, 'claude'))
})

test('SSH reports missing and non-executable Claude installations', posixTest, async () => {
  const { target, home, start, env } = fixture()
  env.PATH = '/usr/bin:/bin'
  const ssh = await openRemote(target, start)
  const error = /找不到 claude.*PATH.*~\/\.local\/bin\/claude/
  await assert.rejects(ssh.verify(), error)
  const bin = join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, 'claude'), '')
  await assert.rejects(ssh.verify(), error)
})

test('Claude login check only forwards the status, not account output', posixTest, async () => {
  const { target, home, start, env, launches } = fixture()
  env.PATH = '/usr/bin:/bin'
  const bin = join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  const ssh = await openRemote(target, start)
  for (const code of [0, 1, 2]) {
    writeFileSync(
      join(bin, 'claude'),
      `#!/bin/sh
      [ "$*" = "--safe-mode --setting-sources user auth status" ] || exit 90
      [ "$PWD" = "$HOME" ] && exit 91
      echo "private account information"
      echo "private diagnostics" >&2
      exit ${code}\n`,
      { mode: 0o700 },
    )
    if (code === 2) await assert.rejects(ssh.checkLogin(), /无法确认.*auth status/)
    else assert.deepEqual(await ssh.checkLogin(), { loggedIn: code === 0, userInstall: true })
  }
  assert.equal(launches.length, 3)
  const noisy = await openRemote(target, (args, signal) => start([...args, 'printf unexpected'], signal))
  await assert.rejects(noisy.checkLogin(), /无法确认/)
  const denied = await openRemote(target, (args, signal) => start([...args, 'exit 255'], signal))
  await assert.rejects(denied.checkLogin(), /SSH 连接失败/)
})

test('terminal login and task use the same CLI and profile without polluting stdio', {
  ...posixTest, skip: !existsSync('/bin/zsh'),
}, async (t) => {
  const { target, home, start, env, launches, project } = fixture()
  Object.assign(env, { SHELL: '/bin/zsh', ZDOTDIR: home })
  const bin = join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(home, '.zprofile'), 'export PROFILE_LOADED=yes\n')
  writeFileSync(join(home, '.zshrc'), `
    echo banner
    read -r ignored
    [[ "$PROFILE_LOADED" = yes && "$PWD" = "$HOME" ]] && export TERMINAL_READY=yes
  `)
  writeFileSync(join(bin, 'claude'), `#!/bin/sh
    [ "$TERMINAL_READY" = yes ] || exit 1
    if [ "$*" = "--safe-mode --setting-sources user auth status" ]; then
      echo "private status"
      exit 0
    fi
    printf '%s\\n%s\\n' "$PWD" "$1"
    cat
  `, { mode: 0o700 })
  env.PATH = '/usr/bin:/bin'
  const normal = await openRemote(target, start)
  assert.deepEqual(await normal.checkLogin(), { loggedIn: false, userInstall: true })
  assert.doesNotMatch(launches[0].at(-1)!, /-lic/)
  env.PATH = home + ':/usr/bin:/bin'
  const ssh = await openRemote({ ...target, terminal: true }, start)
  assert.deepEqual(await ssh.checkLogin(), { loggedIn: true, userInstall: true })
  const arg = "quote's $(echo untrusted) \" demo"
  const child = ssh.claude([arg], t.signal)
  child.stdin.end('sdk stream')
  const [output, [code]] = await Promise.all([text(child.stdout), once(child, 'close')])
  assert.equal(code, 0)
  assert.equal(output, project + '\n' + arg + '\nsdk stream')
  await ssh.verify()
  assert.equal(await ssh.allowed(project, 'Glob', t.signal), true)
  assert.equal(launches.filter((args) => args.at(-1)?.includes('-lic')).length, 2)
})

test('terminal mode never runs an unknown login shell', posixTest, async () => {
  const { target, start, env } = fixture()
  Object.assign(env, { SHELL: '/bin/sh' })
  const ssh = await openRemote({ ...target, terminal: true }, start)
  await assert.rejects(ssh.checkLogin(), /Zsh.*Bash/)
})

test('one SSH preflight validates the whole group of new directories', posixTest, async () => {
  const { target, home, start, launches } = fixture()
  const extra = [join(home, 'a second project'), join(home, "新项目's folder")]
  for (const dir of extra) mkdirSync(dir)
  const ssh = await openRemote(target, start)
  await ssh.verify(extra)
  assert.equal(launches.length, 1)
  const alias = join(home, 'alias')
  symlinkSync(extra[0], alias)
  for (const path of [home, alias, join(home, 'missing')])
    await assert.rejects(ssh.verify([...extra, path]), {
      message: '远端项目不可访问，请检查真实目录：' + path,
    })
})

test(
  'MagicDNS pins a tailnet IPv4 and uses the original name for host verification',
  posixTest,
  async (t) => {
    const { target, start, launches } = fixture()
    const remote = { ...target, address: 'dev@build.example.ts.net', port: 2222 }
    let address = '192.0.2.1'
    const lookup = t.mock.method(dns, 'lookup', async () => ({ address, family: 4 }))
    await assert.rejects(openRemote(remote, start), /未解析到 Tailscale/)
    assert.equal(launches.length, 0)
    address = '100.80.10.20'
    const ssh = await openRemote(remote, start)
    await ssh.verify()
    assert.equal(lookup.mock.callCount(), 2)
    const [args] = launches
    assert.ok(args.includes('-oHostName=100.80.10.20'))
    assert.ok(args.includes('-oHostKeyAlias=[build.example.ts.net]:2222'))
    assert.equal(args[args.indexOf('-p') + 1], '2222')
    assert.deepEqual(args.slice(-3, -1), ['--', remote.address])
  },
)

test('SSH verification reports a timeout and closes the pending client', { timeout: 5000 }, async (t) => {
  const timeout = new AbortController()
  t.mock.method(AbortSignal, 'timeout', () => timeout.signal)
  const target = { address: 'dev@100.80.10.20', port: 22, project: '/work/demo' }
  let closed!: Promise<void>
  const ssh = await openRemote(target, (_, signal) => {
    const pending = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], {
      signal,
      timeout: 3500,
      env: {},
    })
    closed = new Promise((resolve) => pending.once('close', () => resolve()))
    return pending
  })
  const result = ssh.verify()
  timeout.abort()
  await assert.rejects(result, /SSH 操作超时/)
  await closed
})

test(
  'remote checks reject symlinks, hard links, missing input and redirected transfers',
  posixTest,
  async (t) => {
    const { target, home, project, root, start } = fixture()
    const ssh = await openRemote(target, start)
    const real = join(project, "report's $(printf literal).txt")
    const hard = join(project, 'hard.txt')
    const soft = join(project, 'soft.txt')
    const linkedDir = join(project, 'linked')
    const missing = join(project, 'new.txt')
    writeFileSync(real, 'report')
    writeFileSync(hard, 'two links')
    linkSync(hard, join(root, 'another.txt'))
    symlinkSync(real, soft)
    symlinkSync(home, linkedDir)
    assert.equal(await ssh.allowed(real, 'Read', t.signal), true)
    assert.equal(await ssh.allowed(missing, 'Write', t.signal), true)
    assert.equal(await ssh.allowed(missing, 'Edit', t.signal), false)
    assert.equal(await ssh.allowed(join(linkedDir, 'new.txt'), 'Write', t.signal), false)
    for (const path of [soft, hard]) {
      assert.equal(await ssh.allowed(path, 'Write', t.signal), false)
      await assert.rejects(ssh.download(path, t.signal), /不安全/)
    }
    assert.deepEqual([...(await ssh.filterFiles([real, hard, soft, missing], t.signal))], [real])
    assert.equal((await ssh.download(real, t.signal)).toString(), 'report')
    symlinkSync(root, join(home, '.agentlive'))
    await assert.rejects(ssh.prepare(folders(root, 'example'), [], t.signal), /会话文件目录不可用/)
  },
)
