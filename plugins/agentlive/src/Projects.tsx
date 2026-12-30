import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  Check,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  FileUp,
  Folder,
  FolderOpen,
  Languages,
  LoaderCircle,
  Plus,
  ScanSearch,
  Server,
  Settings2,
  ShieldCheck,
  X,
} from 'lucide-react'
import { baseName, isWindowsPath, trimPath, type Host, type Info, type LoginStatus, type Provider } from '../shared.js'
import { CopyLink, Modal, post } from './ui.js'
import { isComputer, type Computer } from './routes.js'
import { PrepareSteps } from './Guide.js'
import { ProjectScan, SessionScan } from './Discovery.js'
import { HostHeading } from './HostHeading.js'
import { ExportConfig, ImportConfig, type Imported } from './Setup.js'

type LoginResult = 'checking' | 'saving' | (LoginStatus & { terminal: boolean }) | { error: string }

// The host manager and conversation must show the same check, never an old project's response.
export function useClaudeLoginCheck(project: string, host?: Host) {
  const key = project + ':' + host?.etag
  const [state, setState] = useState<{ key: string; result: LoginResult }>()
  useEffect(() => setState(undefined), [key])
  if (!project || !host?.etag) return null
  const result = state?.key === key ? state.result : undefined
  async function run(action: 'check' | 'save', terminal: boolean) {
    if (!host || result === 'checking' || result === 'saving') return
    const pending = { key, result: action === 'save' ? 'saving' : 'checking' } as const
    setState(pending)
    let next: LoginResult | undefined
    try {
      if (action === 'save') {
        await post(
          'hosts/' + host.id,
          {
            name: host.name,
            address: host.address,
            port: host.port,
            terminal,
            projects: host.projects.map(({ name, path }) => ({ name, path })),
          },
          host.etag,
        )
      } else {
        const check: LoginStatus = await post(
          'projects/' + project + '/login-status',
          terminal ? { terminal } : {},
        )
        next = { ...check, terminal }
      }
    } catch (e) {
      next = { error: (e as Error).message }
    }
    setState((current) => (current !== pending ? current : next ? { key, result: next } : undefined))
  }
  return <ClaudeLoginCheck result={result} terminal={!!host.terminal} run={run} />
}

function ClaudeLoginCheck({
  result,
  terminal,
  run,
}: {
  result?: LoginResult
  terminal: boolean
  run: (action: 'check' | 'save', terminal: boolean) => void
}) {
  const panel = useRef<HTMLDivElement>(null)
  const busy = result === 'checking' || result === 'saving'
  const status = typeof result === 'object' && 'loggedIn' in result ? result : undefined
  useEffect(() => {
    if (result && !busy) panel.current?.scrollIntoView({ block: 'nearest' })
  }, [result, busy])
  return (
    <div className="loginCheck" ref={panel}>
      <button type="button" onClick={() => run('check', terminal)} disabled={busy}>
        {busy ? <LoaderCircle className="spin" /> : <ShieldCheck />}
        {result === 'saving' ? '保存中…' : busy ? '检查中…' : result ? '重新检查' : '检查 Claude 登录'}
      </button>
      <small>{terminal ? '已启用 SSH 终端环境' : '普通 SSH'} · 不调用模型</small>
      {terminal && (
        <button type="button" disabled={busy} onClick={() => run('save', false)}>
          改回普通 SSH
        </button>
      )}
      <div role="status">
        {status && (
          <div className={status.loggedIn ? 'loginPresent' : 'loginMissing'}>
            <strong>
              {status.terminal ? 'SSH 终端环境' : '普通 SSH'}
              {status.loggedIn ? '已检测到登录。' : '未通过登录检查。'}
            </strong>
            使用 <code>{status.userInstall ? '~/.local/bin/claude' : 'PATH 中的 claude'}</code>。
            {status.loggedIn ? (
              status.terminal && !terminal ? (
                <>
                  启用后，这台主机的所有项目都会按此方式启动 Claude。
                  <button type="button" onClick={() => run('save', true)}>
                    对这台主机启用
                  </button>
                </>
              ) : (
                <>若请求仍失败，请在同一 SSH 终端用 <code>/status</code> 核对模型和账号权限。</>
              )
            ) : status.terminal ? (
              <>仍未检测到登录。这里没有分配终端设备，可能与手动 SSH 的会话权限不同。无需退出已有账号。</>
            ) : (
              <>
                手动 SSH 已登录？可单独检查终端环境，无需重新登录。仅在信任远端 Zsh / Bash 启动脚本时使用，
                会加载这些脚本并优先使用 <code>~/.local/bin/claude</code>。
                <button type="button" onClick={() => run('check', true)}>
                  用终端环境检查
                </button>
              </>
            )}
          </div>
        )}
        {typeof result === 'object' && 'error' in result && <p className="loginMissing">{result.error}</p>}
      </div>
    </div>
  )
}

