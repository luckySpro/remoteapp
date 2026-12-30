import { query, type Options } from '@anthropic-ai/claude-agent-sdk/core'
import { PassThrough } from 'node:stream'
import { z } from 'zod'
import type { ClaudePlanUsage } from '../shared.js'
import { PublicError } from './provider.js'

const periods = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'] as const
const labels = {
  five_hour: '5 小时', seven_day: '7 天', seven_day_opus: '7 天 · Opus', seven_day_sonnet: '7 天 · Sonnet',
}
const percentage = z.number().min(0).max(100).nullish()
const window = z.object({
  utilization: percentage,
  utilization_precise: percentage,
  resets_at: z.iso.datetime({ offset: true }).nullish(),
})
// /usage is experimental. Pick only the reported plan limits, never the session
// cost, transcript analysis, account identifiers or arbitrary remote fields.
const report = z.object({
  subscription_type: z.string().nullish(),
  rate_limits_available: z.boolean(),
  rate_limits: z.object({
    five_hour: window.nullish(),
    seven_day: window.nullish(),
    seven_day_opus: window.nullish(),
    seven_day_sonnet: window.nullish(),
    seven_day_oauth_apps: window.nullish(),
    model_scoped: z.array(window.extend({
      display_name: z.string().trim().min(1).max(64).regex(/^[^\p{Cc}\p{Cf}]+$/u),
    })).max(64).optional(),
  }).nullable(),
})

export function planUsage(raw: unknown, environmentOAuth = false): ClaudePlanUsage {
  const parsed = report.safeParse(raw)
  if (!parsed.success) throw new PublicError('无法识别远端 Claude 用量格式，请检查 Claude Code 版本。', 502)
  const { subscription_type, rate_limits_available, rate_limits: limits } = parsed.data
  const plan = ['Pro', 'Max', 'Team', 'Enterprise'].find((name) => name.toLowerCase() === subscription_type)
  const result: ClaudePlanUsage = { windows: [] }
  if (plan) result.plan = plan
  if (!rate_limits_available)
    return { ...result, unavailable: environmentOAuth ? 'environmentOAuth' : 'session' }
  if (!limits) return result

  function add(label: string, data?: z.infer<typeof window> | null) {
    if (!data) return
    // The rounded limit is authoritative when blocked, even if precise reads 99.9.
    const used = data.utilization === 100 ? 100 : data.utilization_precise ?? data.utilization ?? null
    result.windows.push({ label, used, resetsAt: data.resets_at ? Date.parse(data.resets_at) : null })
  }
  for (const key of periods) add(labels[key], limits[key])
  add('7 天 · OAuth 应用', limits.seven_day_oauth_apps)
  for (const row of limits.model_scoped ?? []) add('7 天 · ' + row.display_name, row)
  return result
}

// Claude Code can report response-header windows on a normal turn even when
// get_usage has no rows. These use fractions and Unix seconds, not percent/ISO.
const rateWindow = z.object({
  utilization: z.number().min(0).max(1),
  resetsAt: z.int().positive().max(253402300799), // seconds through year 9999, never milliseconds
})
// Prefer explicit windows. A representative claim alone does not report usage.
const rateInfo = z.union([
  z.object({ unifiedWindows: z.record(z.string(), z.unknown()) }),
  rateWindow.extend({
    unifiedWindows: z.undefined().optional(),
    rateLimitType: z.enum(periods),
    status: z.enum(['allowed', 'allowed_warning', 'rejected']),
  }).transform((row) => ({ unifiedWindows: { [row.rateLimitType]: row } })),
])
export type ConversationLimits = { label: string; used: number; resetsAt: number; reportedAt: number }[]

export function conversationLimits(raw: unknown, reportedAt = Date.now(), sameTurn?: ConversationLimits): ConversationLimits | undefined {
  const info = rateInfo.safeParse(raw)
  if (!info.success) return sameTurn
  const windows: ConversationLimits = []
  for (const key of periods) {
    const label = labels[key]
    const row = rateWindow.safeParse(info.data.unifiedWindows[key])
    if (row.success && row.data.resetsAt * 1000 > reportedAt) {
      const { utilization, resetsAt } = row.data
      windows.push({ label, used: Math.round(utilization * 1000) / 10, resetsAt: resetsAt * 1000, reportedAt })
    } else {
      // A later tool call can report a different period. Keep the original timestamp.
      const prior = sameTurn?.find((w) => w.label === label && w.resetsAt > reportedAt)
      if (prior) windows.push(prior)
    }
  }
  if (windows.length) return windows
}

export function supplementUsage(direct: ClaudePlanUsage, recent?: ConversationLimits | null, now = Date.now()): ClaudePlanUsage {
  if (recent === undefined) return direct
  if (recent === null) return direct.windows.length ? direct : { ...direct, conversation: 'unreported' }
  const windows = [...direct.windows]
  for (const row of recent) {
    if (row.resetsAt <= now) continue
    const index = windows.findIndex(({ label }) => label === row.label)
    const current = windows[index]
    // Never replace a direct reading or combine two different reset periods.
    if (current && (current.used !== null || (current.resetsAt !== null && current.resetsAt !== row.resetsAt))) continue
    windows[index < 0 ? windows.length : index] = row
  }
  if (!windows.length) return { ...direct, conversation: 'expired' }
  const { unavailable, ...result } = direct
  return { ...result, windows }
}

export async function queryPlanUsage(spawnClaudeCodeProcess: NonNullable<Options['spawnClaudeCodeProcess']>) {
  // Keep the control channel open without ever writing a user message to it.
  const input = new PassThrough({ objectMode: true })
  const stream = query({
    prompt: input,
    options: {
      env: {},
      pathToClaudeCodeExecutable: 'claude',
      spawnClaudeCodeProcess,
      extraArgs: { 'safe-mode': null },
      settingSources: ['user'],
      strictMcpConfig: true,
      persistSession: false,
      permissionMode: 'dontAsk',
      tools: [],
    },
  })
  try {
    const usage = await stream.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })
    // accountInfo reuses the SDK initialize response. A missing window alone
    // says nothing about the login method. Never pass account fields to the UI.
    const environmentOAuth =
      usage?.rate_limits_available === false &&
      (await stream.accountInfo())?.tokenSource === 'CLAUDE_CODE_OAUTH_TOKEN'
    return planUsage(usage, environmentOAuth)
  } finally {
    input.end()
    stream.close()
  }
}
