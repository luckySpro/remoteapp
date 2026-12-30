import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { sshNotices, type ClaudePlanUsage, type Host } from '../shared.js'
import { PlanLimits } from '../src/HostHeading.js'
import { Projects } from '../src/Projects.js'
import { conversationLimits, planUsage, supplementUsage } from '../server/usage.js'
import { readRemoteUsage, type StartSSH } from '../server/ssh.js'

const host = { address: 'test@100.90.80.70', port: 2222 }
const report = {
  rate_limits_available: true,
  subscription_type: 'max',
  rate_limits: {
    five_hour: { utilization: 38, utilization_precise: 37.8, resets_at: '2026-12-31T18:10:00+08:00' },
    seven_day: { utilization: 100, utilization_precise: 99.9, resets_at: null },
    seven_day_sonnet: { utilization: 0, resets_at: null },
    seven_day_opus: null,
    seven_day_oauth_apps: { utilization: null, resets_at: '2027-01-01T00:00:00Z' },
    model_scoped: [{ display_name: 'Fable', utilization: 14, resets_at: null }],
    extra_usage: { is_enabled: true, utilization: 42, monthly_limit: 10000, used_credits: 4200, currency: 'USD' },
  },
  account: 'redacted fixture',
  behaviors: { recommendation: 'not a limit' },
  session: { total_cost_usd: 30, model_usage: {} },
}

test('only plan windows leave the SDK boundary, ignoring unrelated spending fields', () => {
  assert.deepEqual(planUsage(report), {
    plan: 'Max',
    windows: [
      { label: '5 小时', used: 37.8, resetsAt: Date.parse('2026-12-31T10:10:00Z') },
      { label: '7 天', used: 100, resetsAt: null },
      { label: '7 天 · Sonnet', used: 0, resetsAt: null },
      { label: '7 天 · OAuth 应用', used: null, resetsAt: Date.parse('2027-01-01T00:00:00Z') },
      { label: '7 天 · Fable', used: 14, resetsAt: null },
    ],
  })
  assert.deepEqual(planUsage({ ...report, rate_limits_available: false }),
    { plan: 'Max', windows: [], unavailable: 'session' })
  assert.deepEqual(planUsage({ ...report, rate_limits: null, subscription_type: null }), { windows: [] })
  assert.deepEqual(planUsage({ ...report, rate_limits: { extra_usage: { utilization: 150 } } }),
    { plan: 'Max', windows: [] })
  assert.deepEqual(planUsage({ ...report, rate_limits: { ...report.rate_limits, extra_usage: 'ignored' } }, true),
    planUsage(report))
})

test('unknown and malformed usage data never become a made-up allowance or reset', () => {
  const sample = (five_hour: object) => planUsage({ ...report, rate_limits: { five_hour } })
  assert.deepEqual(sample({ utilization: null, resets_at: null }).windows,
    [{ label: '5 小时', used: null, resetsAt: null }])
  for (const bad of [{ utilization: -1 }, { utilization: 101 }, { resets_at: 'not a date' }, { utilization: '20' }])
    assert.throws(() => sample(bad), /无法识别/)
  assert.throws(() => planUsage({ unexpected: true }), /无法识别/)
})

