import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import test from 'node:test'
import { folders } from '../server/files.js'
import { remoteSchema, reportedPath, toolPath, unixPath, windowsPath } from '../server/remote.js'
import { openRemote, scanHostSessions, scanProjects, scanSessions, type StartSSH } from '../server/ssh.js'

const signal = AbortSignal.timeout(300000)

test('Windows paths have one stored form and one form for checks', () => {
  const parse = (project: string) => remoteSchema.shape.project.safeParse(project).data
  assert.equal(parse(' c:/Users/me/项目 a\\ '), 'C:\\Users\\me\\项目 a')
  for (const bad of ['C:\\', 'C:', 'C:\\a\\..\\b', 'C:\\a\\.ssh', 'C:\\USERS\\CREDEN~1', '\\\\server\\share', 'C:\\a\\b:c', 'C:\\a\\\\b', 'work\\a'])
    assert.equal(parse(bad), undefined, bad)
  assert.equal(unixPath('C:\\Users\\me'), '/c/Users/me')
  assert.equal(windowsPath('/c/Users/me'), 'C:\\Users\\me')
  assert.equal(parse('/c/work'), '/c/work', 'A Linux directory stays as it is')

  const dirs = { input: '/c/t/in', output: '/c/t/out' }
  const check = (path: string, tool = 'Read', cwd = 'C:\\work\\demo') =>
    toolPath('/c/work/demo', dirs, tool, { file_path: reportedPath(path) ?? '' }, reportedPath(cwd) ?? '')
  assert.equal(check('C:\\work\\demo\\src\\a.ts'), '/c/work/demo/src/a.ts')
  assert.equal(check('src\\a.ts'), '/c/work/demo/src/a.ts')
  assert.equal(check('C:\\t\\out\\a.txt', 'Write'), '/c/t/out/a.txt')
  for (const bad of ['C:\\work\\other\\a', '..\\a', 'src\\..\\..\\a', '/c/work/demo/a', '\\work\\demo\\a', '\\\\?\\C:\\work\\demo\\a', 'C:a',
    'src\\CREDEN~1.JSO', 'a.txt:stream', '.env', 'src\\.env', 'con'])
    assert.equal(check(bad), undefined, bad)
})

// On Windows this runs the real shells. With AGENTLIVE_SSH=user@address it also goes through the OpenSSH server.
const windows = { skip: process.platform !== 'win32', timeout: 240000 }
const address = process.env.AGENTLIVE_SSH
const shells: [string, StartSSH | undefined][] = [
  ['cmd', (args, signal) => spawn(process.env.ComSpec!, ['/d', '/s', '/c', '"' + args.at(-1) + '"'], { signal, windowsVerbatimArguments: true, cwd: homedir() })],
  ['PowerShell', (args, signal) => spawn('powershell.exe', ['-NoProfile', '-Command', args.at(-1)!], { signal, cwd: homedir() })],
  ...(address ? [['OpenSSH', undefined] as [string, undefined]] : []),
]
for (const [name, start] of shells)
  test('a Windows computer works through ' + name, windows, async () => {
    const root = realpathSync.native(mkdtempSync(join(homedir(), 'agentlive-test-')))
    const project = join(root, "demo's $(x) %PATH% 中文")
    const other = join(root, 'other')
    for (const dir of [project, other]) mkdirSync(dir)
    const target = { address: address ?? 'dev@100.80.10.20', port: 22, project }
    assert.equal(remoteSchema.parse(target).project, project)
    // A shim stands in for Claude Code.
    const bin = join(homedir(), '.local', 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'claude'), '#!/bin/sh\nif [ "$3" = user ]; then exit 0; fi\nexec node -e "process.stdout.write(JSON.stringify([process.cwd(), ...process.argv.slice(1)]) + \'\\n\'); process.stdin.pipe(process.stdout)" -- "$@"\n')
    const ssh = await openRemote(target, start)
    await ssh.verify([other])
    await assert.rejects(ssh.verify([join(root, 'missing')]), /missing/)
    await assert.rejects((await openRemote({ ...target, project: join(root, 'none') }, start)).verify(), name === 'PowerShell' ? /没有完成/ : /none/) // PowerShell reports every failure as 1.

    // Attachments and results are exact bytes, including line endings.
    const local = folders(mkdtempSync(join(tmpdir(), 'agentlive-local-')), crypto.randomUUID())
    const bytes = Buffer.concat([Buffer.from('a\r\nb\n\x1a\0中文'), Buffer.alloc(300000, 7)])
    const file = { id: crypto.randomUUID(), name: '附件 1.bin', size: bytes.length, image: false }
    mkdirSync(join(local.input, file.id), { recursive: true })
    writeFileSync(join(local.input, file.id, file.name), bytes)
    const { dirs, paths } = await ssh.prepare(local, [file] as never, signal)
    assert.match(windowsPath(paths[0]), /^[A-Z]:\\.*附件 1\.bin$/)
    assert.deepEqual(await ssh.download(paths[0], signal), bytes)

    const safe = join(project, 'a b.txt')
    writeFileSync(safe, 'x')
    writeFileSync(join(other, 'secret.txt'), 'x')
    execFileSync('cmd', ['/c', 'mklink', '/J', join(project, 'junction'), other])
    execFileSync('cmd', ['/c', 'mklink', '/H', join(project, 'hard.txt'), join(other, 'secret.txt')])
    assert.equal(await ssh.allowed(unixPath(safe), 'Read', signal), true)
    assert.equal(await ssh.allowed(unixPath(join(project, 'new.txt')), 'Write', signal), true)
    assert.equal(await ssh.allowed(unixPath(join(project, 'junction', 'secret.txt')), 'Read', signal), false)
    assert.equal(await ssh.allowed(unixPath(join(project, 'hard.txt')), 'Read', signal), false)
    assert.deepEqual([...await ssh.filterFiles([safe, join(project, 'none')].map(unixPath), signal)], [unixPath(safe)])

    // The CLI gets the same arguments and a two-way channel.
    const args = ['--add-dir', windowsPath(dirs.output), '--append-system-prompt', `Create a file under ${windowsPath(dirs.output)}.\nUse .venv/bin "quoted" 中文`,
      '--settings', '{"a":"b/c","d":["/x"]}', '--tools', 'Read,Glob', '--safe-mode']
    const child = ssh.claude(args, signal)
    child.stdin.end('{"hello":"中文"}\n')
    const [first, second] = (await text(child.stdout)).split('\n')
    assert.deepEqual(JSON.parse(first), [project, ...args])
    assert.equal(second, '{"hello":"中文"}')

    // Session titles only, never the text of a message.
    const sid = crypto.randomUUID()
    const index = join(homedir(), '.claude', 'projects', project.replace(/[^a-zA-Z0-9]/g, '-'))
    mkdirSync(index, { recursive: true })
    writeFileSync(join(index, sid + '.jsonl'), [
      JSON.stringify({ type: 'user', sessionId: sid, cwd: project, message: { content: 'never copy the prompt' } }),
      JSON.stringify({ type: 'ai-title', sessionId: sid, aiTitle: '自动  标题' }),
    ].join('\n'))
    const host = { address: target.address, port: 22, windows: true }
    assert.ok((await scanProjects(host, start)).items.some((item) => item.path === project))
    assert.ok((await scanHostSessions(host, start)).items.some((item) => item.id === sid && item.path === project))
    const { items } = await scanSessions(target, sid, start)
    assert.deepEqual(items.map(({ id, title }) => ({ id, title })), [{ id: sid, title: '自动 标题' }])
  })
