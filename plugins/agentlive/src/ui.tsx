import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUpLeft,
  Check,
  ChevronRight,
  Copy,
  Download,
  FileText,
  Languages,
  Link2,
  Lightbulb,
  X,
  Files,
} from 'lucide-react'
import Markdown from 'react-markdown'
import type { Root } from 'mdast'
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import remarkGfm from 'remark-gfm'
import type { Plugin } from 'unified'
import { visit } from 'unist-util-visit'
import { agents, formatSize, type AgentId, type Attachment, type ChatMessage, type ClaudeCall } from '../shared.js'
import { count, effortInfo, usageDetail } from './usage.js'
import { targetHash } from './routes.js'

export async function post(path: string, body: unknown, etag?: string, signal?: AbortSignal) {
  const response = await fetch('/api/' + path, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', ...(etag && { 'If-Match': etag }) },
    body: JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || `请求失败：${response.status}`)
  return data
}

export function CopyText({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState<'copied' | 'failed'>()
  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(undefined), 2500)
    return () => clearTimeout(timer)
  }, [status])
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setStatus('copied')
    } catch {
      setStatus('failed')
    }
  }
  return (
    <button type="button" className="inlineAdd" onClick={() => void copy()} aria-live="polite">
      {status === 'copied' ? <><Check size={15} /> 已复制</> :
        <><Copy size={15} /> {status === 'failed' ? '请手动复制' : label}</>}
    </button>
  )
}

export function CopyLink({ project, id }: { project: string; id?: string }) {
  const [status, setStatus] = useState('')
  const title = '复制' + (id ? '会话' : '项目') + '链接'
  useEffect(() => {
    if (!status) return
    const timer = setTimeout(() => setStatus(''), 2200)
    return () => clearTimeout(timer)
  }, [status])
  return (
    <a
      className="icon copyLink"
      aria-label={title}
      title={title}
      href={'/' + targetHash(project, id)}
      onClick={async (e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        try {
          await navigator.clipboard.writeText(e.currentTarget.href)
          setStatus('已复制')
        } catch {
          setStatus('请长按或右键复制链接')
        }
      }}
    >
      <Link2 />
      {status && <small role="status">{status}</small>}
    </a>
  )
}

export function Modal({
  title,
  close,
  children,
  icon,
  wide,
  locked = false,
}: {
  title: string
  close: () => void
  children: ReactNode
  icon?: ReactNode
  wide?: boolean
  locked?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    if (!dialog.open) dialog.showModal()
    // Announce the new panel without putting the default focus ring on its close button.
    if (!dialog.querySelector('input:focus, textarea:focus')) {
      dialog.querySelector<HTMLElement>('.modalHeader strong')?.focus()
    }
  }, [title])
  return (
    <dialog
      ref={ref}
      className={wide ? 'wide' : ''}
      onCancel={(e) => {
        e.preventDefault()
        if (!locked) close()
      }}
      aria-label={title}
      onClick={(e) => {
        if (!locked && e.target === ref.current) close()
      }}
    >
      <div className="modalBody">
        <div className="modalHeader">
          {icon}
          <strong tabIndex={-1}>{title}</strong>
          <button className="icon push" aria-label="关闭" disabled={locked} onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}

export function Preview({ src, title, close }: { src: string; title: string; close: () => void }) {
  return (
    <Modal title={title} close={close} wide>
      <img className="preview" src={src} alt={title} />
    </Modal>
  )
}

export function FileList({ files, sid }: { files: Attachment[]; sid: string }) {
  const [preview, setPreview] = useState<Attachment>()
  const src = (file: Attachment) => `/api/sessions/${sid}/files/${file.id}`
  return (
    <div className="fileList">
      {files.map((file) => (
        <div className="fileCard" key={file.id}>
          {file.image ? (
            <button className="fileImage" onClick={() => setPreview(file)}>
              <img src={src(file) + '?preview=1'} alt={file.name} />
            </button>
          ) : (
            <FileText />
          )}
          <span>
            {file.name}
            <small>{formatSize(file.size)}</small>
          </span>
          <a className="icon push" aria-label={`下载 ${file.name}`} href={src(file)} download={file.name}>
            <Download />
          </a>
        </div>
      ))}
      {preview && (
        <Preview title={preview.name} src={src(preview) + '?preview=1'} close={() => setPreview(undefined)} />
      )}
    </div>
  )
}

export function FileDrawer({
  messages,
  sid,
  close,
}: {
  messages: ChatMessage[]
  sid: string
  close: () => void
}) {
  const uploads = messages.filter((m) => m.role === 'user').flatMap((m) => m.files ?? [])
  const generated = messages.filter((m) => m.role !== 'user').flatMap((m) => m.files ?? [])
  return (
    <Modal title="会话文件" icon={<Files />} close={close}>
      {generated.length > 0 && (
        <>
          <h4>Claude 生成</h4>
          <FileList files={generated} sid={sid} />
        </>
      )}
      {uploads.length > 0 && (
        <>
          <h4>已上传</h4>
          <FileList files={uploads} sid={sid} />
        </>
      )}
      {!uploads.length && !generated.length && (
        <div className="emptyList">
          <Files size={32} />
          暂无文件<small>此会话中上传和生成的文件会显示在这里。</small>
        </div>
      )}
    </Modal>
  )
}

