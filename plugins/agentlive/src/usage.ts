import { sshNotices, type ChatMessage, type ClaudeCall, type ModelCall, type PermissionMode, type Session, type TokenUsage } from '../shared.js'

export const effortLabels = { low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高' }

// Claude Code defaults are reference values, not observations. Only match exact,
// versioned models, never aliases or multi-model results. https://code.claude.com/docs/en/model-config
const modelDefaults = new Map<string, keyof typeof effortLabels>([
  ['claude-opus-5-6', 'medium'],
  ['claude-sonnet-5-6', 'medium'],
  ['claude-opus-5-5', 'medium'],
  ['claude-sonnet-5-5', 'medium'],
  ['claude-opus-4-8', 'high'],
  ['claude-opus-4-7', 'xhigh'],
])

export function effortInfo({ configuredEffort, usage }: ClaudeCall) {
  const reported = usage?.reportedEffort
  const request = configuredEffort ? `${configuredEffort}（${effortLabels[configuredEffort]}）` : '跟随远端'
  const applied = reported ? `${reported}（${effortLabels[reported]}）` : '未报告'
  const detail = `请求级别：${request} · 生效级别：${applied}`
  if (reported) return { label: '级别', level: reported, detail }
  if (configuredEffort) return { label: '请求级别', level: configuredEffort, detail }
  const level = usage?.reportedModel && modelDefaults.get(usage.reportedModel)
  if (level) return { label: '模型默认', level, detail: `${detail} · 模型默认 ${level}，并非本轮实测` }
  return { label: '级别', level: undefined, detail }
}

const connectionNotices = new Set(Object.values(sshNotices))
// Only the thread view drops stale warnings. Keep every attempt in history and usage.
export function threadMessages({ messages, status }: Pick<Session, 'messages' | 'status'>) {
  let finished = status === 'idle' || status === 'translating'
  let answered = false
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg.role === 'error') finished = false
    if (msg.role === 'assistant') answered = true
    if (msg.role !== 'user') continue
    const call = msg.calls?.find((c) => c.service === 'claude')
    // Historical calls predate completed. A partial stream followed by an error isn't a success.
    if (call?.completed || (finished && (answered || call?.usage))) {
      return messages.filter((m, n) => n > i || m.role !== 'error' || !connectionNotices.has(m.text))
    }
    finished = true
    answered = false
  }
  return messages
}

export const count = (n?: number) => (n === undefined ? '—' : n.toLocaleString('en-US'))
export function usageDetail(usage: TokenUsage) {
  const base = `输入 ${count(usage.input)} · 输出 ${count(usage.output)}`
  return usage.cacheRead === undefined && usage.cacheWrite === undefined
    ? base
    : base + ` · 缓存读 ${count(usage.cacheRead)} · 写 ${count(usage.cacheWrite)}`
}

export type UsageTurn = {
  id: string
  title: string
  mode?: PermissionMode
  calls: ModelCall[]
  legacy: boolean
  replyId?: string
}

// A single user turn may contain tool events and multiple independently translated replies.
export function usageByTurn(messages: ChatMessage[]) {
  const turns: UsageTurn[] = []
  for (const msg of messages) {
    if (msg.role === 'user') {
      turns.push({
        id: msg.id,
        title: msg.text || msg.files?.[0]?.name || '',
        mode: msg.mode,
        calls: [],
        legacy: !msg.calls,
      })
    }
    const turn = turns.at(-1)
    if (!turn) continue
    if (msg.role === 'assistant') turn.replyId = msg.id
    if (msg.calls) turn.calls.push(...msg.calls)
  }
  return turns
}

// A tool can split Claude's response into several bubbles. Only the last gets the turn total.
export function conversationUsage(messages: ChatMessage[]) {
  const turns = usageByTurn(messages)
  const replies = new Map<string, ClaudeCall>()
  let lastCall: ClaudeCall | undefined
  for (const turn of turns) {
    const call = turn.calls.find((c) => c.service === 'claude')
    if (!call) continue
    lastCall = call
    if (turn.replyId) replies.set(turn.replyId, call)
  }
  return { turns, replies, lastCall }
}

export function sumUsage(calls: ModelCall[]) {
  const reports = calls.flatMap(({ usage }) => (usage?.total === undefined ? [] : [usage]))
  function sum(field: 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'total') {
    if (!reports.length) return undefined
    let count = 0
    for (const report of reports) {
      const value = report[field]
      if (value === undefined) return undefined
      count += value
    }
    return count
  }
  return {
    input: sum('input'),
    output: sum('output'),
    cacheRead: sum('cacheRead'),
    cacheWrite: sum('cacheWrite'),
    total: sum('total'),
    partial: reports.length !== calls.length,
  }
}
