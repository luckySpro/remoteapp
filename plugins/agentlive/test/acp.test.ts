import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { describe, runAcp } from '../server/acp.js'
import type { Run } from '../server/agent.js'
import { folders } from '../server/files.js'
import type { StartSSH } from '../server/ssh.js'
import type { Approval, PermissionMode } from '../shared.js'

// A stand-in agent. SCENE picks what it advertises and does; LOG records what it was told.
const fake = `#!${process.execPath}
const fs = require('fs'), scene = process.env.SCENE
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const update = (update) => out({ method: 'session/update', params: { sessionId: 's1', update } })
const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
let prompt
console.log('a notice that is not JSON')
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  fs.appendFileSync(process.env.LOG, line + '\\n')
  const ok = (result = {}) => out({ id: m.id, result })
  if (m.method === 'initialize') ok({ protocolVersion: 1, agentCapabilities: { loadSession: true } })
  else if (m.method === 'session/new' && scene === 'auth') out({ id: m.id, error: { code: -32000, message: 'Authentication required' } })
  else if (m.method === 'session/new' || m.method === 'session/load') {
    if (m.method === 'session/load') say('old history')
    ok({ sessionId: 's1', modes: { currentModeId: 'yolo', availableModes: (scene === 'nomode' ? ['yolo'] : ['yolo', 'default', 'plan']).map((id) => ({ id, name: id })) } })
  } else if (m.method === 'session/prompt') {
    prompt = m.id
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Write a.txt', kind: 'edit', status: 'pending', content: [{ type: 'diff', path: process.cwd() + '/a.txt', oldText: '', newText: 'hello' }] })
    out({ id: 99, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 't1' }, options: [{ optionId: 'ever', kind: 'allow_always' }, { optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } })
  } else if (m.id === 99) {
    const id = m.result.outcome.optionId
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: id === 'yes' ? 'completed' : 'failed' })
    say('chose ' + id)
    out({ id: prompt, result: { stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } } })
  } else ok()
})
`
const posixTest = { skip: process.platform === 'win32' }

async function run(options: { scene?: string; mode?: PermissionMode; allow?: boolean; resume?: string; installed?: boolean; onApprove?: (c: AbortController) => void }) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'agentlive-acp-')))
  const project = join(home, 'project'), bin = join(home, '.local/bin'), log = join(home, 'log')
  mkdirSync(project)
  mkdirSync(bin, { recursive: true })
  if (options.installed !== false) {
    writeFileSync(join(bin, 'qwen'), fake)
    chmodSync(join(bin, 'qwen'), 0o755)
  }
  const start: StartSSH = (args, signal) =>
    spawn('/bin/sh', ['-c', args.at(-1)!], { signal, stdio: 'pipe', env: { HOME: home, PATH: '/usr/bin:/bin', SCENE: options.scene, LOG: log } })
  const controller = new AbortController()
  const seen = { text: '', approvals: [] as Approval[], activity: [] as string[], session: '', total: 0 }
  const request: Run = {
    agent: 'qwen', mode: options.mode ?? 'default', translated: false, prompt: 'hi', files: [], resume: options.resume,
    remote: { address: 'dev@100.64.0.1', port: 22, project }, dirs: folders(home, crypto.randomUUID()), controller,
    session: (id) => { seen.session = id }, delta: (t) => { seen.text += t }, activity: (t) => { seen.activity.push(t) },
    usage: (u) => { seen.total = u.total ?? 0 }, suggest: () => {},
    approve: async (r) => { seen.approvals.push(r); options.onApprove?.(controller); return options.allow ?? true },
  }
  let error: unknown
  await runAcp(request, start).catch((e) => { error = e })
  let sent: Record<string, any>[] = []
  try { sent = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) } catch {}
  return { ...seen, error: error as Error | undefined, sent }
}

test('ACP turn asks once, grants only this action and reports the reply', posixTest, async () => {
  const r = await run({})
  assert.equal(r.error, undefined)
  assert.equal(r.text, 'chose yes')
  assert.equal(r.approvals.length, 1)
  assert.equal(r.approvals[0].tool, 'Edit')
  assert.equal(r.approvals[0].path, 'a.txt')
  assert.match(r.approvals[0].detail, /\+ hello/)
  assert.deepEqual([r.session, r.total], ['s1', 5])
  assert.equal(r.sent.find((m) => m.method === 'session/set_mode')!.params.modeId, 'default')
  assert.equal((await run({ allow: false })).text, 'chose no')
})

test('ACP plan mode refuses without asking, and history replay is not shown again', posixTest, async () => {
  const r = await run({ mode: 'plan', resume: 's1' })
  assert.equal(r.text, 'chose no')
  assert.equal(r.approvals.length, 0)
  assert.equal(r.sent.find((m) => m.method === 'session/set_mode')!.params.modeId, 'plan')
})

test('ACP fails closed: no safe mode, no login, not installed, Auto', posixTest, async () => {
  const [mode, auth, missing, auto] = await Promise.all([
    run({ scene: 'nomode' }), run({ scene: 'auth' }), run({ installed: false }), run({ mode: 'auto' }),
  ])
  assert.match(mode.error!.message, /权限模式/)
  assert.ok(!mode.sent.some((m) => m.method === 'session/prompt'))
  assert.match(auth.error!.message, /还没有登录/)
  assert.match(missing.error!.message, /没有找到 Qwen Code.*npm install/)
  assert.match(auto.error!.message, /只支持/)
})

test('Stopping an ACP turn cancels the pending request and the session', posixTest, async () => {
  const r = await run({ onApprove: (c) => c.abort() })
  assert.ok(r.error)
  assert.ok(r.sent.some((m) => m.method === 'session/cancel'))
  assert.equal(r.sent.find((m) => m.id === 99)!.result.outcome.outcome, 'cancelled')
})

test('ACP approvals show what the agent disclosed, and mark paths outside the project', () => {
  assert.deepEqual(describe({ kind: 'execute', title: 'Run', rawInput: { command: ['rm', '-rf', 'x'] } }, '/p'), { tool: 'Bash', detail: 'Run\n\nrm -rf x' })
  assert.equal(describe({ kind: 'edit', title: 'e', locations: [{ path: '/etc/hosts' }] }, '/p').path, '项目外：/etc/hosts')
  assert.match(describe({ title: 'mcp', rawInput: { a: 1 } }, '/p').detail, /"a": 1/)
  assert.equal(describe({}, '/p').tool, 'Other')
})
