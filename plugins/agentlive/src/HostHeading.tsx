import { useEffect, useRef, useState } from 'react'
import { ChevronUp, Gauge, LoaderCircle, Pencil, RefreshCw, UserRound } from 'lucide-react'
import type { ClaudePlanUsage, Host, UsageLogin } from '../shared.js'
import { CopyText, post } from './ui.js'

const localTime = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const percent = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
const macUsage = 'security unlock-keychain ~/Library/Keychains/login.keychain-db && env -u CLAUDE_CODE_OAUTH_TOKEN claude -p /usage'

function amounts(used: number | null) {
  return used === null ? '用量未提供' : (
    <>已用 {percent.format(used)}% · <strong>剩余 {percent.format(100 - used)}%</strong></>
  )
}

export function PlanLimits({ usage, login = 'ssh' }: { usage: ClaudePlanUsage; login?: UsageLogin }) {
  const { windows } = usage
  const [now, setNow] = useState(Date.now)
  // Mark expired snapshots locally. Never refresh over SSH on a timer.
  useEffect(() => {
    const next = Math.min(...windows.map(({ resetsAt }) => resetsAt && resetsAt > now ? resetsAt : Infinity))
    if (!Number.isFinite(next)) return
    const timer = setTimeout(() => setNow(Date.now()), Math.min(next - Date.now(), 2147483647))
    return () => clearTimeout(timer)
  }, [windows, now])
  if (!windows.length) {
    return (
      <>
        {login === 'saved' ? (
          <p role="status">{usage.unavailable === 'noSavedLogin'
            ? '本次 SSH 连接中，Claude 未检测到可用的已保存登录。远端 Mac 的钥匙串可能对这条连接不可用。'
            : 'Claude 登录检查通过，但本次未返回订阅用量周期。'}</p>
        ) : (
          <p role="status">
            {usage.unavailable === 'environmentOAuth'
              ? 'SSH 使用终端环境中的 OAuth 登录，能对话，但本次查询未返回订阅额度。'
              : '本次 SSH 查询未返回订阅额度。'}
            {usage.conversation === 'unreported'
              ? '正常对话也没有回报可用的比例和重置时间。'
              : usage.conversation === 'expired'
                ? '最近的对话回报已过重置时间。'
                : '通过 AgentLive 正常对话后，点「刷新」可查看 Claude 随回复提供的额度（如有）。'}
          </p>
        )}
        <details className="usageTerminal" onToggle={({ currentTarget }) => {
          if (currentTarget.open) currentTarget.scrollIntoView({ block: 'nearest' })
        }}>
          <summary>在远端 Mac 终端核对</summary>
          <p>请在已连接可信远端 Mac 的 SSH 终端运行。钥匙串密码只在终端提示时输入。</p>
          <code dir="ltr">{macUsage}</code>
          <CopyText text={macUsage} label="复制命令" />
          <div>结果只在终端显示。AgentLive 另建 SSH 连接，可能仍无法访问钥匙串。</div>
        </details>
      </>
    )
  }
  const expiredNotice = login === 'saved' ? '已过重置时间，请重新查询' : '已过重置时间，请刷新'
  return (
    <div role="status">
      {windows.map(({ label, used, resetsAt, reportedAt }, index) => {
        const expired = resetsAt !== null && resetsAt <= now
        return (
          <div key={index} className="planWindow">
            <strong>{label}</strong>
            <span className="planAmounts">{expired ? expiredNotice : amounts(used)}</span>
            {resetsAt === null ? <span className="resetAt">重置时间未提供</span> : (
              <time className="resetAt" dateTime={new Date(resetsAt).toISOString()}>
                {localTime.format(resetsAt)} 重置
              </time>
            )}
            {!expired && used !== null && (
              <progress aria-label={label + '已用'} value={used} max={100} />
            )}
            {!expired && reportedAt !== undefined && (
              <time className="usageSource" dateTime={new Date(reportedAt).toISOString()}>
                来自最近对话 · {localTime.format(reportedAt)} 采集
              </time>
            )}
          </div>
        )
      })}
    </div>
  )
}

type UsageCheck = { login: UsageLogin } & (
  | { status: 'pending' }
  | { status: 'error'; message: string }
  | { status: 'ready'; usage: ClaudePlanUsage; checkedAt: number }
)

export function HostHeading({ host, edit }: { host: Host; edit: () => void }) {
  const [query, setQuery] = useState<UsageCheck>()
  const busy = query?.status === 'pending'
  const snapshot = query?.status === 'ready' ? query : undefined
  const saved = query?.login === 'saved'
  const request = useRef<AbortController | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    if (query && !busy) panel.current?.scrollIntoView({ block: 'nearest' })
  }, [query, busy])
  async function check(login: UsageLogin) {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setQuery({ login, status: 'pending' })
    try {
      const body = login === 'saved' ? { login } : {}
      const usage = await post('hosts/' + host.id + '/usage', body, host.etag, controller.signal)
      setQuery({ login, status: 'ready', usage, checkedAt: Date.now() })
    } catch (e) {
      if (controller.signal.aborted) return
      setQuery({ login, status: 'error', message: (e as Error).message })
    } finally {
      request.current = null
    }
  }
  const action = busy ? '查询中…' : query ? '收起用量' : '查看用量'
  return (
    <div ref={panel}>
      <div className="hostLabel">
        <strong>{host.name}</strong>
        <button type="button" className="editHost" aria-label={host.name + ' ' + action} disabled={busy}
          aria-expanded={!!query} onClick={() => query ? setQuery(undefined) : check('ssh')}>
          {busy ? <LoaderCircle size={15} className="spin" /> : query ? <ChevronUp size={15} /> : <Gauge size={15} />}
          {action}
        </button>
        <button className="editHost" aria-label={'编辑主机 ' + host.name} onClick={edit}>
          <Pencil size={15} /> 编辑
        </button>
        <small>{host.address}:{host.port} · {host.terminal ? '终端环境' : '普通 SSH'}</small>
      </div>
      {query && (
        <div className="planUsage" aria-busy={busy}>
          <div className="planHeading">
            <strong>Claude {snapshot?.usage.plan ?? '账号'} · {saved ? '已保存的登录' : 'SSH 登录'}</strong>
            {!!snapshot?.usage.windows.length && <span>
              {snapshot.usage.windows.some((row) => row.reportedAt === undefined) && (
                <span className="checkedLabel">{new Date(snapshot.checkedAt).toLocaleTimeString('zh-CN', {
                  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
                })} 查询 · </span>
              )}
              本地时间
            </span>}
            <button type="button" className="editHost push" disabled={busy} onClick={() => check('ssh')}
              aria-label={host.name + (saved ? ' 用 SSH 登录查询' : ' 刷新用量')}>
              {saved ? '用 SSH 登录查询' : <><RefreshCw size={14} />刷新</>}
            </button>
          </div>
          {query.status === 'error' && <p role="alert" className="warning">{query.message}</p>}
          {snapshot && <PlanLimits usage={snapshot.usage} login={snapshot.login} key={snapshot.checkedAt} />}
          <div className="planLogin">
            <button type="button" className="editHost" disabled={busy} onClick={() => check('saved')}
              aria-label={host.name + ' 用已保存的登录查询'}>
              <UserRound size={14} />用已保存的登录查询
            </button>
            <span>仅本次查询，可能是另一账号</span>
          </div>
        </div>
      )}
    </div>
  )
}
