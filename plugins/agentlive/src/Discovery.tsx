import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, Folder, Link2, LoaderCircle, MessageSquare, Plus, ScanSearch } from 'lucide-react'
import { baseName, type ClaudeProject, type ClaudeSession, type Host, type HostSession, type Scan } from '../shared.js'
import { Modal, post } from './ui.js'

function Filter({ query, change, placeholder }: { query: string; change: (value: string) => void; placeholder?: string }) {
  return (
    <input
      type="search"
      aria-label="筛选扫描结果"
      placeholder={placeholder ?? '筛选扫描结果'}
      value={query}
      onChange={(e) => change(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }}
    />
  )
}

export function ProjectScan({
  host, address, port, windows, paths, add,
}: {
  host?: Host
  address: string
  port: number
  windows: boolean
  paths: string[]
  add: (path: string) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<Scan<ClaudeProject>>()
  const [query, setQuery] = useState('')
  const matches = result?.items.filter((p) => p.path.toLowerCase().includes(query.trim().toLowerCase()))
  const full = paths.filter(Boolean).length >= 32
  async function scan() {
    setBusy(true)
    setError('')
    setResult(undefined)
    setQuery('')
    try {
      const saved = host && host.address === address && host.port === port
      setResult(await post('scan/projects', saved ? { host: host.id } : { address, port, windows }, saved ? host.etag : undefined))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="discovery">
      <div className="hostLabel">
        <button type="button" className="inlineAdd" disabled={busy || !address || !port} onClick={scan}>
          {busy ? <LoaderCircle className="spin" /> : <ScanSearch />}
          {busy ? '扫描中…' : result ? '重新扫描' : '扫描 Claude 项目'}
        </button>
        {result && <button type="button" className="push" onClick={() => setResult(undefined)}>收起</button>}
      </div>
      <small>仅查这台主机上 Claude Code 用过的目录。点选填入，验证后才保存。</small>
      {error && <p role="alert" className="warning">{error}</p>}
      {result && matches && (
        <>
          {result.items.length > 6 && <Filter query={query} change={setQuery} />}
          <div className="scanList">
            {matches.map(({ path }) => {
              const added = paths.includes(path)
              return (
                <button type="button" key={path} className="projectItem" disabled={added || full} onClick={() => add(path)}>
                  <Folder /><span>{path}</span>{added ? <Check /> : <Plus />}
                </button>
              )
            })}
          </div>
          {!matches.length && <small role="status">{result.items.length ? '没有匹配的目录。' : '未发现可添加的 Claude 项目，可手动填入目录。'}</small>}
          {result.partial && <small>仅显示部分结果，未列出的目录可以手动添加。</small>}
          {full && <small>每台主机最多添加 32 个项目。</small>}
        </>
      )}
    </div>
  )
}

export function SessionScan({
  host, project, select, close, back,
}: {
  host: Host
  project?: string
  select: (project: string, id: string) => void
  close: () => void
  back?: () => void
}) {
  const [source] = useState(host)
  const [result, setResult] = useState<Scan<HostSession>>()
  const [choice, setChoice] = useState<HostSession>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState('')
  const [query, setQuery] = useState('')
  const mounted = useRef(false)
  const changed = source.etag !== host.etag
  const current = source.projects.find((p) => p.id === project)
  const byPath = new Map(source.projects.map((p) => [p.path, p]))
  const destination = choice && byPath.get(choice.path)
  const full = !destination && source.projects.length >= 32
  const term = query.trim().toLowerCase()
  const matches = !term ? result?.items : result?.items.filter((s) =>
    [s.title, s.id, s.path, byPath.get(s.path)?.name].some((field) => field?.toLowerCase().includes(term)),
  )
  async function scan() {
    setPending('scan')
    setError('')
    setResult(undefined)
    setQuery('')
    try {
      if (project) {
        const path = current?.path
        if (!path) throw new Error('项目已移除，请重新选择。')
        const list: Scan<ClaudeSession> = await post('projects/' + project + '/scan', {}, source.etag)
        setResult({ ...list, items: list.items.map((s) => ({ ...s, path })) })
      } else {
        setResult(await post('hosts/' + source.id + '/scan-sessions', {}, source.etag))
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPending('')
    }
  }
  // Only a local scan button mounts this dialog. Navigation and host updates never trigger scans.
  useEffect(() => {
    mounted.current = true
    void scan()
    return () => { mounted.current = false }
  }, [])
  function pick(s: HostSession) {
    const target = byPath.get(s.path)
    if (target && s.linked) return select(target.id, s.linked)
    if (project) return void link(s)
    setChoice(s)
  }
  async function link(s: HostSession, name?: string) {
    setPending(s.id)
    setError('')
    try {
      const target = byPath.get(s.path)
      const body = { sessionId: s.id }
      if (target) {
        const { id } = await post('projects/' + target.id + '/link', body, source.etag)
        if (mounted.current) select(target.id, id)
      } else {
        const { project, id } = await post('hosts/' + source.id + '/add-and-link',
          { ...body, path: s.path, name }, source.etag)
        if (mounted.current) select(project, id)
      }
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setPending('')
    }
  }
  function confirm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!choice || pending || full) return
    const name = new FormData(e.currentTarget).get('name')?.toString().trim() || baseName(choice.path)
    if (!destination) {
      if (name.length > 64) return setError('请填写 64 字以内的项目名称。')
      if (source.projects.some((p) => p.name === name)) return setError('这台主机已有同名项目，请修改项目名称。')
    }
    void link(choice, name)
  }
  const title = choice ? '确认关联会话' : project ? '远端 Claude 会话' : '主机全部会话'
  return (
    <Modal title={title} icon={<ScanSearch />} close={close} locked={!!pending && pending !== 'scan'}>
      <div className="sessionScan">
        <strong>{source.name}{current ? ' · ' + current.name : ''}</strong>
        {!choice && !changed && result && (
          <small className="scanCount" role="status">{term && matches?.length + ' / '}{result.items.length} 条会话</small>
        )}
        {changed ? <p role="alert">主机配置已变更，请关闭后重新扫描。</p> : (
          <>
            {choice && (
              <form className="sessionConfirm" onSubmit={confirm}>
                <div className="notice">
                  <strong>{choice.title || '未命名会话'}</strong>
                  <small>{choice.id}</small>
                  <div>原目录：<bdi>{choice.path}</bdi></div>
                </div>
                {destination ? <p>关联到已有项目「{destination.name}」。</p> : full ? (
                  <p role="alert">这台主机已有 32 个项目，无法添加新目录。</p>
                ) : (
                  <label>新项目名称
                    <input name="name" maxLength={64} disabled={!!pending} autoComplete="off"
                      placeholder="留空使用目录名" defaultValue={baseName(choice.path)}
                      onChange={() => setError('')} />
                  </label>
                )}
                {!full && <small className="fieldHint">
                  {destination ? '将重新核对目录和会话编号。' : '验证通过后，将原目录添加为项目并关联这条会话。'}
                  不导入旧消息，发送时才续聊。
                </small>}
                {error && <p role="alert" className="warning">{error}</p>}
                <div className="actions">
                  <button type="button" disabled={!!pending} onClick={() => { setChoice(undefined); setError('') }}>返回列表</button>
                  {!full && <button className="primary" disabled={!!pending}>
                    {pending ? '验证中…' : destination ? '确认关联' : '验证并添加项目'}
                  </button>}
                </div>
              </form>
            )}
            <div hidden={!!choice}>
              <small className="fieldHint">
                {!project && '含未添加的目录，按最近更新排序。'}
                只关联标题和编号，不导入旧消息。请勿与终端同时操作同一会话。
              </small>
              {result && (project ? result.items.length > 6 : result.items.length > 0) &&
                <Filter query={query} change={setQuery} placeholder={project ? '按标题或会话编号筛选' : '按标题、目录或会话编号筛选'} />}
              <div className="scanList">
                {matches?.map((s) => (
                  <button key={s.path + ':' + s.id} className="projectItem" disabled={!!pending} onClick={() => pick(s)}>
                    {s.linked ? <Link2 /> : <MessageSquare />}
                    <span>
                      {s.title || '未命名会话'}
                      {!project && <small className="scanPath" title={s.path}>{s.path}</small>}
                      <small>
                        {new Date(s.updated).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}
                        {' · ' + s.id.slice(0, 8)}
                        {!project && ' · ' + (byPath.get(s.path)?.name || '未添加目录')}
                      </small>
                    </span>
                    {pending === s.id ? <LoaderCircle className="spin" /> : s.linked ? '打开' : project ? '关联' : '选择'}
                  </button>
                ))}
              </div>
              {matches && !matches.length && <p role="status">{result?.items.length ? '没有匹配的会话。' :
                project ? '该目录下未找到可关联的 Claude 会话。' : '这台主机上未发现可关联的 Claude 会话。'}</p>}
              {result?.partial && <small>部分记录无法读取或超出扫描上限。最多显示 500 条。{!project && '也可单独扫描某个项目。'}</small>}
              {!choice && error && <p role="alert" className="warning">{error}</p>}
              <div className="scanActions">
                {back && <button type="button" className="inlineAdd" onClick={back}>返回主机列表</button>}
                <button type="button" className="inlineAdd" disabled={!!pending} onClick={scan}>
                  {pending === 'scan' ? <><LoaderCircle className="spin" />扫描中…</> : <><ScanSearch />重新扫描</>}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