function TranslatorFields({ initial, current, busy }: {
  initial?: Omit<Provider, 'key'>; current?: Info['translator']; busy: boolean
}) {
  const [reveal, setReveal] = useState(false)
  const [url, setUrl] = useState(initial?.url ?? '')
  const sameService = current && url.trim().replace(/\/+$/, '') === current.url
  return (
    <fieldset disabled={busy}>
      <legend>
        第三方翻译服务 <small>OpenAI 兼容接口</small>
      </legend>
      <label>
        Base URL
        <input
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          name="translatorUrl"
          required
          spellCheck={false}
          placeholder="https://translate.example.com/v1"
          autoComplete="off"
          aria-describedby="endpointHint"
        />
      </label>
      <small className="fieldHint" id="endpointHint">
        程序会自动追加 /chat/completions。
      </small>
      <label htmlFor="translatorKey">API Key</label>
      <div className="password">
        <input
          id="translatorKey"
          name="translatorKey"
          required={!sameService}
          type={reveal ? 'text' : 'password'}
          placeholder={sameService ? '留空沿用已配置的密钥' : '输入该服务的 API Key'}
          autoComplete="new-password"
          autoCapitalize="none"
          spellCheck={false}
        />
        <button
          className="icon"
          type="button"
          aria-label={reveal ? '隐藏密钥' : '显示密钥'}
          onClick={() => setReveal(!reveal)}
        >
          {reveal ? <EyeOff /> : <Eye />}
        </button>
      </div>
      <label>
        模型 ID
        <input
          defaultValue={initial?.model}
          name="translatorModel"
          required
          placeholder="服务商提供的翻译模型 ID"
          spellCheck={false}
          autoCapitalize="none"
          autoComplete="off"
        />
      </label>
      <small className="fieldHint">
        每条指令（含英文）都先交给此服务英译，成功后才发送给 Claude。停用后无法发送新任务。
        配置保存到控制端系统凭据库，重启后自动恢复，停用时删除。
      </small>
    </fieldset>
  )
}

type PanelProps = {
  initial: 'projects' | 'settings' | 'translator' | 'import'
  computer?: Computer
  info: Info
  current: string
  loginCheck: ReactNode
  choose: (project: string, session?: string) => void
  close: () => void
}
type Page = PanelProps['initial'] | 'preview' | 'export' | { host?: Host; add?: boolean } | { scan: string }