test('dialogue windows use fractions and seconds; a weekly-only event is not a 5-hour limit', () => {
  const now = Date.parse('2099-12-29T18:00:00.123Z')
  const reset = Date.parse('2099-12-31T10:00:00Z')
  const week = { utilization: 0.08, resetsAt: reset / 1000, status: 'allowed' }
  const recent = conversationLimits({
    unifiedWindows: { seven_day: week, overage: week, unknown: week },
    rateLimitType: 'five_hour', status: 'allowed_warning', utilization: 0.9, resetsAt: week.resetsAt, other: 'not for storage',
  }, now)
  assert.deepEqual(recent, [{ label: '7 天', used: 8, resetsAt: reset, reportedAt: now }])
  const empty = planUsage({ rate_limits_available: false, rate_limits: null }, true)
  const usage = supplementUsage(empty, recent, now + 3600000)
  assert.deepEqual(usage, { windows: [
    { label: '7 天', used: 8, resetsAt: reset, reportedAt: now },
  ] })
  assert.deepEqual(supplementUsage(empty, recent, week.resetsAt * 1000), { ...empty, conversation: 'expired' })
  assert.deepEqual(empty, { windows: [], unavailable: 'environmentOAuth' })
  const html = renderToStaticMarkup(createElement(PlanLimits, { usage }))
  assert.match(html, /已用 8% · <strong>剩余 92%/)
  assert.match(html, /来自最近对话 · .* 采集/)
  assert.ok(html.includes(new Date(now).toISOString()) && html.includes(new Date(week.resetsAt * 1000).toISOString()))
  assert.doesNotMatch(html, /5 小时|余额|OAuth|未返回|overage/)
})

test('only valid, unexpired dialogue rows are kept, without inferring a rate from a partial claim', () => {
  const now = 1800000000000
  const hour = { utilization: 0, resetsAt: 1800007200 }
  const week = { utilization: 1, resetsAt: 1800123456 }
  for (const raw of [null, {}, { ...week, rateLimitType: 'seven_day' }, { unifiedWindows: null },
    { unifiedWindows: { other: week } }]) assert.equal(conversationLimits(raw, now), undefined)
  for (const bad of [null, {}, { utilization: 0.1 }, { resetsAt: week.resetsAt },
    ...[-1, 1.1, '0.3', null, NaN].map((utilization) => ({ ...hour, utilization })),
    ...[0, now / 1000, now / 1000 - 1, now + 10000, 1800000001.1, Infinity].map((resetsAt) => ({ ...hour, resetsAt }))]) {
    assert.equal(conversationLimits({ unifiedWindows: { five_hour: bad } }, now), undefined)
    assert.deepEqual(conversationLimits({ unifiedWindows: { five_hour: bad, seven_day: week } }, now),
      [{ label: '7 天', used: 100, resetsAt: week.resetsAt * 1000, reportedAt: now }])
  }
  const both = conversationLimits({ unifiedWindows: { five_hour: hour, seven_day: week } }, now)
  assert.deepEqual(both?.map((w) => w.used), [0, 100])
  assert.deepEqual(supplementUsage({ windows: [] }, both, hour.resetsAt * 1000).windows,
    [{ label: '7 天', used: 100, resetsAt: week.resetsAt * 1000, reportedAt: now }])
})

test('SDK single-window reports need a specific subscription period, status, fraction and reset', () => {
  const now = 1800000000000
  const data = { status: 'allowed_warning', utilization: 0.842, resetsAt: 1800100000, rateLimitType: 'seven_day' }
  for (const [rateLimitType, label] of [
    ['five_hour', '5 小时'], ['seven_day', '7 天'], ['seven_day_sonnet', '7 天 · Sonnet'], ['seven_day_opus', '7 天 · Opus'],
  ]) {
    assert.deepEqual(conversationLimits({ ...data, rateLimitType, unrelated: 'discard' }, now),
      [{ label, used: 84.2, resetsAt: data.resetsAt * 1000, reportedAt: now }])
  }
  for (const invalid of [
    { rateLimitType: 'overage' }, { rateLimitType: 'seven_day_overage_included' }, { rateLimitType: 'other' },
    { rateLimitType: undefined }, { status: 'other' }, { utilization: undefined }, { utilization: 84 },
    { resetsAt: undefined }, { resetsAt: now }, { resetsAt: now / 1000 },
    { unifiedWindows: null }, { unifiedWindows: { seven_day: {} } },
  ]) assert.equal(conversationLimits({ ...data, ...invalid }, now), undefined)
})

