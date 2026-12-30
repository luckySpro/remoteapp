import { createRoot } from 'react-dom/client'
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import {
  ArrowUp,
  Bot,
  ChevronDown,
  Code2,
  FileText,
  FileUp,
  FolderOpen,
  Languages,
  LoaderCircle,
  Menu,
  MessageSquare,
  Monitor,
  PanelLeft,
  Paperclip,
  Plus,
  ScanSearch,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Square,
  X,
  Bug,
  Files,
  WifiOff,
  BookOpen,
} from 'lucide-react'
import {
  AGENTS,
  agents,
  DEFAULT_MODE,
  formatSize,
  MAX_BYTES,
  MAX_FILES,
  MAX_TEXT,
  type AgentId,
  type ClaudeOptions,
  type Summary,
  type Info,
  type Session,
  type PermissionMode,
} from '../shared'
import { CopyLink, FileDrawer, Message, Modal, post, Preview } from './ui'
import { home, isComputer, isShortcut, readComputer, readTarget, targetHash, type Computer, type Target } from './routes'
import { Projects, useClaudeLoginCheck } from './Projects'
import { SessionScan } from './Discovery'
import { Guide } from './Guide'
import { Landscape } from './Landscape'
import { TokenStats } from './TokenStats'
import { ClaudePicker, claudeLabel } from './ClaudePicker'
import { agentModeHints, ApprovalCard, ModePicker, modeHints } from './ToolControls'
import { conversationUsage, threadMessages } from './usage'
import './style.css'

const suggestions = [
  {
    name: '分析项目',
    icon: ScanSearch,
    color: '#538b73',
    prompt: '分析当前项目的目录结构、技术栈和主要功能。',
  },
  {
    name: '审查代码',
    icon: Code2,
    color: '#637eb6',
    prompt: '审查当前项目的代码，指出潜在问题并给出修改建议。',
  },
  { name: '修复问题', icon: Bug, color: '#d8754d', prompt: '帮我定位并修复这个问题：' },
  {
    name: '生成文档',
    icon: FileText,
    color: '#9474ae',
    prompt: '为当前项目生成一份 Markdown 使用文档，作为文件供我下载。',
  },
]
const statuses = {
  idle: '',
  translating: '正在翻译',
  running: '正在工作',
  approval: '等待审批',
  stopping: '正在停止',
}
const isImage = (file: File) => /\.(?:png|webp|jpe?g|gif)$/i.test(file.name)
function DraftFile({ file, remove }: { file: File; remove: () => void }) {
  const [src, setSrc] = useState('')
  const [preview, setPreview] = useState(false)
  useEffect(() => {
    if (!isImage(file)) return
    const url = URL.createObjectURL(file)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  return (
    <div className="fileCard">
      {src ? (
        <button className="fileImage" onClick={() => setPreview(true)}>
          <img src={src} alt={file.name} />
        </button>
      ) : (
        <FileText />
      )}
      <span>
        {file.name}
        <small>{formatSize(file.size)}</small>
      </span>
      <button className="icon push" aria-label={`移除 ${file.name}`} onClick={remove}>
        <X />
      </button>
      {preview && <Preview title={file.name} src={src} close={() => setPreview(false)} />}
    </div>
  )
}

function upload(id: string, form: FormData, progress: (n: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('POST', `/api/sessions/${id}/turn`)
    request.responseType = 'json'
    request.timeout = 120000
    request.ontimeout = () => reject(new Error('上传超时，请先查看会话记录再决定是否重发。'))
    request.upload.onprogress = (e) => {
      if (e.lengthComputable) progress(Math.round((e.loaded / e.total) * 100))
    }
    request.onload = () =>
      request.status === 200
        ? resolve()
        : reject(new Error(request.response?.error || `发送失败：${request.status}`))
    request.onerror = () => reject(new Error('发送中断，请检查主机连接和会话记录。'))
    request.send(form)
  })
}

function ClaudeMark() {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true">
      {Array.from({ length: 13 }, (_, i) => (
        <path
          key={i}
          d={`M11 12L10.6 ${i % 2 ? 1 : 2}h2.7L13 12z`}
          fill="#d96c46"
          transform={`rotate(${(i * 360) / 13} 12 12)`}
        />
      ))}
    </svg>
  )
}

