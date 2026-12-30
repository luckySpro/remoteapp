// Run with the packaged Node after extracting the ZIP, never against the user's controller.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readdirSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'

const cwd = join(process.argv[2], 'Contents/Resources/controller')
test('Mac ZIP: clean startup, UI, preview, conflict, busy quit, normal quit and parent loss', { timeout: 30000 }, async (t) => {
  assert.deepEqual(readdirSync(cwd).sort(), ['THIRD-PARTY-NOTICES.txt', 'build', 'dist', 'node_modules', 'package.json'])
  assert.deepEqual(readdirSync(join(cwd, 'build')).sort(), ['server', 'server.js', 'shared.js'])
  assert.ok(!readdirSync(join(cwd, 'node_modules/@anthropic-ai')).some((name) => name.startsWith('claude-agent-sdk-')))
  function launch(port = '0') {
    const home = mkdtempSync(join(tmpdir(), 'agentlive-check-'))
    const child = spawn(process.execPath, ['build/server.js', '--desktop', '--port', port], {
      cwd, env: { HOME: home, PATH: home }, timeout: 20000, killSignal: 'SIGKILL',
    })
    t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL') })
    const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
    return { input: child.stdin, line: async () => (await output.next()).value, exit: once(child, 'exit') }
  }
  const server = launch()
  const ready = await server.line()
  assert.match(ready, /^AgentLive → http:\/\/127\.0\.0\.1:\d+$/)
  const origin = ready.split(' → ')[1]
  const headers = { origin, 'content-type': 'application/json' }
  async function get(path) {
    const res = await fetch(origin + path, { signal: t.signal })
    assert.equal(res.status, 200, path)
    return res
  }
  const html = await (await get('/')).text()
  const assets = Array.from(html.matchAll(/(?:href|src)="(\/[^"]+)"/g), (m) => m[1])
  assert.equal(assets.length, 4)
  for (const asset of assets) assert.ok((await (await get(asset)).arrayBuffer()).byteLength)
  const sample = await (await get('/agentlive.example.json')).text()
  const preview = await fetch(origin + '/api/setup/preview', { method: 'POST', headers, body: sample, signal: t.signal })
  assert.equal(preview.status, 200)
  assert.equal((await preview.json()).changes.length, 2)
  const { info, sessions } = await (await get('/api/state')).json()
  assert.deepEqual(info.hosts, [])
  assert.equal(info.translator, undefined)
  assert.deepEqual(sessions, [])
  const port = new URL(origin).port
  const conflict = launch(port)
  assert.deepEqual(await conflict.exit, [48, null])
  assert.equal(await conflict.line(), undefined)

  // Keep one local write unfinished while asking to quit. No SSH or AI calls.
  const post = request(origin + '/api/setup/preview', {
    method: 'POST', headers: { ...headers, expect: '100-continue' }, signal: t.signal,
  })
  const response = once(post, 'response')
  await once(post, 'continue')
  post.write('{')
  await (await get('/api/state')).text()
  server.input.write('quit\n')
  assert.equal(await server.line(), 'busy')
  post.end('"hosts":[]}')
  const [result] = await response
  result.resume()
  await once(result, 'end')
  server.input.write('quit\n')
  assert.deepEqual(await server.exit, [0, null])
  const reopened = launch(port)
  assert.equal(await reopened.line(), ready)
  reopened.input.end()
  assert.deepEqual(await reopened.exit, [0, null])
})