test('one turn keeps the latest valid report per period, with distinct collection and reset times', () => {
  const now = 1800000000000
  const week = { status: 'allowed', rateLimitType: 'seven_day', utilization: 0.1, resetsAt: 1800100000 }
  const early = conversationLimits(week, now)
  const hour = { utilization: 0.125, resetsAt: 1800007200 }
  const both = conversationLimits({ unifiedWindows: { five_hour: hour } }, now + 5, early)
  const latest = conversationLimits({ unifiedWindows: { seven_day: { ...week, utilization: 0.19 } } }, now + 20, both)
  assert.deepEqual(latest, [
    { label: '5 小时', used: 12.5, resetsAt: hour.resetsAt * 1000, reportedAt: now + 5 },
    { label: '7 天', used: 19, resetsAt: week.resetsAt * 1000, reportedAt: now + 20 },
  ])
  assert.deepEqual(conversationLimits({ status: 'allowed' }, now + 40, latest), latest)
  assert.deepEqual(supplementUsage({ windows: [] }, latest, now + 50), { windows: latest })
  assert.deepEqual(supplementUsage({ windows: [] }, latest, hour.resetsAt * 1000).windows, latest?.slice(1))
})

test('manual readings win and only a missing window in the same period can be supplemented', () => {
  const now = 1800000000000
  const recent = conversationLimits({ unifiedWindows: {
    five_hour: { utilization: 0.29, resetsAt: 1800007200 },
    seven_day: { utilization: 0.081, resetsAt: 1800123456 },
  } }, now)
  const first = { label: '5 小时', used: 0, resetsAt: null }
  const weekly = { label: '7 天', used: 8.1, resetsAt: 1800123456000, reportedAt: now }
  for (const other of [[], [{ label: '7 天', used: null, resetsAt: null }],
    [{ label: '7 天', used: null, resetsAt: weekly.resetsAt }]]) {
    const direct = { plan: 'Max', windows: [first, ...other] }
    assert.deepEqual(supplementUsage(direct, recent, now), { plan: 'Max', windows: [first, weekly] })
  }
  const conflict = { windows: [first, { label: '7 天', used: null, resetsAt: weekly.resetsAt + 1 }] }
  assert.deepEqual(supplementUsage(conflict, recent, now), conflict)
  assert.deepEqual(supplementUsage(planUsage(report), recent, now), planUsage(report))
})

test('the host manager offers one manual usage check per local host, never per project or on Serve', () => {
  const machine: Host = {
    ...host, name: '开发机', id: 'main', etag: '"v1"',
    projects: ['demo', 'second'].map((name) => ({ id: name, name, running: 0, approvals: 0 })),
  }
  const render = (local: boolean) => renderToStaticMarkup(createElement(Projects, {
    initial: 'settings', info: { local, platform: 'fixture', hosts: [machine] }, current: 'demo',
    loginCheck: null, choose: () => assert.fail(), close: () => assert.fail(),
  }))
  const html = render(true)
  assert.equal(html.match(/aria-label="开发机 查看用量"/g)?.length, 1)
  assert.doesNotMatch(html, /刷新用量|已用|现金余额/)
  assert.doesNotMatch(render(false), /查看用量|刷新用量|现金余额/)
})

test('plan limits show local reset times and remaining percent, not cash or stale percentages', () => {
  const render = (usage: ClaudePlanUsage) => renderToStaticMarkup(createElement(PlanLimits, { usage }))
  const resetsAt = Date.parse('2099-01-01T23:30:00Z')
  const html = render({ windows: [
    { label: '5 小时', used: 37.8, resetsAt },
    { label: '7 天', used: 100, resetsAt: null },
    { label: '7 天 · Opus', used: 0, resetsAt: null },
  ] })
  assert.match(html, /已用 37.8% · <strong>剩余 62.2%/)
  assert.match(html, /已用 100% · <strong>剩余 0%/)
  assert.match(html, /已用 0% · <strong>剩余 100%/)
  assert.doesNotMatch(html, /额外月度用量|余额|额度不可用/)
  assert.ok(html.includes(new Date(resetsAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) + ' 重置'))
  const partial = render({ windows: [
    { label: '7 天', used: null, resetsAt: null },
    { label: '5 小时', used: 48, resetsAt: 1, reportedAt: 0 },
  ] })
  assert.match(partial, /用量未提供.*重置时间未提供/)
  assert.match(partial, /已过重置时间，请刷新/)
  assert.doesNotMatch(partial, /%|<progress|Invalid Date|额外月度用量|余额|来自最近对话/)
})