type Draft = { text: string; files: File[]; agent?: AgentId; claude?: ClaudeOptions; mode?: PermissionMode }
const savedAgent = () => AGENTS.find((id) => id === localStorage.getItem('agent')) ?? 'claude'
const blank: Draft = { text: '', files: [] }
const invalidLink = '项目或会话链接无效，请重新选择。'
const initial = readTarget(
  location.hash && !isShortcut(location.hash)
    ? location.hash
    : targetHash(sessionStorage.getItem('project') ?? ''),
)
type View = { target: string; info: Info; sessions: Summary[]; session: Session | null }
type Dialog = 'projects' | 'settings' | 'translator' | 'import' | 'files' | 'connect' | 'search' | 'usage' | 'claude' | 'scan' | 'help' | null
function App() {
  const [view, setView] = useState<View>()
  const [{ project: pid, id: sid }, setTarget] = useState(initial ?? home)
  const lastSession = useRef(new Map<string, string>())
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const draftKey = targetHash(pid, sid)
  const { text, files, mode: draftMode } = drafts[draftKey] ?? blank
  function edit(patch: Partial<Draft>) {
    if (!pid || pid !== sync.current.project || sid !== sync.current.id) return
    setDrafts((prev) => ({ ...prev, [draftKey]: { ...(prev[draftKey] ?? blank), ...patch } }))
  }
  const [online, setOnline] = useState(false)
  const [connection, reconnect] = useState(0)
  const [syncError, setSyncError] = useState('')
  const [error, setError] = useState(initial ? '' : invalidLink)
  const [progress, setProgress] = useState<number>()
  const [dialog, setDialog] = useState<Dialog>(null)
  const [computer, setComputer] = useState<Computer>()
  const [search, setSearch] = useState('')
  const [collapsed, setCollapsed] = useState(false)
  const [mobile, setMobile] = useState(false)
  const [drag, setDrag] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null),
    fileInput = useRef<HTMLInputElement>(null),
    scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const sync = useRef({ id: sid, project: pid, initial: !!initial && !pid, busy: false, dirty: false })
  const info = view?.info
  const local = info?.local
  const firstRun = local && !info.hosts.length
  const sessions = view?.target === pid ? view.sessions : []
  const session = view?.session?.project === pid && view.session.id === sid ? view.session : null
  const { turns, replies, lastCall } = useMemo(
    () => conversationUsage(session?.messages ?? []),
    [session?.messages],
  )
  const claude = drafts[draftKey]?.claude ?? {
    model: lastCall?.configuredModel,
    effort: lastCall?.configuredEffort,
  }
  const lastMessage = session?.messages.at(-1)
  // An agent keeps its own history, so the choice is fixed once the session has started.
  const locked = !!session && (!!session.messages.length || !!session.remoteOnly)
  const agent = locked ? session.agent : drafts[draftKey]?.agent ?? savedAgent()
  const host = info?.hosts.find((h) => h.projects.some((p) => p.id === pid))
  const project = host?.projects.find((p) => p.id === pid)
  const label = project
    ? host!.name + ' · ' + project.name
    : info?.hosts.length
      ? '选择项目'
      : info?.local
        ? '添加主机'
        : '待配置'
  const other = info?.hosts.flatMap((h) => h.projects).filter((p) => p.id !== pid) ?? []
  const approvals = other.reduce((n, p) => n + p.approvals, 0)
  const running = other.reduce((n, p) => n + p.running, 0)
  const status = session?.status ?? 'idle'
  const sending = progress !== undefined,
    active = status !== 'idle',
    empty = !session?.messages.length
  const chosen = (active ? undefined : draftMode) ?? turns.at(-1)?.mode ?? DEFAULT_MODE
  const mode = agent !== 'claude' && chosen === 'auto' ? 'default' : chosen
  const loginCheck = useClaudeLoginCheck(local && project && !active ? pid : '', host)
  const close = () => {
    setDialog(null)
    setComputer(undefined)
  }
  const navigate = useCallback(({ project, id }: Target, replace = false) => {
    const hash = targetHash(project, id)
    if (hash !== location.hash) {
      const url = '/' + hash
      if (replace) history.replaceState(null, '', url)
      else history.pushState(null, '', url)
    }
    Object.assign(sync.current, { project, id, initial: false })
    setTarget({ project, id })
    setMobile(false)
    setDialog(null)
    setError('')
    stick.current = true
  }, [])
  useEffect(() => {
    function followLink() {
      if (isShortcut(location.hash)) return
      const target = readTarget(location.hash)
      navigate(target ?? home, true)
      if (!target) setError(invalidLink)
    }
    if (!location.hash && initial?.project)
      history.replaceState(null, '', targetHash(initial.project, initial.id))
    window.addEventListener('hashchange', followLink)
    return () => window.removeEventListener('hashchange', followLink)
  }, [navigate])
  // A local shortcut can open the form, but never supplies provider values.
  useEffect(() => {
    if (local === undefined || sending || dialog) return
    function openProvider() {
      if (location.hash !== '#translator') return
      history.replaceState(null, '', '/' + targetHash(pid, sid))
      if (local) setDialog('translator')
      else setError('请在控制端本机打开「翻译供应商」进行配置。')
    }
    openProvider()
    window.addEventListener('hashchange', openProvider)
    return () => window.removeEventListener('hashchange', openProvider)
  }, [local, sending, dialog, pid, sid])
  // A computer picked in RemoteApp: open its project, or the form with its name and address filled in.
  useEffect(() => {
    if (!info || sending || dialog) return
    function openComputer() {
      if (location.hash === '#help') {
        history.replaceState(null, '', '/' + targetHash(pid, sid))
        return setDialog('help')
      }
      const picked = readComputer(location.hash)
      if (!picked || !info) return
      history.replaceState(null, '', '/' + targetHash(pid, sid))
      if (!info.local) return setError('请在控制端本机添加主机。')
      const known = info.hosts.filter((h) => isComputer(h, picked))
      const projects = known.flatMap((h) => h.projects)
      // A name alone is a hint: show the saved host and let the person pick, never enter it directly.
      if (picked.host && projects.length === 1) return navigate({ project: projects[0].id, id: lastSession.current.get(projects[0].id) ?? '' })
      setComputer(picked)
      setDialog('projects')
    }
    openComputer()
    window.addEventListener('hashchange', openComputer)
    return () => window.removeEventListener('hashchange', openComputer)
  }, [info, sending, dialog, pid, sid, navigate])
  // One in-flight snapshot and one queued refresh, even while tokens arrive faster than the network.
  const refresh = useCallback(async () => {
    const state = sync.current
    if (state.busy) {
      state.dirty = true
      return
    }
    state.busy = true
    do {
      state.dirty = false
      const { id, project } = state
      try {
        const q = new URLSearchParams({ project, id })
        const r = await fetch('/api/state?' + q, { signal: AbortSignal.timeout(15000) })
        const data = await r.json()
        if (project !== state.project || id !== state.id) continue
        if (r.status === 404 && (project || id)) {
          // A removed destination must never redirect its unsent text or files to the next host.
          navigate(home, true)
          state.dirty = true
          lastSession.current.delete(project)
          setDrafts((prev) => {
            const next = { ...prev }
            delete next[targetHash(project, id)]
            return next
          })
          setError('原项目或会话已不可用，已清除对应草稿。请重新选择项目。')
          continue
        }
        if (!r.ok) throw new Error(data.error)
        const projects = (data.info as Info).hosts.flatMap((h) => h.projects)
        if (state.initial && projects.length === 1) {
          state.project = projects[0].id
          setTarget({ project: state.project, id: '' })
          if (!isShortcut(location.hash)) history.replaceState(null, '', targetHash(state.project))
        }
        state.initial = false
        const valid = new Set(projects.map((p) => p.id))
        for (const key of lastSession.current.keys()) if (!valid.has(key)) lastSession.current.delete(key)
        setDrafts((prev) => {
          const gone = Object.keys(prev).filter((key) => !valid.has(readTarget(key)!.project))
          if (!gone.length) return prev
          const next = { ...prev }
          for (const key of gone) delete next[key]
          return next
        })
        setView({ ...data, target: project })
        setSyncError('')
      } catch (err) {
        if (project === state.project && id === state.id) setSyncError((err as Error).message)
      }
    } while (state.dirty)
    state.busy = false
  }, [navigate])
  useEffect(() => {
    if (pid) {
      sessionStorage.setItem('project', pid)
      lastSession.current.set(pid, sid)
    } else sessionStorage.removeItem('project')
    void refresh()
  }, [pid, sid, refresh])
  useEffect(() => {
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/events`)
    socket.onmessage = () => {
      setOnline(true)
      void refresh()
    }
    socket.onclose = () => setOnline(false)
    function resume() {
      if (document.hidden) return
      if (socket.readyState === WebSocket.OPEN) void refresh()
      else if (socket.readyState === WebSocket.CLOSED) reconnect((n) => n + 1)
    }
    window.addEventListener('online', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      window.removeEventListener('online', resume)
      document.removeEventListener('visibilitychange', resume)
      socket.onmessage = socket.onclose = null
      socket.close()
    }
  }, [connection, refresh])
  useEffect(() => {
    document.title = [session?.title, project?.name, 'AgentLive'].filter(Boolean).join(' · ')
  }, [session?.title, project?.name])
  useEffect(() => {
    if (stick.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [session])
  useEffect(() => {
    if (input.current) {
      input.current.style.height = 'auto'
      input.current.style.height = `${input.current.scrollHeight}px`
    }
  }, [text, empty])
  function choose(target: string, session?: string) {
    if (sending || pid !== sync.current.project || sid !== sync.current.id) return
    setMobile(false)
    close()
    setError('')
    if (target === pid && !session) {
      void refresh()
      return
    }
    navigate({ project: target, id: session ?? lastSession.current.get(target) ?? '' })
  }
  function select(id = '') {
    if (sending) return
    if (!project) {
      setDialog('projects')
      return
    }
    navigate({ project: pid, id })
    if (!id) requestAnimationFrame(() => input.current?.focus())
  }
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setMobile(false)
      if (!dialog && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  function insertPrompt(prompt: string) {
    if (sending || active) return
    if (!project) {
      setDialog('projects')
      return
    }
    const next = text ? text + '\n' + prompt : prompt
    if (next.length > MAX_TEXT) {
      setError('加入建议后消息过长，请先缩短草稿。')
      return
    }
    edit({ text: next })
    setError('')
    input.current?.focus()
  }
  function addFiles(add: File[]) {
    if (sending || active) return
    if (!project) {
      setDialog('projects')
      return
    }
    const list = [...files, ...add]
    if (list.length > MAX_FILES || list.reduce((sum, f) => sum + f.size, 0) > MAX_BYTES) {
      setError('每次最多发送 8 个文件，合计不超过 25 MB。')
      return
    }
    edit({ files: list })
    setError('')
  }
  function drop(e: DragEvent) {
    e.preventDefault()
    setDrag(false)
    addFiles(Array.from(e.dataTransfer.files))
  }
  async function action(path: string, body: object = {}) {
    setError('')
    try {
      await post(`sessions/${sid}/${path}`, body)
      await refresh()
    } catch (e) {
      if (sid === sync.current.id) setError((e as Error).message)
    }
  }
  async function send() {
    if (sending || active || (sid && !session) || !online || syncError) return
    if (!project) {
      setDialog('projects')
      return
    }
    if (!text.trim() && !files.length) {
      input.current?.focus()
      return
    }
    const data = new FormData()
    data.set('text', text)
    data.set('agent', agent)
    if (agent === 'claude' && claude.model) data.set('model', claude.model)
    if (agent === 'claude' && claude.effort) data.set('effort', claude.effort)
    data.set('mode', mode)
    files.forEach((file) => data.append('file', file))
    setProgress(0)
    setError('')
    stick.current = true
    let id = sid
    try {
      if (!id) {
        id = (await post('sessions', { project: project.id })).id
        if (sync.current.project !== pid || sync.current.id !== sid) return
        // Move the new draft to its permanent address before uploading. A failed send is editable there.
        setDrafts((prev) => {
          const next = { ...prev, [targetHash(pid, id)]: prev[draftKey] }
          delete next[draftKey]
          return next
        })
        navigate({ project: pid, id })
      }
      await upload(id, data, setProgress)
      setDrafts((prev) => {
        const next = { ...prev }
        delete next[targetHash(pid, id)]
        return next
      })
      await refresh()
    } catch (e) {
      setError((sync.current.project === pid && sync.current.id === id ? '' : '此前会话：') + (e as Error).message)
    } finally {
      setProgress(undefined)
    }
  }
  function row(s: Summary) {
    return (
      <a
        key={s.id}
        href={'/' + targetHash(s.project, s.id)}
        aria-current={s.id === sid ? 'page' : undefined}
        className={'historyItem ' + (s.id === sid ? 'selected' : '')}
        onClick={(e) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
          e.preventDefault()
          select(s.id)
        }}
      >
        {s.status === 'idle' ? (
          <MessageSquare />
        ) : s.status === 'approval' ? (
          <ShieldCheck />
        ) : (
          <LoaderCircle className="spin" />
        )}
        <span>{s.title}</span>
      </a>
    )
  }
  const approval = session?.approvals[0]
  return (
    <div className={`app ${collapsed ? 'collapsed' : ''} ${mobile ? 'mobileOpen' : ''}`}>
      {mobile && <button className="veil" onClick={() => setMobile(false)} aria-label="关闭侧栏" />}
      <aside>
        <div className="brand">
          <img src="/agent.svg" alt="" />
          AgentLive
          <button
            className="icon push"
            aria-label="收起侧栏"
            onClick={() => {
              setCollapsed(true)
              setMobile(false)
            }}
          >
            <PanelLeft />
          </button>
        </div>
        <button className="new primary" onClick={() => select()} disabled={sending}>
          <Plus />
          新建会话<kbd>{navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'} K</kbd>
        </button>
        <button
          className="nav"
          onClick={() => {
            setSearch('')
            setDialog('search')
          }}
        >
          <Search />
          搜索会话
        </button>
        <div className="navLabel">
          最近会话
          {local && project && (
            <button
              className="inlineAdd push"
              title="通过 SSH 扫描当前项目的会话标题、编号和时间，不调用模型"
              disabled={sending}
              onClick={() => setDialog('scan')}
            >
              <ScanSearch size={14} />
              扫描 Claude 会话
            </button>
          )}
        </div>
        <nav>
          {!sid && (
            <button
              className="historyItem selected"
              onClick={() => {
                setMobile(false)
                input.current?.focus()
              }}
            >
              <MessageSquare />
              新会话
            </button>
          )}
          {sessions.map(row)}
        </nav>
        <div className="bottomNav">
          <button className="nav" disabled={sending} onClick={() => setDialog('help')}>
            <BookOpen />
            使用说明
          </button>
          <button className="nav" disabled={sending || !info} onClick={() => setDialog('settings')}>
            <Server />
            {local ? '主机与项目' : '切换项目'}
          </button>
          {local && (
            <button
              className="nav providerNav"
              title="配置翻译供应商的 Base URL、API Key 和模型 ID"
              aria-haspopup="dialog"
              disabled={sending}
              onClick={() => setDialog('translator')}
            >
              <Languages />
              <span>
                翻译供应商<small>URL · API Key</small>
              </span>
              <small className={info.translator ? 'configured' : ''}>
                {info.translatorIssue ? '读取失败' : info.translator ? '已配置' : '可选'}
              </small>
            </button>
          )}
          <button className="machine" onClick={() => setDialog('connect')}>
            <span>
              <Monitor />
              <i className={online ? 'dot' : 'dot off'} />
            </span>
            <span>
              {info?.local ? '本机控制端' : '远程控制端'}
              <small>
                {info?.platform} · {online ? '已连接' : '未连接'}
              </small>
            </span>
            <ChevronDown className="push" />
          </button>
        </div>
      </aside>
      <main
        onDragOver={(e) => {
          e.preventDefault()
          if (e.dataTransfer.types.includes('Files')) setDrag(true)
        }}
        onDrop={drop}
      >
        <header>
          <button className="icon expand" aria-label="展开侧栏" onClick={() => setCollapsed(false)}>
            <PanelLeft />
          </button>
          <button className="icon mobileMenu" aria-label="会话菜单" onClick={() => setMobile(true)}>
            <Menu />
          </button>
          <button
            className="project"
            aria-label={project ? '切换项目：' + label : label}
            aria-haspopup="dialog"
            title={project?.path ? label + ' · ' + project.path : label}
            disabled={sending || !info}
            onClick={() => setDialog('projects')}
          >
            <FolderOpen />
            {project ? (
              <span className="targetName">
                <span>{host!.name}</span>
                <span>{project.name}</span>
              </span>
            ) : (
              <span>{label}</span>
            )}
            {running > 0 && (
              <small
                className={'jobCount' + (approvals ? ' pending' : '')}
                title={approvals ? '其他项目有待审批任务' : '其他项目正在运行'}
              >
                {approvals ? <ShieldCheck /> : <LoaderCircle className="spin" />}
                {approvals || running}
              </small>
            )}
            <ChevronDown size={14} />
          </button>
          <span className="slash">/</span>
          <span className="title">{session?.title || '新会话'}</span>
          {project && (!sid || session) && <CopyLink key={draftKey} project={pid} id={sid} />}
          {session && turns.length > 0 && (
            <TokenStats
              turns={turns}
              active={active}
              open={dialog === 'usage'}
              toggle={() => setDialog(dialog === 'usage' ? null : 'usage')}
            />
          )}
          <button
            className={turns.length ? 'topFiles' : 'topFiles push'}
            aria-label="会话文件"
            title="会话文件"
            onClick={() => setDialog('files')}
          >
            <Files />
            <span>会话文件</span>
          </button>
          {local && (
            <button
              className="icon mobileSettings"
              disabled={sending}
              aria-label="翻译供应商"
              title="翻译供应商 · URL 和 API Key"
              aria-haspopup="dialog"
              onClick={() => setDialog('translator')}
            >
              <Settings />
            </button>
          )}
        </header>
        {empty && <Landscape />}
        <div className={empty ? 'stage' : 'stage chat'}>
          {empty ? (
            <div className="hero">
              <div className="mascot">
                <i />
                <img src="/agent.svg" alt="" />
                <b />
              </div>
              {firstRun ? (
                <>
                  <h1>连接远端的编程助手</h1>
                  <small>通过 SSH 连接远端项目，支持 Tailscale 和 EasyTier</small>
                </>
              ) : session?.remoteOnly ? (
                <>
                  <h1>继续远端会话</h1>
                  <p className="remoteTitle">{session.title}</p>
                  <small>旧消息仅保留在远端。发送后，Claude 将沿用原会话上下文。</small>
                </>
              ) : <h1>想让 {agents[agent].name} 做什么？</h1>}
            </div>
          ) : (
            <div
              className="scroll"
              ref={scroller}
              onScroll={(e) => {
                const s = e.currentTarget
                stick.current = s.scrollHeight - s.scrollTop - s.clientHeight < 80
              }}
            >
              <div className="thread">
                {threadMessages(session!).map((msg) => (
                  <Message
                    key={msg.id}
                    msg={msg}
                    agent={agent}
                    claude={replies.get(msg.id)}
                    idle={!active && !sending}
                    insertPrompt={insertPrompt}
                    sid={sid}
                    translate={info?.translator && (() => void action('translate', { messageId: msg.id }))}
                  />
                ))}
                {lastMessage?.role === 'error' &&
                  lastMessage.text.includes('authentication_failed') &&
                  loginCheck}
              </div>
            </div>
          )}
          <div className="entry">
            {((!online && view) || syncError) && (
              <div className="warning">
                <WifiOff />
                {syncError || '连接已断开，任务可在主机继续。'}
                <button
                  onClick={() => {
                    setOnline(false)
                    reconnect((n) => n + 1)
                    void refresh()
                  }}
                >
                  重新连接
                </button>
              </div>
            )}
            {error && (
              <div role="alert" className="warning">
                {error}
                <button className="icon push" onClick={() => setError('')} aria-label="关闭提示">
                  <X />
                </button>
              </div>
            )}
            {approval && (
              <ApprovalCard
                key={approval.id}
                request={approval}
                target={label}
                decide={(accept) => action('approval', { id: approval.id, accept })}
              />
            )}
            {(active || sending) && (
              <div className="runState" role="status">
                <LoaderCircle className="spin" />
                {sending ? (files.length ? `上传中 ${progress}%` : '提交中') :
                  status === 'translating' && lastMessage?.role === 'user' ? '正在英译，尚未发送' : statuses[status]}
              </div>
            )}
            {firstRun ? (
              <div className="setupStart actions">
                <button className="primary" onClick={() => setDialog('projects')}><Plus /> 添加主机</button>
                <button onClick={() => setDialog('import')}><FileUp /> 导入配置</button>
                <button onClick={() => setDialog('help')}><BookOpen /> 使用说明</button>
              </div>
            ) : <div className="composer">
              {!!files.length && (
                <div className="fileList drafts">
                  {files.map((file, i) => (
                    <DraftFile
                      key={`${file.name}-${i}`}
                      file={file}
                      remove={() => {
                        if (!sending) edit({ files: files.filter((_, j) => i !== j) })
                      }}
                    />
                  ))}
                </div>
              )}
              <textarea
                ref={input}
                aria-label="任务内容"
                rows={1}
                value={text}
                readOnly={sending || !project}
                onClick={() => {
                  if (!project && info && !sending) setDialog('projects')
                }}
                maxLength={MAX_TEXT}
                placeholder={
                  project
                    ? '描述你的任务，或拖入图片和文件…'
                    : info?.hosts.length
                      ? '请选择一个远端项目…'
                      : info?.local
                        ? '请先添加运行编程助手的 SSH 主机…'
                        : '请先在控制端配置 SSH 远端项目…'
                }
                onChange={(e) => edit({ text: e.target.value })}
                onPaste={(e) => {
                  if (e.clipboardData.files.length) {
                    e.preventDefault()
                    addFiles(Array.from(e.clipboardData.files))
                  }
                }}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Enter' &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    window.matchMedia('(pointer: fine)').matches
                  ) {
                    e.preventDefault()
                    void send()
                  }
                }}
              />
              <div className="toolbar">
                <input
                  type="file"
                  hidden
                  multiple
                  ref={fileInput}
                  onChange={(e) => {
                    addFiles(Array.from(e.target.files ?? []))
                    e.target.value = ''
                  }}
                />
                <button
                  className="icon attach"
                  title="添加图片或文件"
                  aria-label="添加图片或文件"
                  disabled={active || sending || !project}
                  onClick={() => fileInput.current?.click()}
                >
                  <Paperclip />
                </button>
                <span className="sep" />
                <button
                  className="model"
                  aria-haspopup="dialog"
                  title={project ? '切换编程助手和模型' : label}
                  disabled={sending || !info || active || (!!sid && !session)}
                  onClick={() => setDialog(project ? 'claude' : 'projects')}
                >
                  {agent === 'claude' ? <ClaudeMark /> : <Bot size={18} />}
                  <span>{!project ? label : agent === 'claude' ? 'Claude · ' + claudeLabel(claude) : agents[agent].label}</span>
                  <ChevronDown size={14} />
                </button>
                {project && (
                  <ModePicker
                    claude={agent === 'claude'}
                    mode={mode}
                    disabled={active || sending || (!!sid && !session)}
                    change={(mode) => edit({ mode })}
                  />
                )}
                {info?.translator && (
                  <span className="language push" title="指令先译成英文再发送，翻译失败不发送">
                    <Languages /> 英译后发送
                  </span>
                )}
                {active ? (
                  <button
                    className="send stop"
                    title="停止"
                    aria-label="停止任务"
                    disabled={status === 'stopping'}
                    onClick={() => void action('stop')}
                  >
                    <Square size={15} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    className="send"
                    title={project ? '发送' : label}
                    disabled={sending || !online || !!syncError || (!!sid && !session)}
                    aria-label={project ? '发送' : label}
                    onClick={() => void send()}
                  >
                    <ArrowUp size={22} strokeWidth={2.4} />
                  </button>
                )}
              </div>
              {project && !active && (
                <div className="toolHint" role="status">
                  <ShieldCheck />
                  {agent === 'claude' || mode === 'auto' ? modeHints[mode] : agentModeHints[mode]}
                </div>
              )}
            </div>}
            {empty && !firstRun && !session?.remoteOnly && (
              <div className="suggestions">
                {suggestions.map(({ name, icon: Icon, color, prompt }) => (
                  <button
                    key={name}
                    disabled={sending || !info}
                    onClick={() => insertPrompt(prompt)}
                  >
                    <Icon color={color} />
                    {name}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        {drag && (
          <div className="drop" onDragLeave={() => setDrag(false)}>
            <Paperclip />
            松开以添加附件
          </div>
        )}
      </main>
      {dialog === 'files' && <FileDrawer messages={session?.messages ?? []} sid={sid} close={close} />}
      {dialog === 'help' && <Guide close={close} />}
      {dialog === 'scan' && local && project && host && (
        <SessionScan host={host} project={pid} select={choose} close={close} />
      )}
      {dialog === 'claude' && project && (
        <ClaudePicker
          agent={agent}
          locked={locked}
          initial={claude}
          lastUsage={lastCall?.usage}
          close={close}
          apply={(claude, agent) => {
            edit({ claude, agent })
            localStorage.setItem('agent', agent)
            close()
          }}
        />
      )}
      {(dialog === 'settings' || dialog === 'projects' || dialog === 'translator' || dialog === 'import') && info && (
        <Projects
          initial={dialog}
          computer={computer}
          info={info}
          current={pid}
          loginCheck={loginCheck}
          choose={choose}
          close={close}
        />
      )}
      {dialog === 'connect' && (
        <Modal title="连接信息" icon={<Monitor />} close={close}>
          <p>
            {info?.platform} · {info?.local ? '本机访问' : 'Tailscale Serve'} · {online ? '已连接' : '未连接'}
          </p>
          <p>SSH 远端项目：{label}</p>
          <div className="notice">
            已连接指浏览器连接到控制端。发送任务时，控制端会通过 SSH 在远端项目里启动或续聊你选的编程助手。
          </div>
        </Modal>
      )}
      {dialog === 'search' && (
        <Modal title="搜索会话" icon={<Search />} close={close}>
          <input
            placeholder="输入会话标题"
            autoFocus
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="searchResults">
            {sessions.filter((s) => s.title.toLowerCase().includes(search.toLowerCase())).map(row)}
            <div className="noResults">没有匹配的会话</div>
          </div>
        </Modal>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
