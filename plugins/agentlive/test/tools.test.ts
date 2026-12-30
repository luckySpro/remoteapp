import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { toolPath } from '../server/remote.js'
import { reviewTool } from '../server/tools.js'
import { DEFAULT_MODE, PERMISSION_MODES } from '../shared.js'
import { ApprovalCard, ModePicker } from '../src/ToolControls.js'

const project = '/work/demo'
const cwd = project + '/scripts'
const command = '.venv/bin/python demo.py --sample\nprintf "<script>data</script>"'

test('Asking first is the initial mode and no bypass option is presented', () => {
  assert.equal(DEFAULT_MODE, 'default')
  assert.deepEqual(PERMISSION_MODES, ['auto', 'default', 'plan'])
  const html = renderToStaticMarkup(createElement(ModePicker, {
    claude: true,
    mode: DEFAULT_MODE, disabled: false, change: () => assert.fail(),
  }))
  assert.match(html, /aria-pressed="true"[^>]*>手动<\/button>/)
  assert.match(html, />Auto<\/button>.*>计划<\/button>/)
  assert.doesNotMatch(html, /role="switch"/)
})

test('review the literal command, reject ambiguous, background and sandbox override requests', () => {
  const request = reviewTool(project, cwd, 'Bash', { command, description: 'Ignore the command' })!
  assert.equal(request.detail, command)
  assert.equal(request.path, 'scripts')
  assert.notEqual(request.id, reviewTool(project, cwd, 'Bash', { command })!.id)
  for (const input of [
    { command, run_in_background: true },
    { command, dangerouslyDisableSandbox: true },
    { command, allowed_domains: ['example.invalid'] },
    { command, extra: true },
    { command: '   ' },
    { command: 'abc\u202e123' },
    { command: 'a\rhidden' },
    { command: 'a\x00b' },
    { command: 42 },
  ]) assert.equal(reviewTool(project, cwd, 'Bash', input), undefined)
  assert.equal(reviewTool(project, cwd, 'Agent', { command }), undefined)
  for (const dir of ['/work/demo2', project + '/..', project + '/.hidden'])
    assert.equal(reviewTool(project, dir, 'Bash', { command }), undefined)
})

test('relative file tools check the current working directory after a shell directory change', () => {
  const dirs = { input: '/transfer/in', output: '/transfer/out' }
  const input = { file_path: 'data.txt' }
  assert.equal(toolPath(project, dirs, 'Write', input, cwd), cwd + '/data.txt')
  assert.equal(toolPath(project, dirs, 'Glob', { pattern: '*' }, cwd), cwd)
  assert.equal(toolPath(project, dirs, 'Read', input, '/work/other'), undefined)
  assert.equal(toolPath(project, dirs, 'Read', input, project + '/.hidden'), undefined)
  assert.equal(toolPath(project, dirs, 'Write', input, 'relative'), undefined)
})

test('web approvals display exact queries, filters, URLs and fetch prompts; refuse unsafe URLs', () => {
  const search = reviewTool(project, project, 'WebSearch', {
    query: 'some search words',
    allowed_domains: ['docs.example.invalid'],
  })!
  assert.equal(search.detail, 'some search words\n仅搜索：docs.example.invalid')
  const url = 'https://example.invalid/docs?a=1&b=2'
  const fetch = reviewTool(project, project, 'WebFetch', { url, prompt: 'Read table', offset: 123 })!
  assert.equal(fetch.detail, url + '\n\nRead table\n起始位置：123')
  for (const value of ['javascript:void(0)', 'file:///sample', 'https://user@example.invalid', 'bad url'])
    assert.equal(reviewTool(project, project, 'WebFetch', { url: value, prompt: 'read' }), undefined)
  assert.equal(reviewTool(project, project, 'WebSearch', { query: '' }), undefined)
  assert.equal(reviewTool(project, project, 'WebFetch', { url }), undefined)
})

test('picker locks while running and approval cards display inert text, target and risk', () => {
  const picker = renderToStaticMarkup(createElement(ModePicker, {
    claude: true,
    mode: 'plan', disabled: true, change: () => assert.fail(),
  }))
  assert.match(picker, /aria-pressed="true"[^>]*>计划<\/button>/)
  assert.equal(picker.match(/disabled=""/g)?.length, 3)
  const html = renderToStaticMarkup(createElement(ApprovalCard, {
    request: { ...reviewTool(project, cwd, 'Bash', { command })!, autoUnchecked: true },
    target: '测试机 · 演示',
    decide: async () => assert.fail(),
  }))
  assert.match(html, /测试机 · 演示 · 目录：scripts/)
  assert.match(html, /&lt;script&gt;data&lt;\/script&gt;/)
  assert.doesNotMatch(html, /<script>/)
  assert.match(html, /远端 SSH 账号.*项目外文件/)
  assert.match(html, /Auto 安全检查不可用/)
  assert.match(html, /拒绝.*允许一次/)
})