test('missing limits explain how to see normal dialogue reports, not a zero or wrong login', () => {
  const render = (usage: ClaudePlanUsage) => renderToStaticMarkup(createElement(PlanLimits, { usage }))
  const data = { subscription_type: null, rate_limits_available: false, rate_limits: null }
  const env = render(planUsage(data, true))
  const generic = render(planUsage(data))
  const empty = render(planUsage({ ...data, rate_limits_available: true }, true))
  assert.match(env, /终端环境中的 OAuth/)
  for (const html of [env, generic, empty]) assert.match(html, /查询未返回订阅额度.*AgentLive 正常对话.*刷新/)
  assert.doesNotMatch(generic + empty, /OAuth/)
  assert.doesNotMatch(env + generic + empty, /API Key|未登录|重新登录|余额|月度|%|<progress/)
  const saved = renderToStaticMarkup(createElement(PlanLimits, { usage: planUsage(data), login: 'saved' }))
  assert.match(saved, /登录检查通过.*未返回订阅用量周期/)
  assert.doesNotMatch(saved, /正常对话|最近对话|未登录|重新登录|%|<progress/)
  const expired = render({ windows: [], conversation: 'expired' })
  const unreported = render({ windows: [], conversation: 'unreported' })
  assert.match(expired, /对话回报已过重置时间/)
  assert.match(unreported, /正常对话也没有回报/)
  assert.doesNotMatch(expired + unreported, /正常对话后|已用|剩余|<progress/)
})

test('saved-login diagnostics offer a fixed command for the user’s own terminal, never a password form', () => {
  const html = renderToStaticMarkup(createElement(PlanLimits, {
    usage: { windows: [], unavailable: 'noSavedLogin' }, login: 'saved',
  }))
  assert.match(html, /本次 SSH 连接中，Claude 未检测到可用的已保存登录/)
  assert.match(html, /钥匙串可能/)
  assert.match(html, /<details[^>]*><summary>在远端 Mac 终端核对/)
  assert.ok(html.includes('security unlock-keychain ~/Library/Keychains/login.keychain-db &amp;&amp; env -u CLAUDE_CODE_OAUTH_TOKEN claude -p /usage'))
  assert.match(html, /复制命令.*只在终端显示.*另建 SSH/)
  assert.doesNotMatch(html, /<input|<form|<textarea|登录检查通过|登录已失效|重新登录|对话回报|<progress/)
})

