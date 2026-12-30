import { useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { approvalLabels, modeLabels, PERMISSION_MODES, type Approval, type PermissionMode } from '../shared.js'

const commandWarning = '命令以远端 SSH 账号运行，可联网并读写项目外文件。'
const webWarning = '搜索词和网址可能发往外部服务，请勿包含敏感信息。'

export const modeHints = {
  auto: 'Claude 可自动执行命令、联网和修改文件，必要时会询问。命令可读写项目外文件。',
  default: '运行命令、搜索或读取网页、修改文件前，逐次请你确认。',
  plan: '只读项目并给出计划，不运行命令、访问网页或修改文件。',
}

export const agentModeHints = {
  default: '该助手要改文件或运行命令时，逐次请你确认。它认为只读的操作不会询问。',
  plan: '只分析并给出计划，需要确认的操作一律拒绝。',
}

export function ModePicker({
  claude,
  mode,
  disabled,
  change,
}: {
  claude: boolean
  mode: PermissionMode
  disabled: boolean
  change: (mode: PermissionMode) => void
}) {
  return (
    <div className="modePicker" role="group" aria-label="权限模式">
      {PERMISSION_MODES.filter((value) => claude || value !== 'auto').map((value) => (
        <button
          key={value}
          aria-pressed={mode === value}
          title={claude || value === 'auto' ? modeHints[value] : agentModeHints[value]}
          disabled={disabled}
          onClick={() => change(value)}
        >
          {modeLabels[value]}
        </button>
      ))}
    </div>
  )
}

export function ApprovalCard({
  request,
  target,
  decide,
}: {
  request: Approval
  target: string
  decide: (accept: boolean) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const { tool, path, detail } = request
  const web = tool === 'WebSearch' || tool === 'WebFetch'
  async function answer(accept: boolean) {
    setBusy(true)
    try {
      await decide(accept)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="approval" aria-label="等待审批">
      <strong>
        <ShieldCheck />
        {approvalLabels[tool]}？
        <small>{tool}</small>
      </strong>
      <div className="approvalTarget">
        {target}
        {path && (tool === 'Bash' ? ' · 目录：' + (path === '.' ? '项目根目录' : path) : ' · ' + path)}
      </div>
      {request.autoUnchecked && <p>本次 Auto 安全检查不可用，请人工核对后决定。</p>}
      <pre dir="ltr">{detail}</pre>
      {(tool === 'Bash' || tool === 'Other') && <p>{commandWarning}</p>}
      {web && <p>{webWarning}</p>}
      <div className="actions">
        <small>5 分钟未处理将拒绝</small>
        <button disabled={busy} onClick={() => void answer(false)}>拒绝</button>
        <button disabled={busy} className="primary" onClick={() => void answer(true)}>允许一次</button>
      </div>
    </section>
  )
}
