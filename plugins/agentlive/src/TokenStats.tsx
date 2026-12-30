import { ChartNoAxesColumn, ChevronRight } from 'lucide-react'
import { agents, modeLabels, type ModelCall, type TokenUsage } from '../shared.js'
import { Modal } from './ui.js'
import { count, effortInfo, sumUsage, usageDetail, type UsageTurn } from './usage.js'

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
const labels = { toEnglish: '指令翻译 · 英文', toChinese: '回复翻译 · 中文' }

function Breakdown({ label, usage, call }: { label: string; usage?: TokenUsage; call?: ModelCall }) {
  return (
    <div className="usageLine">
      <div>
        <strong>{label}</strong>
        <b>{usage?.total === undefined ? '未报告' : count(usage.total)}</b>
      </div>
      {call && (call.service !== 'claude' || (call.agent ?? 'claude') === 'claude') && (
        <small>
          配置：{call.configuredModel ?? '跟随远端'}
          {`　返回：${usage?.reportedModel || '未报告'}`}
          {call.service === 'claude' && `　${effortInfo(call).detail}`}
        </small>
      )}
      {usage && (usage.total !== undefined || usage.input !== undefined || usage.output !== undefined) && (
        <small>{usageDetail(usage)}</small>
      )}
    </div>
  )
}

export function TokenStats({
  turns,
  active,
  open,
  toggle,
}: {
  turns: UsageTurn[]
  active: boolean
  open: boolean
  toggle: () => void
}) {
  const calls = turns.flatMap((turn) => turn.calls)
  const { total, partial } = sumUsage(calls)
  const claude = calls.filter((c) => c.service === 'claude')
  const translations = calls.filter((c) => c.service !== 'claude')
  const incomplete = partial || active || turns.some((turn) => turn.legacy || !turn.calls.length)
  return (
    <>
      <button
        className="topFiles push tokenButton"
        onClick={toggle}
        aria-label="查看会话 Token 用量"
        title="本会话已报告的 Token 用量"
      >
        <ChartNoAxesColumn />
        <span>
          {total === undefined ? 'Token 用量' : `${compact.format(total)} Tokens${incomplete ? '*' : ''}`}
        </span>
      </button>
      {open && (
        <Modal title="会话 Token 用量" icon={<ChartNoAxesColumn />} close={toggle}>
          <div className="usageSummary">
            <div>
              已报告合计 <strong>{count(total)}</strong>
            </div>
            {!!claude.length && <Breakdown label={agents[claude[0].agent ?? 'claude'].name} usage={sumUsage(claude)} />}
            {!!translations.length && <Breakdown label="对话翻译" usage={sumUsage(translations)} />}
          </div>
          <small className="usageNote">
            {incomplete && '* 部分用量暂缺，未计入合计。'}
            {claude[0] && (claude[0].agent ?? 'claude') === 'claude' && 'Claude 仅统计主对话（含缓存读写），不含下一句建议等辅助调用。'}费用以各服务的账单为准。
          </small>
          <strong>每轮明细</strong>
          {turns
            .map((turn, i) => {
              const stats = sumUsage(turn.calls)
              const missing = turn.legacy || stats.partial
              const amount = stats.total === undefined ? '未报告' : count(stats.total) + (missing ? '*' : '')
              return (
                <details className="usageTurn" key={turn.id}>
                  <summary>
                    <ChevronRight size={15} />第 {i + 1} 轮<span>{turn.title}</span>
                    <b>{amount}</b>
                  </summary>
                  {turn.mode && <small>权限：{modeLabels[turn.mode]}</small>}
                  {turn.legacy && <small>该轮开始时尚未记录用量。</small>}
                  {!turn.legacy && !turn.calls.length && <small>尚无用量报告。</small>}
                  {turn.calls.map((call, index) => (
                    <Breakdown key={index} label={call.service === 'claude' ? agents[call.agent ?? 'claude'].name : labels[call.service]} call={call} usage={call.usage} />
                  ))}
                </details>
              )
            })
            .reverse()}
        </Modal>
      )}
    </>
  )
}
