import { posix } from 'node:path'
import { z } from 'zod'
import type { Approval } from '../shared.js'
import { within } from './remote.js'

export const externalTools = ['Bash', 'WebSearch', 'WebFetch']

// Review the actual input, not Claude's description. Refuse control characters that
// could disguise the action, but preserve tabs and newlines in the original text.
const visible = z.string().regex(/\S/).refine((s) => !/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}]/u.test(s))
const domains = z.array(visible).optional()
const bash = z.strictObject({
  command: visible,
  description: z.string().optional(),
  timeout: z.int().positive().max(600000).optional(),
  run_in_background: z.literal(false).optional(),
  dangerouslyDisableSandbox: z.literal(false).optional(),
  allowed_domains: z.array(visible).length(0).optional(),
})
const search = z.strictObject({ query: visible, allowed_domains: domains, blocked_domains: domains })
const fetchPage = z.strictObject({
  url: visible.refine((s) => {
    if (!/^https?:\/\/\S+$/i.test(s) || !URL.canParse(s)) return false
    const url = new URL(s)
    return !url.username && !url.password
  }),
  prompt: visible,
  offset: z.int().nonnegative().optional(),
})

export function reviewTool(
  project: string,
  cwd: string,
  tool: string,
  input: unknown,
): Approval | undefined {
  const id = crypto.randomUUID()
  if (tool === 'Bash') {
    const { data } = bash.safeParse(input)
    if (!data || (cwd !== project && !within(project, cwd))) return
    const path = posix.relative(project, cwd) || '.'
    return { id, tool, path, detail: data.command }
  }
  if (tool === 'WebSearch') {
    const { data } = search.safeParse(input)
    if (!data) return
    let detail = data.query
    if (data.allowed_domains?.length) detail += '\n仅搜索：' + data.allowed_domains.join(', ')
    if (data.blocked_domains?.length) detail += '\n排除：' + data.blocked_domains.join(', ')
    return { id, tool, detail }
  }
  if (tool === 'WebFetch') {
    const { data } = fetchPage.safeParse(input)
    if (!data) return
    let detail = data.url + '\n\n' + data.prompt
    if (data.offset !== undefined) detail += '\n起始位置：' + data.offset
    return { id, tool, detail }
  }
}
