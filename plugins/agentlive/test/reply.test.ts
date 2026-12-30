import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { sshNotices, type ChatMessage, type ClaudeCall } from '../shared.js'
import { Message } from '../src/ui.js'
import { ClaudePicker } from '../src/ClaudePicker.js'
import { TokenStats } from '../src/TokenStats.js'
import { threadMessages } from '../src/usage.js'

test('Other agents never show Claude model or effort details', () => {
  const html = render('ok', { service: 'claude', agent: 'codex', usage: { total: 30 } })
  assert.match(html, /Codex/)
  assert.match(html, /本轮 30 Tokens/)
  assert.doesNotMatch(html, /模型未报告|级别|Claude/)
})

function render(text: string, claude?: ClaudeCall, idle = true) {
  return renderToStaticMarkup(createElement(Message, {
    msg: { id: 'reply', role: 'assistant', text },
    sid: 'test',
    agent: 'claude',
    idle,
    claude,
    translate: () => assert.fail(),
    insertPrompt: () => assert.fail(),
  }))
}

test('Chinese bold that ends in punctuation closes before the next sentence in prose and lists', () => {
  const html = render([
    '### 07:00 的任务运行',
    '',
    '**还没运行：**我查看时尚未到点。',
    '',
    '**它的意思是“不寻常”。**可以问三个问题：',
    '',
    '1. **放到过去 5 年看，也算极端吗？**如果只在过去一年里显得极端……',
    '2. **会回归常态吗？**不一定。**数值本身高吗？**要看历史。',
  ].join('\n'))
  assert.match(html, /<p><strong>还没运行：<\/strong>我查看/)
  assert.match(html, /<p><strong>它的意思是“不寻常”。<\/strong>可以问/)
  assert.match(html, /<li><strong>放到过去 5 年看，也算极端吗？<\/strong>如果/)
  assert.match(html, /<li><strong>会回归常态吗？<\/strong>不一定。<strong>数值本身高吗？<\/strong>要看历史。/)
  assert.doesNotMatch(html, /\*\*/)
})

test('a stray space before the closing bold marker in a Chinese translation stays outside the emphasis', () => {
  const html = render([
    '**还没运行： **我查看时尚未到点。**可以继续。 **现在。',
    '',
    '1. **也是极端吗？ **需要对比。',
    '2. **这个数值本身高吗？　**即使创下一年新高……',
    '',
    '| 状态 | 说明 |',
    '| --- | --- |',
    '| **完成：**正常 | **提示： **请查看 |',
  ].join('\n'))
  assert.match(html, /<strong>还没运行：<\/strong> ?我查看/)
  assert.match(html, /<strong>可以继续。<\/strong> 现在/)
  assert.match(html, /<li><strong>也是极端吗？<\/strong> ?需要/)
  assert.match(html, /<li><strong>这个数值本身高吗？<\/strong>　即使/)
  assert.match(html, /<td><strong>完成：<\/strong>正常<\/td><td><strong>提示：<\/strong> 请查看/)
  assert.doesNotMatch(html, /\*\*/)
})

test('translated bold repair leaves code, escaped stars, entities and incomplete replies literal', () => {
  const html = render([
    '`**示例： **只读`',
    '',
    '```text', '**围栏： **只读', '```',
    '',
    '\\*\\*手动转义？ **不变',
    '',
    '**结尾转义？ \\*\\*不变',
    '',
    '&#42;&#42;实体： **不变',
    '',
    '**未闭合： *',
  ].join('\n'))
  assert.doesNotMatch(html, /<strong>/)
  for (const label of ['示例：', '围栏：', '手动转义？', '结尾转义？', '实体：'])
    assert.ok(html.includes('**' + label + ' **'))
  assert.match(html, /\*\*未闭合： \*/)
})

test('an extra space followed by valid emphasis must not bold the sentence between them', () => {
  const html = render('**还没运行： **我查看时尚未到点。**它的意思是“不寻常”。**可以再问。')
  assert.match(html, /<strong>还没运行：<\/strong> 我查看时尚未到点。<strong>它的意思是“不寻常”。<\/strong>可以再问。/)
  for (const gap of ['', ' ']) {
    const other = render('**第一。**正文。 **第二？' + gap + '**下文。')
    assert.match(other, /<strong>第一。<\/strong>正文。 <strong>第二？<\/strong> ?下文。/)
  }
})

test('Markdown tables render as scrollable tables with headers, alignment and rich cells', () => {
  const html = render([
    '### Trading a gap',
    '',
    '| Outcome | "No" contracts | Short ZQ | Net |',
    '|---|---:|---:|---:|',
    '| 25 bp hike | −$677 | +$750 | **+$73** |',
    '| No change | +$365 | −$292 | **+$73** |',
  ].join('\n'))
  assert.match(html, /class="replyTable"[^>]*><table><thead>/)
  assert.equal(html.match(/<th[ >]/g)?.length, 4)
  assert.equal(html.match(/<td[ >]/g)?.length, 8)
  assert.equal(html.match(/<strong>\+\$73<\/strong>/g)?.length, 2)
  assert.match(html, /text-align:right/)
  assert.doesNotMatch(html, /\|---/)
})