// A translated “**问题？ **正文” can even pair the wrong markers in adjacent
// sentences. The gap must occur in a Markdown text node, never in code or HTML.
const translatedBold: Plugin<[], Root> = function () {
  return (tree, file) => {
    const source = file.toString()
    if (!/[\p{Zs}\t]\*\*/u.test(source)) return
    const gaps = new Map<number, string>()
    visit(tree, 'text', ({ position }) => {
      const start = position?.start.offset, end = position?.end.offset
      if (start === undefined || end === undefined) return
      // The Markdown parser can have put the two stars just outside this text node.
      for (const match of source.slice(start, end + 2).matchAll(/[。！？，：；”」）]([\p{Zs}\t]+)\*\*/gu))
        gaps.set(start + match.index + 1 + match[1].length, match[1])
    })
    if (!gaps.size) return
    // Consume valid pairs too: their closing stars must not open another label.
    const fixed = source.replace(/(?<![\\*])\*\*([^\s*][^*\r\n]*)\*\*(?!\*)/gu, (pair, label, index) => {
      const gap = gaps.get(index + pair.length - 2)
      if (!gap || /[\\`]/.test(label)) return pair
      return '**' + label.slice(0, -gap.length) + '**' + gap
    })
    if (fixed !== source) return this.parse(fixed) as Root
  }
}

const Reply = memo(function Reply({ text }: { text: string }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm, remarkCjkFriendly, translatedBold]}
      components={{
        img: ({ alt }) => <span>{alt}</span>,
        a: ({ children }) => <span>{children}</span>,
        table: ({ children }) => (
          <div className="replyTable" role="region" aria-label="回复表格" tabIndex={0}>
            <table>{children}</table>
          </div>
        ),
      }}
    >
      {text}
    </Markdown>
  )
})

export function Message({
  msg,
  agent,
  claude,
  sid,
  idle,
  translate,
  insertPrompt,
}: {
  msg: ChatMessage
  agent: AgentId
  claude?: ClaudeCall
  sid: string
  idle: boolean
  translate?: () => void
  insertPrompt: (text: string) => void
}) {
  const [alternate, setAlternate] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState(false)
  const text = alternate && msg.translation ? msg.translation : msg.text
  const user = msg.role === 'user'
  const usage = claude?.usage
  const effort = claude && effortInfo(claude)
  const suggestion = claude?.suggestion
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      setCopyError(true)
    }
  }
  if (msg.role === 'error') return <p className="error">{msg.text}</p>
  if (msg.role === 'activity')
    return (
      <div className="activity">
        <div>
          <ChevronRight size={15} />
          {text}
        </div>
        {msg.files && <FileList files={msg.files} sid={sid} />}
      </div>
    )
  return (
    <div className={`message ${msg.role}`}>
      {!user && (
        <div className="speaker">
          <img src="/agent.svg" alt="" /> {agents[claude?.agent ?? agent].name}
        </div>
      )}
      {!!msg.files?.length && <FileList files={msg.files} sid={sid} />}
      {text && <div className="prose">{user ? text : <Reply text={text} />}</div>}
      <div className="msgActions">
        {(msg.translation || (!user && idle && translate)) && (
          <button
            onClick={() => {
              if (!msg.translation) translate?.()
              setAlternate(!msg.translation || !alternate)
            }}
          >
            <Languages />
            {alternate && msg.translation ? '查看原文' : user ? '查看英文' : '翻译成中文'}
          </button>
        )}
        {text && (
          <button aria-label="复制文字" onClick={() => void copy()}>
            {copied ? <Check /> : <Copy />}
            {copyError && '请手动复制'}
          </button>
        )}
        {effort && (usage || idle) && (
          <div className="replyUsage" title={usage && usageDetail(usage)}>
            {(claude.agent ?? 'claude') === 'claude' && <>
              <span>{usage?.reportedModel || '模型未报告'}</span>
              <span title={effort.detail}>
                {effort.label} {effort.level ? <strong>{effort.level}</strong> : '跟随远端'}
              </span>
            </>}
            <span>{usage?.total === undefined ? 'Token 未报告' : `本轮 ${count(usage.total)} Tokens`}</span>
          </div>
        )}
      </div>
      {suggestion && (
        <button
          className="nextPrompt"
          title="填入输入框，不会自动发送"
          disabled={!idle}
          onClick={() => insertPrompt(suggestion)}
        >
          <Lightbulb />
          <strong>Claude 建议</strong>
          <span>{suggestion}</span>
          <ArrowUpLeft />
        </button>
      )}
    </div>
  )
}
