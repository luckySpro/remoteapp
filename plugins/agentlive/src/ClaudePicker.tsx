import { useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { AGENTS, agents, type AgentId, CLAUDE_MODELS, EFFORT_LEVELS, type ClaudeOptions, type TokenUsage } from '../shared.js'
import { Command } from './Guide.js'
import { Modal } from './ui.js'
import { effortLabels } from './usage.js'

const names = { opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', fable: 'Fable' }

export function claudeLabel({ model, effort }: ClaudeOptions) {
  if (!model && !effort) return '模型与级别'
  return [model ? names[model] : '远端', effort && effortLabels[effort]].filter(Boolean).join(' · ')
}

export function ClaudePicker({
  agent: initialAgent,
  locked,
  initial,
  lastUsage,
  apply,
  close,
}: {
  agent: AgentId
  locked: boolean
  initial: ClaudeOptions
  lastUsage?: TokenUsage
  apply: (options: ClaudeOptions, agent: AgentId) => void
  close: () => void
}) {
  const [agent, setAgent] = useState(initialAgent)
  const [model, setModel] = useState(initial.model)
  const [effort, setEffort] = useState(initial.effort)
  const { reportedModel, reportedEffort } = lastUsage ?? {}
  return (
    <Modal title="编程助手与模型" icon={<SlidersHorizontal />} close={close}>
      <div className="notice">下一条消息生效，发送后仅本会话记住选择。不修改远端设置或翻译模型。</div>
      <fieldset>
        <legend>编程助手</legend>
        <div className="claudeChoices agentChoices">
          {AGENTS.map((value) => (
            <button key={value} aria-pressed={agent === value} disabled={locked && agent !== value} onClick={() => setAgent(value)}>
              {agents[value].label}
            </button>
          ))}
        </div>
        {locked && <small className="fieldHint">会话开始后不能换助手。要换，请新建会话。</small>}
      </fieldset>
      {agent !== 'claude' ? (
        <fieldset>
          <legend>使用前准备</legend>
          <small className="fieldHint">在那台电脑的终端里安装：</small>
          <Command text={agents[agent].install} />
          <small className="fieldHint">再运行 {agents[agent].login} 完成登录。模型和思考级别跟随那台电脑上的设置。</small>
          {agent === 'gemini' && <small className="fieldHint">Google 个人账号请改装 Antigravity CLI（agy），装好后会优先使用它。Gemini CLI 只支持付费 API Key 和企业账号。</small>}
        </fieldset>
      ) : <>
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
      </>}
      <div className="actions">
        <button onClick={close}>取消</button>
        <button className="primary" onClick={() => apply(agent === 'claude' ? { model, effort } : {}, agent)}>
          应用
        </button>
      </div>
    </Modal>
  )
}
