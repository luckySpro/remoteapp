import { useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { CLAUDE_MODELS, EFFORT_LEVELS, type ClaudeOptions, type TokenUsage } from '../shared.js'
import { Modal } from './ui.js'
import { effortLabels } from './usage.js'

const names = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', fable: 'Fable' }

export function claudeLabel({ model, effort }: ClaudeOptions) {
  if (!model && !effort) return '模型与级别'
  return [model ? names[model] : '远端', effort && effortLabels[effort]].filter(Boolean).join(' · ')
}

export function ClaudePicker({
  initial,
  lastUsage,
  apply,
  close,
}: {
  initial: ClaudeOptions
  lastUsage?: TokenUsage
  apply: (options: ClaudeOptions) => void
  close: () => void
}) {
  const [model, setModel] = useState(initial.model)
  const [effort, setEffort] = useState(initial.effort)
  const { reportedModel, reportedEffort } = lastUsage ?? {}
  return (
    <Modal title="模型与思考级别" icon={<SlidersHorizontal />} close={close}>
      <div className="notice">下一条消息生效，发送后仅本会话记住选择。不修改远端设置或翻译模型。</div>
      <fieldset>
        <legend>Claude 模型</legend>
        <div className="claudeChoices">
          {[undefined, ...CLAUDE_MODELS].map((value) => (
            <button key={value ?? 'default'} aria-pressed={model === value} onClick={() => setModel(value)}>
              {value ? names[value] : '跟随'}
            </button>
          ))}
        </div>
        {reportedModel && <small className="fieldHint">上次返回：{reportedModel}</small>}
        {!model && <small className="fieldHint">跟随远端 Claude Code，续聊时可能沿用上次的模型。</small>}
        {(model === 'fable' || (!model && reportedModel?.includes('fable'))) && (
          <small className="fieldHint">Fable 可能额外扣费，发送时不会再次确认。</small>
        )}
      </fieldset>
      <fieldset>
        <legend>
          思考级别 <small>{effort ?? 'Effort'}</small>
        </legend>
        <div className="claudeChoices effortChoices">
          {[undefined, ...EFFORT_LEVELS].map((value) => (
            <button key={value ?? 'default'} aria-pressed={effort === value} onClick={() => setEffort(value)}>
              {value ? effortLabels[value] : '跟随远端'}
            </button>
          ))}
        </div>
        {reportedEffort && <small className="fieldHint">上轮生效：{reportedEffort}</small>}
        <small className="fieldHint">
          {effort
            ? '级别越高，可能耗时越长、用量越多。实际级别受远端模型和账号限制。'
            : '不指定级别，由远端 Claude Code 按设置和模型决定。'}
        </small>
      </fieldset>
      <div className="actions">
        <button onClick={close}>取消</button>
        <button className="primary" onClick={() => apply({ model, effort })}>
          应用
        </button>
      </div>
    </Modal>
  )
}