test('code fences remain literal and external links, images and raw HTML stay inert', () => {
  const html = render([
    '```text', '| A | B |', '|---|---|', '| 1 | 2 |', '```',
    'https://example.invalid ![external](https://example.invalid/a.png) <script>unsafe()</script>',
  ].join('\n'))
  assert.match(html, /<pre><code/)
  assert.doesNotMatch(html, /<table|<a |src="https:|<script>/)
})

test('reply footer shows reported model, main turn usage and only the native suggestion', () => {
  const html = render('Answer', {
    service: 'claude',
    configuredModel: 'opus',
    configuredEffort: 'xhigh',
    usage: { reportedModel: 'returned-model', total: 12345, input: 40, output: 5, cacheRead: 12300, cacheWrite: 0 },
    suggestion: 'Check <b>the diff</b>',
  })
  assert.match(html, /returned-model.*请求级别：xhigh（超高）.*生效级别：未报告.*请求级别 <strong>xhigh<\/strong>.*本轮/)
  assert.match(html, /本轮 12,345 Tokens/)
  assert.match(html, /缓存读 12,300/)
  assert.match(html, /Claude 建议/)
  assert.match(html, /Check &lt;b&gt;the diff&lt;\/b&gt;/)
  assert.doesNotMatch(html, /opus/)
  const noUsage = { service: 'claude' } as const
  assert.doesNotMatch(render('Streaming', noUsage, false), /replyUsage|Claude 建议/)
  assert.match(render('Complete', noUsage), /模型未报告.*级别 跟随远端.*Token 未报告/)
  assert.doesNotMatch(render('Complete', noUsage), /Claude 建议|0 Tokens/)
})

test('a reported effort is shown in English, independently of the requested level', () => {
  const usage = { reportedModel: 'claude-opus-5-6', reportedEffort: 'medium', total: 851861 } as const
  const follow: ClaudeCall = { service: 'claude', usage }
  const html = render('Answer', follow)
  assert.match(html, /claude-opus-5-6.*请求级别：跟随远端 · 生效级别：medium（中）.*>级别 <strong>medium<\/strong>.*本轮 851,861 Tokens/)
  assert.doesNotMatch(html, /级别 默认/)
  const capped: ClaudeCall = { ...follow, configuredEffort: 'xhigh' }
  const different = render('Answer', capped)
  assert.match(different, /请求级别：xhigh（超高） · 生效级别：medium（中）.*>级别 <strong>medium<\/strong>/)
  assert.doesNotMatch(different, /<strong>xhigh/)
  const stats = renderToStaticMarkup(createElement(TokenStats, {
    turns: [{ id: 'turn', title: 'Title', calls: [capped], legacy: false }],
    active: false, open: true, toggle: () => assert.fail(),
  }))
  assert.match(stats, /请求级别：xhigh（超高） · 生效级别：medium（中）/)
  const picker = renderToStaticMarkup(createElement(ClaudePicker, {
    agent: 'claude', locked: false, initial: {}, lastUsage: usage, close: () => assert.fail(), apply: () => assert.fail(),
  }))
  assert.match(picker, /aria-pressed="true">跟随远端<\/button>/)
  assert.match(picker, /aria-pressed="false">中<\/button>/)
  assert.match(picker, /上轮生效：medium/)
})

test('older replies label documented model defaults, never as an applied effort', () => {
  const old: ClaudeCall = { service: 'claude', usage: { reportedModel: 'claude-opus-5-6' } }
  assert.match(render('Old', old), /生效级别：未报告.*并非本轮实测.*>模型默认 <strong>medium<\/strong>/)
  assert.match(render('Manual', { ...old, configuredEffort: 'low' }), />请求级别 <strong>low<\/strong>/)
  const actual = render('New', { ...old, usage: { ...old.usage, reportedEffort: 'high' } })
  assert.match(actual, />级别 <strong>high<\/strong>/)
  assert.doesNotMatch(actual, /medium|模型默认/)
  for (const reportedModel of ['opus', 'claude-opus-5-6, claude-opus-4-8', 'unknown']) {
    const html = render('Unknown', { service: 'claude', usage: { reportedModel } })
    assert.match(html, /生效级别：未报告.*>级别 跟随远端/)
    assert.doesNotMatch(html, /模型默认/)
  }
})

test('only a later completed Claude turn hides old connection notices, without deleting attempts', () => {
  const msg = (role: ChatMessage['role'], text: string): ChatMessage => ({ role, text, id: crypto.randomUUID() })
  const first = [msg('user', 'First'), msg('error', sshNotices.connection)]
  const retry = [...first, msg('user', 'Second'), msg('assistant', 'partial')]
  const failure = msg('error', '远端 Claude Code 认证失败')
  for (const status of ['running', 'approval', 'stopping'] as const)
    assert.deepEqual(threadMessages({ messages: retry, status }), retry)
  const failed = [...retry, failure, msg('user', 'Third'), msg('error', sshNotices.timeout)]
  assert.deepEqual(threadMessages({ messages: failed, status: 'idle' }), failed)
  const sent = [...failed, msg('user', 'Fourth')]
  assert.deepEqual(threadMessages({ messages: sent, status: 'translating' }), sent)
  const done = [...sent, msg('assistant', 'Done')]
  const visible = threadMessages({ messages: done, status: 'idle' })
  assert.deepEqual(visible.map((m) => m.text), ['First', 'Second', 'partial', failure.text, 'Third', 'Fourth', 'Done'])
  assert.equal(done.length, 9)
  const latest = [msg('user', 'Next'), msg('error', sshNotices.dns)]
  assert.deepEqual(threadMessages({ messages: [...done, ...latest], status: 'idle' }), [...visible, ...latest])
})
