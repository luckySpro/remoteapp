import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { dirname, join } from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { openRemote, readRemoteUsage, scanHostSessions, scanProjects, scanSessions, type StartSSH } from '../server/ssh.js'
import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { runClaude, type Run } from '../server/agent.js'
import { attachment, folders, storedPath } from '../server/files.js'
import type { Approval, TokenUsage } from '../shared.js'

function respond(
  res: ServerResponse,
  seq: number,
  model: string,
  tool?: { name: string; input: object },
  answer = 'Completed.',
) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  const event = (type: string, fields: object) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`)
  const usage = {
    input_tokens: 42,
    output_tokens: 4,
    cache_read_input_tokens: 10,
    cache_creation_input_tokens: 3,
  }
  event('message_start', {
    message: {
      id: `msg_test${seq}`,
      type: 'message',
      role: 'assistant',
      content: [],
      model,
      stop_reason: null,
      stop_sequence: null,
      usage,
    },
  })
  event('content_block_start', {
    index: 0,
    content_block: tool
      ? { type: 'tool_use', id: `toolu_test${seq}`, name: tool.name, input: {} }
      : { type: 'text', text: '' },
  })
  event('content_block_delta', {
    index: 0,
    delta: tool
      ? { type: 'input_json_delta', partial_json: JSON.stringify(tool.input) }
      : { type: 'text_delta', text: answer },
  })
  event('content_block_stop', { index: 0 })
  event('message_delta', {
    delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage,
  })
  event('message_stop', {})
  res.end()
}

test(
  'SSH harness: remote settings, file transfer, resume, usage, Auto, manual and plan permissions',
  { timeout: 40000, skip: process.platform === 'win32' },
  async (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'agentlive-sdk-')))
    const project = join(root, "project's demo"),
      home = join(root, 'remote-home'),
      bin = join(home, '.local', 'bin'),
      config = join(home, 'config'),
      dirs = folders(join(root, 'controller'), 'session')
    const out = join(home, '.agentlive', 'transfers', dirs.id, 'out')
    const bytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    )
    const file = attachment("样例's.png", bytes.length)
    for (const folder of [project, bin, config, join(dirs.input, file.id)])
      mkdirSync(folder, { recursive: true })
    const sdkDir = dirname(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk/core'))
    const cli = join(sdkDir, '..', 'claude-agent-sdk-' + process.platform + '-' + process.arch, 'claude')
    symlinkSync(cli, join(bin, 'claude'))
    const paths = [join(root, 'outside.txt'), join(project, 'denied.txt'), join(out, 'result.txt')]
    const image = join(home, '.agentlive', 'transfers', dirs.id, 'in', file.id, file.name)
    writeFileSync(join(dirs.input, file.id, file.name), bytes)
    writeFileSync(join(config, 'settings.json'), JSON.stringify({ model: 'claude-sonnet-4-5' }))
    const useZsh = existsSync('/bin/zsh')
    if (useZsh) writeFileSync(join(home, '.zshrc'),
      'echo "fixture banner"\nif [[ $FIXTURE_OAUTH == yes ]]; then export CLAUDE_CODE_OAUTH_TOKEN=dummy-only; fi\n')
    const visible = join(project, 'visible.txt')
    writeFileSync(visible, 'visible')
    writeFileSync(join(project, '.hidden-sample.txt'), 'sample')
    const tools = [
      ...paths.map((file_path) => ({ name: 'Write', input: { file_path, content: 'a local result' } })),
      { name: 'Glob', input: { pattern: '**/*.txt' } },
      { name: 'Read', input: { file_path: image } },
      { name: 'Read', input: { file_path: visible } },
      { name: 'Edit', input: { file_path: visible, old_string: 'visible', new_string: 'reviewed' } },
    ]
    let seq = 0,
      rejection = 0,
      resumed = false,
      sawImage = false,
      sawFile = false,
      sawHidden = false
    const requests: { model: string; effort?: string; tools: string[] }[] = []
    const actions: { name: string; input: object }[] = []
    const weeklyReset = Math.floor(Date.now() / 1000) + 60000
    const hourlyReset = weeklyReset - 50000
    const periods: { tag: '5h' | '7d'; fraction: number }[] = []
    let modelCalls = 0
    const server = createServer(async (req, res) => {
      if (req.url?.split('?')[0] !== '/v1/messages') {
        res.writeHead(404)
        res.end()
        return
      }
      modelCalls++
      let body = ''
      for await (const chunk of req) body += chunk
      if (rejection) {
        const type = rejection === 401 ? 'authentication_error' : 'not_found_error'
        res.writeHead(rejection, { 'content-type': 'application/json', 'x-should-retry': 'false' })
        res.end(
          JSON.stringify({
            type: 'error',
            error: { type, message: 'mock account details' },
          }),
        )
        return
      }
      const json = JSON.parse(body)
      if (!json.stream) {
        res.writeHead(400)
        res.end()
        return
      }
      // Claude Code can make a separate prediction request after the main response.
      if (/suggestion/i.test(JSON.stringify(json.messages.at(-1)))) {
        respond(res, 1000 + seq, json.model, undefined, 'run the unit tests')
        return
      }
      requests.push({
        model: json.model,
        effort: json.output_config?.effort,
        tools: json.tools.map((tool: { name: string }) => tool.name),
      })
      const history = JSON.stringify(json.messages)
      sawImage ||= history.includes('image/png')
      sawFile ||= history.includes('visible.txt')
      sawHidden ||= history.includes('hidden-sample')
      if (seq > tools.length) resumed = history.includes('First request')
      const period = periods.shift()
      if (period) {
        const { tag, fraction } = period
        const reset = String(tag === '5h' ? hourlyReset : weeklyReset)
        res.setHeader('anthropic-ratelimit-unified-status', 'allowed')
        res.setHeader('anthropic-ratelimit-unified-representative-claim', tag === '5h' ? 'five_hour' : 'seven_day')
        res.setHeader('anthropic-ratelimit-unified-reset', reset)
        res.setHeader('anthropic-ratelimit-unified-' + tag + '-status', 'allowed')
        res.setHeader('anthropic-ratelimit-unified-' + tag + '-utilization', String(fraction))
        res.setHeader('anthropic-ratelimit-unified-' + tag + '-reset', reset)
      }
      respond(res, seq, json.model, tools[seq++] ?? actions.shift())
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(() => {
      server.closeAllConnections()
      server.close()
    })
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    // Replace only the OpenSSH executable. Execute its real, quoted command with a
    // separate temporary HOME, an actual Claude CLI and a loopback-only model fixture.
    const commands: string[] = []
    const transport = (args: string[], signal: AbortSignal, environmentOAuth = false, savedCheck = false) => {
      assert.deepEqual(args.slice(-3, -1), ['--', 'dev@100.80.10.20'])
      assert.ok(
        args.includes('-T') &&
          args.includes('-oStrictHostKeyChecking=yes') &&
          args.includes('-oBatchMode=yes'),
      )
      const cmd = args.at(-1)!
      commands.push(cmd)
      return spawn('/bin/sh', ['-c', cmd], {
        cwd: home,
        signal,
        env: {
          HOME: home,
          PATH: '/usr/bin:/bin',
          ...(useZsh && { ZDOTDIR: home, SHELL: '/bin/zsh' }),
          CLAUDE_CONFIG_DIR: config,
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + address.port,
          ...(environmentOAuth
            ? {
                ...(useZsh ? { FIXTURE_OAUTH: 'yes' } : { CLAUDE_CODE_OAUTH_TOKEN: 'dummy-only' }),
                ...(savedCheck && { ANTHROPIC_API_KEY: 'dummy-only' }),
                HTTPS_PROXY: 'http://127.0.0.1:' + address.port,
                NO_PROXY: '127.0.0.1',
              }
            : { ANTHROPIC_API_KEY: 'dummy-only' }),
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          DISABLE_AUTOUPDATER: '1',
        },
      })
    }
    let resume = '',
      result = '',
      reply = ''
    const approvals: Approval[] = []
    const usage: TokenUsage[] = []
    const suggestions: string[] = []
    const run: Run = {
      agent: 'claude',
      mode: 'default',
      translated: false,
      remote: { address: 'dev@100.80.10.20', port: 22, project },
      dirs,
      files: [file],
      prompt: 'First request',
      controller: new AbortController(),
      usage: (report) => usage.push(report),
      suggest: (text) => suggestions.push(text),
      session: (id) => {
        resume = id
      },
      approve: async (request) => {
        approvals.push(request)
        return request.path === '会话下载 · result.txt' || request.path === '远端项目 · visible.txt'
      },
      delta: (text) => {
        reply += text
      },
      activity: (_, file) => {
        if (file) result = readFileSync(storedPath(dirs, file, false), 'utf8')
      },
    }
    const timer = setTimeout(() => run.controller.abort(), 35000)
    t.after(() => clearTimeout(timer))
    const ssh = await openRemote(run.remote, transport)
    assert.deepEqual(await ssh.checkLogin(), { loggedIn: true, userInstall: true })
    assert.equal(modelCalls, 0, 'checking login must not send a model request')
    const endpoint = { address: run.remote.address, port: run.remote.port, terminal: useZsh }
    assert.deepEqual(await readRemoteUsage(endpoint, t.signal, 'ssh', transport),
      { windows: [], unavailable: 'session' }, 'no plan for API keys')
    const usageCommand = commands.pop()!
    for (const arg of ['--safe-mode', '--setting-sources=user', '--no-session-persistence', '--strict-mcp-config',
      '--tools=', '--permission-mode=dontAsk']) assert.ok(usageCommand.includes(arg))
    assert.equal(usageCommand.includes('-lic'), useZsh)
    assert.ok(!usageCommand.includes(project))
    const terminalLogin: StartSSH = (args, signal) => transport(args, signal, true)
    assert.deepEqual(await readRemoteUsage(endpoint, t.signal, 'ssh', terminalLogin),
      { windows: [], unavailable: 'environmentOAuth' }, 'an environment OAuth login may have no plan access')
    assert.equal(commands.pop(), usageCommand, 'normal checks keep the remote login')
    // Keep an isolated dummy credential for the CLI when the fixture OAuth is unset.
    const savedLogin: StartSSH = (args, signal) => transport(args, signal, true, true)
    assert.deepEqual(await readRemoteUsage(endpoint, t.signal, 'saved', savedLogin),
      { windows: [], unavailable: 'session' }, 'saved checks do not use shell OAuth')
    const savedCommand = commands.pop()!
    assert.notEqual(savedCommand, usageCommand)
    assert.match(savedCommand, /unset CLAUDE_CODE_OAUTH_TOKEN[\s\S]*auth status <\/dev\/null >\/dev\/null 2>&1[\s\S]*exec "\$cli"/)
    assert.doesNotMatch(savedCommand, /unlock-keychain|auth login/)
    assert.doesNotMatch(usageCommand, /auth status|unset CLAUDE_CODE_OAUTH_TOKEN/)
    assert.deepEqual(await readRemoteUsage(endpoint, t.signal, 'ssh', terminalLogin),
      { windows: [], unavailable: 'environmentOAuth' }, 'the next default check still uses shell OAuth')
    assert.equal(commands.pop(), usageCommand)
    // Claude may initialize its projects directory without saving a session.
    const history = join(config, 'projects')
    if (existsSync(history)) {
      const entries = readdirSync(history, { recursive: true, encoding: 'utf8' })
      assert.ok(!entries.some((name) => name.endsWith('.jsonl')), 'no transcript')
    }
    assert.equal(existsSync(join(home, '.agentlive')), false, 'no file transfer for a usage check')
    assert.equal(modelCalls, 0, 'checking usage must not send a model request')
    assert.equal(await runClaude(run, transport), undefined, 'no rate data is not a zero reading')
    assert.deepEqual(readFileSync(image), bytes)
    assert.equal(existsSync(paths[0]), false)
    assert.equal(existsSync(paths[1]), false)
    assert.deepEqual(approvals.map((a) => a.path), [
      '远端项目 · denied.txt', '会话下载 · result.txt', '远端项目 · visible.txt',
    ])
    assert.equal(readFileSync(visible, 'utf8'), 'reviewed')
    assert.equal(result, 'a local result')
    assert.equal(reply, 'Completed.')
    assert.ok(resume)
    // Discover real CLI-created history in the isolated remote home, not the controller's SDK home.
    const beforeScan = seq
    const projects = await scanProjects(endpoint, transport)
    assert.deepEqual(projects.items.map((entry) => entry.path), [project])
    const catalog = await scanSessions({ ...run.remote, terminal: useZsh }, '', transport)
    assert.deepEqual(catalog.items.map((entry) => entry.id), [resume])
    const all = await scanHostSessions(endpoint, transport)
    assert.deepEqual(all.items, catalog.items.map((entry) => ({ ...entry, path: project })))
    assert.doesNotMatch(JSON.stringify([catalog, all]), /First request|Completed\.|dummy-only/)
    assert.equal(seq, beforeScan, 'discovery must not contact the model')
    writeFileSync(join(config, 'settings.json'), JSON.stringify({ model: 'claude-haiku-4-5' }))
    const next = { ...run.remote, terminal: useZsh }
    const started = Date.now()
    periods.push({ tag: '7d', fraction: 0.08 })
    const limits = await runClaude(
      { ...run, remote: next, files: [], resume: catalog.items[0].id, prompt: 'Follow up' }, terminalLogin)
    assert.ok(limits && limits[0].reportedAt >= started && limits[0].reportedAt <= Date.now())
    assert.deepEqual(limits, [{ label: '7 天', used: 8, resetsAt: weeklyReset * 1000, reportedAt: limits[0].reportedAt }])
    assert.ok(suggestions.includes('run the unit tests'), JSON.stringify(suggestions))
    const launches = commands.filter((c) => c.includes('exec "$cli"'))
    assert.equal(launches.length, 2)
    assert.equal(launches[1].includes('-lic'), useZsh)
    assert.ok(launches.every((cmd) => cmd.includes('--safe-mode') && cmd.includes('--setting-sources=user')))
    assert.ok(
      !commands.some((c) => /dummy-only|First request|Follow up|--model|--effort|ANTHROPIC_|controller\//.test(c)),
    )
    assert.ok(launches[1].includes('--resume') && launches[1].includes(resume))
    assert.ok(sawFile, 'Glob must return normal files')
    assert.ok(!sawHidden, 'Glob must filter hidden paths')
    assert.ok(sawImage, 'Read must forward the image block')
    assert.ok(resumed)
    assert.ok(requests.slice(0, -1).every((r) => r.model === 'claude-sonnet-4-5'))
    assert.equal(requests.at(-1)?.model, 'claude-haiku-4-5')
    assert.equal(reply, 'Completed.Completed.')
    assert.deepEqual(
      usage,
      [tools.length + 1, 1].map<TokenUsage>((n, i) => ({
        reportedModel: i === 0 ? 'claude-sonnet-4-5' : 'claude-haiku-4-5',
        input: n * 42,
        output: n * 4,
        cacheRead: n * 10,
        cacheWrite: n * 3,
        total: n * 59,
      })),
    )
    const follow = { ...run, files: [], resume, prompt: 'Switch model' }
    await runClaude({ ...follow, model: 'opus', effort: 'xhigh' }, transport)
    assert.equal(resumed, true)
    assert.match(requests.at(-1)!.model, /^claude-opus-/)
    assert.equal(requests.at(-1)!.effort, 'xhigh')
    assert.equal(usage.at(-1)?.reportedModel, requests.at(-1)?.model)
    assert.equal(usage.at(-1)?.reportedEffort, 'xhigh')
    assert.equal(usage.at(-1)?.total, 59)
    const override = commands.at(-1)!
    assert.match(override, /--model/)
    assert.match(override, /--effort/)
    assert.ok(override.includes('--safe-mode') && override.includes('--resume') && override.includes(resume))
    const opus = requests.at(-1)!.model
    await runClaude(follow, transport)
    // With no explicit --model, the remote CLI can keep the resumed session's model.
    assert.doesNotMatch(commands.at(-1)!, /--model|--effort/)
    assert.equal(requests.at(-1)?.model, opus)
    assert.notEqual(requests.at(-1)?.effort, 'xhigh')
    assert.ok(requests.at(-1)?.effort, 'the remote CLI chose a default for Opus without --effort')
    assert.equal(usage.at(-1)?.reportedEffort, requests.at(-1)?.effort)
    const optional = () => requests.at(-1)!.tools.filter((name) =>
      ['Bash', 'WebFetch', 'WebSearch', 'Agent'].includes(name),
    ).sort()
    await runClaude({ ...follow, effort: 'low', mode: 'plan' }, transport)
    assert.deepEqual(optional(), [])
    assert.doesNotMatch(commands.at(-1)!, /--model/)
    assert.equal(requests.at(-1)?.model, opus)
    assert.equal(requests.at(-1)?.effort, 'low')
    assert.equal(usage.at(-1)?.reportedEffort, 'low')
    // A remote cap can make the applied level differ from the explicit request.
    writeFileSync(join(config, 'settings.json'), JSON.stringify({ model: 'claude-haiku-4-5', maxEffortLevel: 'medium' }))
    await runClaude({ ...follow, model: 'opus', effort: 'xhigh' }, transport)
    assert.equal(requests.at(-1)?.effort, 'medium')
    assert.equal(usage.at(-1)?.reportedEffort, 'medium')
    writeFileSync(join(config, 'settings.json'), JSON.stringify({ model: 'claude-haiku-4-5' }))
    await runClaude({ ...follow, model: 'sonnet' }, transport)
    assert.deepEqual(optional(), ['Bash', 'WebFetch', 'WebSearch'])
    assert.doesNotMatch(commands.at(-1)!, /--effort/)
    assert.match(requests.at(-1)!.model, /^claude-sonnet-/)
    assert.equal(resumed, true)
    await runClaude({ ...run, files: [], prompt: 'New conversation' }, transport)
    assert.equal(requests.at(-1)?.model, 'claude-haiku-4-5')
    assert.equal(requests.at(-1)?.effort, undefined)
    assert.equal(usage.at(-1)?.reportedEffort, undefined)
    assert.deepEqual(optional(), ['Bash', 'WebFetch', 'WebSearch'])
    const command = 'printf "%s\\n" reviewed > approved.txt'
    const denied = 'printf "not allowed" > rejected.txt'
    const activity: string[] = []
    const reviewed: Approval[] = []
    const enabled: Run = {
      ...follow,
      resume,
      approve: async (request) => {
        reviewed.push(request)
        return request.tool === 'Bash' && request.detail === command
      },
      activity: (text) => activity.push(text),
    }
    actions.push(
      { name: 'Bash', input: { command: 'pwd' } },
      { name: 'Bash', input: { command: denied, description: 'Do not run' } },
      { name: 'Bash', input: { command, description: 'Write a small fixture' } },
      { name: 'WebSearch', input: { query: 'AgentLive fixture' } },
      { name: 'WebFetch', input: { url: 'https://example.invalid/', prompt: 'Find the title' } },
    )
    // Multiple calls within one real CLI turn report weekly, hourly, then weekly again.
    periods.push({ tag: '7d', fraction: 0.1 }, { tag: '5h', fraction: 0.2 }, { tag: '7d', fraction: 0.3 })
    const combined = await runClaude({ ...enabled, remote: next }, terminalLogin)
    assert.ok(combined && combined.length === 2)
    assert.deepEqual(combined.map(({ label, used, resetsAt }) => ({ label, used, resetsAt })), [
      { label: '5 小时', used: 20, resetsAt: hourlyReset * 1000 },
      { label: '7 天', used: 30, resetsAt: weeklyReset * 1000 },
    ])
    assert.ok(combined[0].reportedAt <= combined[1].reportedAt)
    assert.deepEqual(optional(), ['Bash', 'WebFetch', 'WebSearch'])
    assert.deepEqual(reviewed.map((a) => a.detail), [
      'pwd', denied, command, 'AgentLive fixture', 'https://example.invalid/\n\nFind the title',
    ], JSON.stringify(activity))
    assert.equal(new Set(reviewed.map((a) => a.id)).size, 5)
    assert.equal(existsSync(join(project, 'rejected.txt')), false)
    assert.equal(readFileSync(join(project, 'approved.txt'), 'utf8'), 'reviewed\n')
    assert.ok(!activity.some((line) => line.includes('未提供') || line.includes('fixture') || line.includes('printf')))
    assert.ok(!commands.some((cmd) => cmd.includes('approved.txt') || cmd.includes('rejected.txt')))
    const planPath = join(project, 'not-in-plan.txt')
    actions.push(
      { name: 'Bash', input: { command: denied } },
      { name: 'Write', input: { file_path: planPath, content: 'must not be written' } },
    )
    await runClaude({ ...enabled, mode: 'plan' }, transport)
    assert.deepEqual(optional(), [])
    assert.ok(!requests.at(-1)!.tools.some((name) => name === 'Write' || name === 'Edit'))
    assert.equal(existsSync(planPath), false)
    assert.equal(reviewed.length, 5)
    assert.equal(existsSync(join(project, 'rejected.txt')), false)
    const auto: Run = {
      ...enabled,
      mode: 'auto',
      model: 'sonnet',
      prompt: 'List the current directory path and create an example text file.',
    }
    const autoPath = join(project, 'auto.txt')
    actions.push(
      { name: 'Bash', input: { command: 'pwd' } },
      { name: 'Write', input: { file_path: paths[0], content: 'not in project' } },
      { name: 'Write', input: { file_path: autoPath, content: 'native write' } },
    )
    await runClaude(auto, transport)
    assert.equal(usage.at(-1)?.reportedEffort, requests.at(-1)?.effort)
    assert.deepEqual(optional(), ['Bash', 'WebFetch', 'WebSearch'])
    assert.equal(reviewed.length, 5, 'native safe actions should not need manual approval')
    assert.ok(activity.includes('已调用 · 运行命令'), JSON.stringify(activity))
    assert.equal(existsSync(paths[0]), false)
    assert.equal(existsSync(autoPath), true, JSON.stringify(activity))
    assert.equal(readFileSync(autoPath, 'utf8'), 'native write')
    const autoLaunch = commands.filter((c) => c.includes('exec "$cli"')).at(-1)!
    assert.match(autoLaunch, /--permission-mode[^a-z]+auto/)
    assert.doesNotMatch(autoLaunch, /bypassPermissions|--dangerously-skip-permissions|--allowedTools/)
    writeFileSync(join(config, 'settings.json'), JSON.stringify({
      model: 'claude-haiku-4-5',
      permissions: { deny: ['Bash(printf:*)'] },
    }))
    actions.push({ name: 'Bash', input: { command: denied } })
    await runClaude({ ...auto, prompt: 'Write the rejected sample with printf.' }, transport)
    assert.equal(existsSync(join(project, 'rejected.txt')), false)
    assert.equal(reviewed.length, 5)
    assert.ok(activity.includes('Claude Code 已拒绝 · Bash'), JSON.stringify(activity))
    writeFileSync(join(config, 'settings.json'), JSON.stringify({
      model: 'claude-haiku-4-5',
      permissions: { ask: ['Bash(printf:*)', 'WebSearch', 'WebFetch'] },
    }))
    actions.push({ name: 'Bash', input: { command: denied } })
    await runClaude({ ...auto, prompt: 'Check the command that needs review.' }, transport)
    assert.equal(reviewed.length, 6, JSON.stringify(activity))
    assert.equal(reviewed.at(-1)?.detail, denied)
    assert.equal(existsSync(join(project, 'rejected.txt')), false)
    writeFileSync(join(project, 'approved.txt'), 'awaiting review')
    actions.push({ name: 'Bash', input: { command } })
    await runClaude({ ...auto, prompt: 'Check the command before approving it once.' }, transport)
    assert.equal(reviewed.length, 7, JSON.stringify(activity))
    assert.equal(reviewed.at(-1)?.detail, command)
    assert.equal(readFileSync(join(project, 'approved.txt'), 'utf8'), 'reviewed\n')
    actions.push(
      { name: 'WebSearch', input: { query: 'AgentLive fixture' } },
      { name: 'WebFetch', input: { url: 'https://example.invalid/', prompt: 'Find the title' } },
    )
    await runClaude({ ...auto, prompt: 'Check web tools that require approval.' }, transport)
    assert.deepEqual(reviewed.slice(7).map((a) => a.detail), [
      'AgentLive fixture', 'https://example.invalid/\n\nFind the title',
    ], JSON.stringify(activity))
    assert.ok(!activity.some((line) => /fixture|example\.invalid|printf/.test(line)))
    writeFileSync(join(config, 'settings.json'), JSON.stringify({
      permissions: { disableAutoMode: 'disable' },
    }))
    await assert.rejects(runClaude({ ...auto, prompt: 'Check Auto availability.' }, transport), {
      message: /Auto.*手动/,
    })
    writeFileSync(join(config, 'settings.json'), JSON.stringify({ model: 'claude-haiku-4-5' }))
    // Start a standalone CLI conversation outside AgentLive, then resume using only scanned metadata.
    const standalone = crypto.randomUUID()
    const child = ssh.claude([
      '--safe-mode', '--setting-sources', 'user', '--session-id', standalone, '--name', 'Standalone demo',
      '-p', 'First request from the standalone CLI',
    ], run.controller.signal)
    child.stdout.resume()
    child.stdin.end()
    const [exit] = await once(child, 'close', { signal: run.controller.signal })
    assert.equal(exit, 0)
    const native = await scanSessions(next, standalone, transport)
    assert.deepEqual(native.items.map(({ id, title }) => ({ id, title })), [
      { id: standalone, title: 'Standalone demo' },
    ])
    resumed = false
    await runClaude({ ...follow, resume: native.items[0].id, prompt: 'Continue from the controller' }, transport)
    assert.equal(resumed, true, 'the remote CLI must supply the original conversation to the model')
    rejection = 404
    await assert.rejects(runClaude({ ...follow, model: 'sonnet' }, transport), {
      message: /model_not_found.*模型与级别/,
    })
    rejection = 401
    await assert.rejects(runClaude({ ...run, files: [], prompt: 'Test authorization' }, transport), {
      message: /^远端 Claude Code 认证失败（authentication_failed）。.*SSH.*登录状态。$/,
    })
    assert.doesNotMatch(reply, /mock account details/)
  },
)