// Replace OpenSSH with a local process that accepts only the two SDK control
// requests. No real login, network request or session input is needed.
test('usage checks use only initialize + get_usage and never transmit account details', { timeout: 8000 }, async (t) => {
  for (const { account, usage, expected, saved, terminal = false } of [
    { account: {}, usage: report, expected: planUsage(report) },
    { account: {}, usage: report, expected: planUsage(report), saved: true },
    { account: {}, usage: report, expected: planUsage(report), saved: true, terminal: true },
    {
      terminal: true,
      account: { apiProvider: 'firstParty', tokenSource: 'CLAUDE_CODE_OAUTH_TOKEN', email: 'private@example.invalid' },
      usage: { rate_limits_available: false, subscription_type: null, rate_limits: null },
      expected: { windows: [], unavailable: 'environmentOAuth' },
    },
    {
      account: { apiProvider: 'firstParty', tokenSource: 'none' },
      usage: { rate_limits_available: false, subscription_type: null, rate_limits: null },
      expected: { windows: [], unavailable: 'session' },
    },
  ]) {
    let closed: Promise<unknown[]> | undefined
    const fake: StartSSH = (args, signal) => {
      assert.deepEqual(args.slice(-5, -1), ['-p', '2222', '--', host.address])
      assert.ok(args.includes('-oStrictHostKeyChecking=yes'))
      const cmd = args.at(-1)!
      assert.equal(cmd.includes('-lic'), terminal)
      assert.equal(cmd.includes('unset CLAUDE_CODE_OAUTH_TOKEN\n'), !!saved)
      assert.equal(cmd.includes('auth status </dev/null >/dev/null 2>&1'), !!saved)
      assert.doesNotMatch(cmd, /unlock-keychain|\.zshrc|\.bashrc|auth login/)
      if (saved) {
        assert.ok(cmd.indexOf('unset CLAUDE_CODE_OAUTH_TOKEN') > cmd.indexOf('-lic'))
        assert.ok(cmd.indexOf('unset CLAUDE_CODE_OAUTH_TOKEN') < cmd.indexOf('auth status'))
        assert.ok(cmd.indexOf('auth status') < cmd.indexOf('exec "$cli"'))
      }
      const script = `
        const lines = require('node:readline').createInterface({ input: process.stdin })
        const expected = ['initialize', 'get_usage']
        lines.on('line', line => {
          const { type, request, request_id } = JSON.parse(line)
          if (type !== 'control_request' || request.subtype !== expected.shift()) process.exit(11)
          const usage = request.subtype === 'get_usage'
          if (usage && request.skip_behaviors !== true) process.exit(12)
          const response = usage ? ${JSON.stringify(usage)} : ${JSON.stringify({ account })}
          console.log(JSON.stringify({type:'control_response',response:{subtype:'success',request_id,response}}))
        })
        lines.on('close', () => { if (expected.length) process.exitCode = 13 })
      `
      const child = spawn(process.execPath, ['-e', script], { signal, timeout: 4500, env: {} })
      closed = once(child, 'close')
      return child
    }
    assert.deepEqual(await readRemoteUsage({ ...host, terminal }, t.signal, saved ? 'saved' : 'ssh', fake), expected)
    assert.deepEqual(await closed, [0, null])
  }
})

test('a saved login absent in the query SSH connection stops before get_usage', {
  skip: process.platform === 'win32', timeout: 5000,
}, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'agentlive-no-login-'))
  const bin = join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  symlinkSync('/usr/bin/false', join(bin, 'claude'))
  let launches = 0
  const local: StartSSH = (args, signal) => {
    launches++
    return spawn('/bin/sh', ['-c', args.at(-1)!], {
      cwd: home, env: { HOME: home, PATH: bin }, signal, timeout: 3000,
    })
  }
  assert.deepEqual(await readRemoteUsage(host, t.signal, 'saved', local), { windows: [], unavailable: 'noSavedLogin' })
  assert.equal(launches, 1)
})

test('usage checks surface SSH failures, hide CLI output and cancel when the client leaves', { timeout: 8000 }, async (t) => {
  const start = (code: string): StartSSH => (_, signal) =>
    spawn(process.execPath, ['-e', code], { signal, env: {}, timeout: 3500 })
  await assert.rejects(readRemoteUsage(host, t.signal, 'ssh', start('process.exit(255)')), { message: sshNotices.connection })
  await assert.rejects(readRemoteUsage(host, t.signal, 'saved', start('process.exit(255)')), { message: sshNotices.connection })
  await assert.rejects(readRemoteUsage(host, t.signal, 'saved', start('process.exit(49)')), /无法确认已保存的登录状态/)
  await assert.rejects(readRemoteUsage(host, t.signal, 'saved', start('console.error("private detail");process.exit(1)')),
    (e: Error) => e.message.includes('/usage') && !e.message.includes('private detail'))
  const cancel = new AbortController()
  let closed: Promise<unknown> | undefined
  const hanging: StartSSH = (args, signal) => {
    const proc = start('process.stdin.resume()')(args, signal)
    closed = new Promise((resolve) => proc.once('close', resolve))
    proc.once('spawn', () => cancel.abort())
    return proc
  }
  await assert.rejects(readRemoteUsage(host, cancel.signal, 'saved', hanging), { name: 'AbortError' })
  await closed
})