export function Projects({ initial, computer, info, current, loginCheck, choose, close }: PanelProps) {
  const { hosts, local, translator, translatorIssue } = info
  const [imported, setImported] = useState<Imported>()
  const [page, setPage] = useState<Page>(() => {
    if (!local) return 'projects'
    const saved = computer && hosts.some((h) => isComputer(h, computer))
    if (initial === 'projects' && (computer ? !saved : !hosts.length)) return {}
    return initial
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  function back() {
    setError('')
    setPage('settings')
  }
  async function submit(work: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const warning = error && (
    <p className="warning" role="alert">
      {error}
    </p>
  )
  if (page === 'projects' || !local) return (
    <Modal title="切换项目" icon={<FolderOpen />} close={close}>
      {!hosts.length && <div className="notice">请先在控制端本机添加 SSH 主机和项目。</div>}
      <div className="hostList">
        {hosts.map((host) => (
          <section key={host.id}>
            <div className="hostLabel"><Server size={16} /><strong>{host.name}</strong></div>
            <ProjectRows host={host} current={current} choose={choose} links />
          </section>
        ))}
      </div>
      {local && (
        <div className="manageLink">
          <button onClick={() => setPage('settings')}>
            <Settings2 /> 管理主机与项目 <ChevronRight className="push" />
          </button>
        </div>
      )}
    </Modal>
  )
  if (page === 'export' || page === 'preview') return (
    <ExportConfig info={info} current={current} viewAll={page === 'preview'} back={back} close={close} />
  )
  if (page === 'import') return (
    <ImportConfig back={initial === 'import' ? close : back} close={close} done={(result) => {
      if (!result.translator) return choose(current || result.project || '')
      setImported(result)
      setPage('translator')
    }} />
  )
  if (page === 'translator') {
    const finish = () => choose(current || imported?.project || '')
    function save(fields?: FormData) {
      void submit(async () => {
        await post('translator', {
          translator: fields
            ? {
                url: fields.get('translatorUrl'),
                model: fields.get('translatorModel'),
                key: fields.get('translatorKey'),
              }
            : null,
        })
        finish()
      })
    }
    return (
      <Modal title="翻译供应商" icon={<Languages />} close={imported ? finish : close} locked={busy}>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save(new FormData(e.currentTarget))
          }}
        >
          {imported && (
            <div className="notice">
              {imported.saved ? '已保存 ' + imported.saved + ' 台主机。' : '主机清单没有变化。'}
              翻译服务尚未更改。请确认导入的地址可信，再填写自己的 Key。
            </div>
          )}
          {translatorIssue && !imported && (
            <div className="notice" role="alert">
              {translatorIssue}
              <button
                type="button"
                className="inlineAdd"
                disabled={busy}
                onClick={() =>
                  void submit(async () => {
                    await post('translator/reload', {})
                    choose(current)
                  })
                }
              >
                重新载入
              </button>
            </div>
          )}
          <TranslatorFields initial={imported?.translator ?? translator} current={translator} busy={busy} />
          {warning}
          <div className="actions">
            {!imported && (translator || translatorIssue) && (
              <button className="danger" type="button" disabled={busy} onClick={() => save()}>
                停用并删除
              </button>
            )}
            <button type="button" disabled={busy} onClick={imported ? finish : close}>
              {imported ? '暂不配置' : '取消'}
            </button>
            <button className="primary" disabled={busy}>
              {busy ? '保存中…' : '保存配置'}
            </button>
          </div>
        </form>
      </Modal>
    )
  }
  if (typeof page === 'object') {
    if ('scan' in page) {
      const host = hosts.find((h) => h.id === page.scan)
      return host ? <SessionScan host={host} select={choose} close={close} back={back} /> : (
        <Modal title="远端 Claude 会话" close={close}><p role="alert">主机已移除，请重新选择。</p></Modal>
      )
    }
    const { host, add } = page
    const title = add ? '添加项目' : host ? '编辑主机' : '添加主机'
    return (
      <Modal title={title} icon={<Server />} close={close} locked={busy}>
        <HostForm
          host={host}
          computer={computer}
          add={add}
          busy={busy}
          error={error}
          back={back}
          save={(body) =>
            void submit(async () => {
              const result: { projects: string[] } = await post(
                host ? 'hosts/' + host.id : 'hosts',
                body,
                host?.etag,
              )
              const added = result.projects.find((id) => !host?.projects.some((p) => p.id === id))
              const removed =
                host?.projects.some((p) => p.id === current) && !result.projects.includes(current)
              choose(added ?? (removed ? '' : current))
            })
          }
          remove={() =>
            void submit(async () => {
              await post('hosts/' + host!.id + '/remove', {}, host!.etag)
              choose(host!.projects.some((p) => p.id === current) ? '' : current)
            })
          }
        />
      </Modal>
    )
  }
  const projectCount = hosts.reduce((count, host) => count + host.projects.length, 0)
  const selectedHost = hosts.find((host) => host.projects.some((p) => p.id === current))
  const selected = selectedHost?.projects.find((p) => p.id === current)
  return (
    <Modal title="主机与项目" icon={<Server />} close={close}>
      <div className="manageHeading">
        <span>{hosts.length} 台主机 · {projectCount} 个项目</span>
        <button className="primary" onClick={() => setPage({})}><Plus /> 添加主机</button>
      </div>
      {!hosts.length && <div className="notice">手动添加 SSH 主机和项目目录，或导入已有配置。</div>}
      <div className="hostList managed">
        {hosts.map((host) => (
          <section key={host.id}>
            <HostHeading key={host.etag} host={host} edit={() => setPage({ host })} />
            <ProjectRows host={host} current={current} choose={choose} />
            <div className="hostScanActions">
              {host.projects.length < 32 && (
                <button className="inlineAdd" aria-label={host.name + ' 添加或扫描项目'}
                  onClick={() => setPage({ host, add: true })}>
                  <Plus size={15} /> 添加 / 扫描项目
                </button>
              )}
              <button className="inlineAdd" aria-label={host.name + ' 扫描全部会话'}
                title="通过 SSH 列出此主机上的 Claude 会话，包括尚未添加的目录"
                onClick={() => setPage({ scan: host.id })}>
                <ScanSearch size={15} /> 扫描全部会话
              </button>
            </div>
          </section>
        ))}
      </div>
      {loginCheck && selectedHost && selected && (
        <details className="connectionCheck">
          <summary>
            <ShieldCheck size={17} /> 连接检查
            <small title={selectedHost.name + ' · ' + selected.name}>{selectedHost.name} · {selected.name}</small>
            <ChevronRight size={16} />
          </summary>
          {loginCheck}
        </details>
      )}
      <div className="configActions">
        <button onClick={() => setPage('preview')} disabled={!hosts.length && !translator}><Eye /> 配置预览</button>
        <button onClick={() => setPage('import')}><FileUp /> 导入配置</button>
        <button onClick={() => setPage('export')} disabled={!hosts.length && !translator}><Download /> 导出配置</button>
      </div>
    </Modal>
  )
}

function ProjectRows({ host, current, choose, links }: Pick<PanelProps, 'current' | 'choose'> & {
  host: Host; links?: boolean
}) {
  return host.projects.map((p) => (
    <div className="projectLine" key={p.id}>
      <button className="projectItem" aria-current={current === p.id} onClick={() => choose(p.id)}>
        <Folder />
        <span>{p.name}{p.path && <small>{p.path}</small>}</span>
        {p.approvals > 0 ? (
          <small className="jobCount pending"><ShieldCheck /> {p.approvals} 待审批</small>
        ) : p.running > 0 && (
          <small className="jobCount"><LoaderCircle className="spin" /> {p.running} 运行中</small>
        )}
        {current === p.id && <Check aria-label="当前项目" />}
      </button>
      {links && <CopyLink project={p.id} />}
    </div>
  ))
}

const newProject = () => ({ id: crypto.randomUUID(), path: '', name: '' })

function HostForm({
  host,
  computer,
  add,
  busy,
  error,
  back,
  save,
  remove,
}: {
  host?: Host
  computer?: Computer
  add?: boolean
  busy: boolean
  error: string
  back: () => void
  save: (body: object) => void
  remove: () => void
}) {
  const [confirm, setConfirm] = useState(false)
  const existing = add && host ? host.projects.length : 0
  const [rows, setRows] = useState(() => [
    ...(host?.projects.map((p) => ({
      id: p.id,
      path: p.path!,
      name: p.name === baseName(p.path!) ? '' : p.name,
    })) ?? []),
    ...(!host || add ? [newProject()] : []),
  ])
  const [address, setAddress] = useState(host?.address ?? (computer?.host ? '@' + computer.host : ''))
  const login = useRef<HTMLInputElement>(null)
  const prefilled = !host && !!computer
  useEffect(() => {
    if (!prefilled) return
    // The dialog moves the focus when it opens. Afterwards the user name goes in front of the @.
    const frame = requestAnimationFrame(() => {
      login.current?.focus()
      login.current?.setSelectionRange(0, 0)
    })
    return () => cancelAnimationFrame(frame)
  }, [prefilled])
  const [port, setPort] = useState(String(host?.port ?? 22))
  const [terminal, setTerminal] = useState(!!host?.terminal)
  const [windows, setWindows] = useState(host ? isWindowsPath(host.projects[0]?.path ?? '') : !!computer?.windows)
  const check =
    address.trim() !== host?.address ||
    Number(port) !== host?.port ||
    rows.some((r) => !host?.projects.some((p) => p.path === trimPath(r.path)))
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (confirm) return
    save({
      name: add ? host?.name : new FormData(e.currentTarget).get('name'),
      address,
      port: Number(port),
      terminal,
      projects: rows.map(({ path, name }) => ({ path, name })),
    })
  }
  function append(path = '') {
    const blank = path && rows.slice(existing).find((row) => !row.path.trim())
    const row = { ...(blank || newProject()), path }
    setRows(blank ? rows.map((r) => (r === blank ? row : r)) : [...rows, row])
    if (!path) requestAnimationFrame(() => document.getElementById(row.id)?.focus())
  }
  return (
    <form onSubmit={submit} autoComplete="off">
      <fieldset disabled={busy || confirm} className="hostForm">
        {add && host ? (
          <div className="hostLabel">
            <Server size={16} />
            <strong>{host.name}</strong>
            <small className="push">已有 {existing} 个项目</small>
          </div>
        ) : (
          <>
            <label>
              主机别名
              <input
                name="name"
                autoFocus={!host && !computer}
                defaultValue={host?.name ?? computer?.name}
                placeholder="例如：开发机"
                required
                maxLength={64}
              />
            </label>
            <div className="fieldRow">
              <label>
                SSH 用户名@主机
                <input
                  required
                  ref={login}
                  placeholder="dev@work.example.ts.net"
                  value={address}
                  onChange={(e) => { setAddress(e.target.value); setTerminal(false) }}
                  maxLength={240}
                  spellCheck={false}
                />
              </label>
              <label className="sshPort">
                端口
                <input
                  required
                  type="number"
                  min={1}
                  max={65535}
                  value={port}
                  onChange={(e) => { setPort(e.target.value); setTerminal(false) }}
                />
              </label>
            </div>
            <small className="fieldHint">
              {!host && computer && '在 @ 前填写那台电脑的登录用户名。'}
              支持 Tailscale、EasyTier 和局域网的 IPv4，或完整 MagicDNS 名。需已验证指纹并能免交互登录。
            </small>
            {!host && (
              <label className="terminalChoice">
                <input type="checkbox" checked={windows} onChange={(e) => { setWindows(e.target.checked); setTerminal(false) }} />
                那台电脑是 Windows
              </label>
            )}
            {!host && (
              <details className="prepare">
                <summary>第一次连接这台电脑？先做这几步</summary>
                <PrepareSteps login={address} port={Number(port) || 22} windows={windows} />
              </details>
            )}
            {!windows && <label className="terminalChoice">
              <input type="checkbox" checked={terminal} onChange={(e) => setTerminal(e.target.checked)} />
              使用终端环境启动 Claude
            </label>}
            {terminal && <small className="fieldHint">会执行该账号的 Zsh / Bash 启动脚本，仅在信任时开启。</small>}
          </>
        )}
        <ProjectScan
          key={address + ':' + port + windows}
          windows={windows}
          host={host}
          address={address.trim()}
          port={Number(port)}
          paths={rows.map((r) => trimPath(r.path))}
          add={append}
        />
        <div className="projectFields">
          <div className="hostLabel">
            <strong>项目目录</strong>
            <button type="button" className="inlineAdd push" onClick={() => append()} disabled={rows.length >= 32}>
              <Plus size={14} />
              添加项目
            </button>
          </div>
          {rows.slice(existing).map((row, i) => (
            <div className="projectRow" key={row.id}>
              <input
                id={row.id}
                aria-label={'项目 ' + (i + 1) + ' 绝对路径'}
                placeholder={windows ? 'C:\\Users\\dev\\project' : '/home/dev/project'}
                value={row.path}
                required
                maxLength={1024}
                spellCheck={false}
                autoFocus={add && i === 0}
                onChange={(e) => setRows(rows.map((r) => (r === row ? { ...r, path: e.target.value } : r)))}
              />
              <input
                aria-label={'项目 ' + (i + 1) + ' 名称'}
                placeholder="项目名（可选）"
                maxLength={64}
                value={row.name}
                onChange={(e) => setRows(rows.map((r) => (r === row ? { ...r, name: e.target.value } : r)))}
              />
              {rows.length > existing + 1 && (
                <button
                  type="button"
                  className="icon"
                  aria-label={'移除项目 ' + (i + 1)}
                  onClick={() => setRows(rows.filter((r) => r !== row))}
                >
                  <X />
                </button>
              )}
            </div>
          ))}
          <small className="fieldHint">
            填远端真实绝对路径。项目名留空时使用目录名，同一主机内不可重名。
          </small>
        </div>
      </fieldset>
      <div className="notice">
        {confirm
          ? '从清单移除这台主机及全部项目？不会删除远端文件或本机会话历史。'
          : check
            ? '保存时通过 SSH 验证新增或变更的目录。清单保存在本机，重启后不自动连接。'
            : '仅更新本机清单，不连接 SSH，不删除远端文件或会话历史。'}
      </div>
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      <div className="actions hostActions">
        {confirm ? (
          <>
            <button type="button" disabled={busy} onClick={() => setConfirm(false)}>
              取消
            </button>
            <button type="button" className="danger" disabled={busy} onClick={remove}>
              确认移除
            </button>
          </>
        ) : (
          <>
            {host && !add && (
              <button type="button" className="danger" disabled={busy} onClick={() => setConfirm(true)}>
                移除主机
              </button>
            )}
            <button type="button" disabled={busy} onClick={back}>
              返回
            </button>
            <button className="primary" disabled={busy}>
              {busy ? (check ? '验证中…' : '保存中…') : check ? '验证并保存' : '保存'}
            </button>
          </>
        )}
      </div>
    </form>
  )
}
