import { useRef, useState } from 'react'
import { Download, Eye, FileJson, FileUp, Languages, Server } from 'lucide-react'
import { MAX_SETUP_BYTES, type Info, type SetupConfig, type SetupPreview } from '../shared.js'
import { CopyText, Modal, post } from './ui.js'
import { formatConfig, previewExport, readConfig } from './configFile.js'

type Panel = { close: () => void; back: () => void }
export type Imported = { project?: string; saved: number; translator?: Info['translator'] }

function ConfigJSON({ config, text }: { config: SetupConfig; text: string }) {
  return (
    <div className="configJSON">
      <div>
        <span>
          {config.hosts.length > 0 && (
            <>{config.hosts.length} 台主机 · {config.hosts.reduce((n, h) => n + h.projects.length, 0)} 个项目</>
          )}
          {config.translator && (config.hosts.length ? <small>含翻译 URL 和模型</small> : '仅翻译 URL 和模型')}
        </span>
        <CopyText text={text} label="复制 JSON" />
      </div>
      <pre tabIndex={0} aria-label="配置 JSON" dir="ltr">{text}</pre>
    </div>
  )
}

export function ExportConfig({ info, current, viewAll, back, close }: Panel & {
  info: Info; current: string; viewAll: boolean
}) {
  const [selected, setSelected] = useState(() => new Set(current ? [current] : []))
  const [withTranslator, setWithTranslator] = useState(false)
  const [preview, setPreview] = useState(() => viewAll ? prepare(true) : undefined)
  const snapshot = preview?.snapshot
  const [error, setError] = useState('')
  const count = info.hosts.flatMap((h) => h.projects).filter((p) => selected.has(p.id)).length
  function prepare(all: boolean) {
    try {
      const ids = all ? new Set(info.hosts.flatMap((h) => h.projects.map((p) => p.id))) : selected
      return { all, snapshot: previewExport(info, ids, all || withTranslator) }
    } catch (e) {
      return { all, error: (e as Error).message }
    }
  }
  function select() {
    setError('')
    setPreview(undefined)
  }
  function toggle(ids: string[], checked: boolean) {
    const next = new Set(selected)
    for (const id of ids) checked ? next.add(id) : next.delete(id)
    setSelected(next)
  }
  function download() {
    if (!snapshot || preview?.all || snapshot.tooLarge) return
    try {
      const link = document.createElement('a')
      link.href = URL.createObjectURL(snapshot.file)
      link.download = 'agentlive.json'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  if (preview) return (
    <Modal title={preview.all ? '配置预览' : '导出预览'} icon={<FileJson />} close={close}>
      {snapshot && (
        <>
          <ConfigJSON config={snapshot.config} text={snapshot.text} />
          <small className="fieldHint">
            {preview.all ? '仅显示本机已保存的可分享配置。' : '以上是 agentlive.json 的完整内容。'}
            {snapshot.config.hosts.length > 0 && '包含 SSH 用户名、地址和目录。'}不含密钥、历史或附件。
          </small>
        </>
      )}
      {preview.all && info.translatorIssue && <p className="warning" role="alert">翻译配置读取失败，未包含在预览中。</p>}
      {snapshot?.tooLarge && <p className="warning" role="alert">配置过大，请分批导出。</p>}
      {(preview.error || error) && <p className="warning" role="alert">{preview.error || error}</p>}
      <div className="actions setupActions">
        {preview.all ? (
          <>
            <button onClick={back}>返回</button>
            <button className="primary" onClick={select}>选择导出范围</button>
          </>
        ) : (
          <>
            <button onClick={select}>调整范围</button>
            <button className="primary" onClick={download} disabled={!snapshot || snapshot.tooLarge}>
              <Download /> 导出 JSON
            </button>
          </>
        )}
      </div>
    </Modal>
  )
  return (
    <Modal title="导出配置" icon={<Download />} close={close}>
      <div className="notice">勾选要分享的内容，下一步预览 JSON。</div>
      <div className="setupList">
        {info.hosts.map((h) => (
          <section key={h.id}>
            <label>
              <input type="checkbox" checked={h.projects.every((p) => selected.has(p.id))}
                ref={(box) => {
                  if (box) box.indeterminate = !box.checked && h.projects.some((p) => selected.has(p.id))
                }}
                onChange={(e) => toggle(h.projects.map((p) => p.id), e.target.checked)} />
              <span><strong>{h.name}</strong><small>{h.address}:{h.port}{h.terminal && ' · 终端环境'}</small></span>
            </label>
            {h.projects.map((p) => (
              <label className="setupProject" key={p.id}>
                <input type="checkbox" checked={selected.has(p.id)}
                  onChange={(e) => toggle([p.id], e.target.checked)} />
                <span>{p.name}<small>{p.path}</small></span>
              </label>
            ))}
          </section>
        ))}
      </div>
      {info.translator && (
        <label className="terminalChoice">
          <input type="checkbox" checked={withTranslator} onChange={(e) => setWithTranslator(e.target.checked)} />
          <span>附带翻译 URL 和模型<small>{info.translator.url} · {info.translator.model}</small></span>
        </label>
      )}
      {count > 0 && <small className="fieldHint">已选 {count} 个项目。接收方仍需网络和 SSH 权限。</small>}
      <div className="actions setupActions">
        <button onClick={back}>返回</button>
        <button className="primary" onClick={() => setPreview(prepare(false))} disabled={!count && !(withTranslator && info.translator)}>
          <Eye /> 预览 JSON
        </button>
      </div>
    </Modal>
  )
}

const labels = { new: '新增', update: '更新', same: '不变' }
export function ImportConfig({ close, back, done }: Panel & { done: (result: Imported) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<SetupPreview>()
  const [json, setJSON] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const checks = preview?.changes.reduce((sum, c) => sum + c.verify, 0)
  const changes = preview?.changes.some((c) => c.kind !== 'same')
  const translator = preview?.config.translator
  async function load(file: File) {
    setBusy(true)
    setPreview(undefined)
    setJSON(false)
    setError('')
    try {
      if (!/\.json$/i.test(file.name) || file.size > MAX_SETUP_BYTES) throw new Error('请选择不超过 4 MB 的 JSON 文件。')
      setPreview(await post('setup/preview', readConfig(await file.text())))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function save() {
    if (!preview || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await post('setup/apply', preview.config, preview.etag)
      done({ ...result, translator })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={preview ? '导入预览' : '导入配置'} icon={<FileJson />} close={close} locked={busy}>
      <input type="file" hidden accept=".json,application/json" ref={input} aria-label="选择配置文件"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void load(file)
        }} />
      {!preview ? (
        <>
          <button className="setupFile" disabled={busy} onClick={() => input.current?.click()}>
            <FileUp /> {busy ? '检查中…' : '选择 JSON 文件'}
            <small>先预览，不连接 SSH</small>
          </button>
          <small className="fieldHint">
            可用记事本编辑。账号不同，请把 address 中 @ 前的用户名和项目路径改成自己的。不要写入 Key 或密码。
          </small>
          <a className="setupSample" href="/agentlive.example.json" download>下载示例配置</a>
        </>
      ) : (
        <>
          <div className="previewTabs" role="group" aria-label="导入预览方式">
            <button aria-pressed={!json} onClick={() => setJSON(false)}>变更明细</button>
            <button aria-pressed={json} onClick={() => setJSON(true)}>合并后 JSON</button>
          </div>
          {json ? (
            <ConfigJSON config={preview.config} text={formatConfig(preview.config)} />
          ) : (
            <div className="setupList">
              {preview.config.hosts.map((h, i) => (
                <section key={h.name}>
                  <strong><Server size={16} /> {h.name}<small>{labels[preview.changes[i].kind]}</small></strong>
                  <small>{h.address}:{h.port} · {h.terminal ? '终端环境' : '普通 SSH'}</small>
                  {h.projects.map((p) => <div key={p.path}>{p.name}<small>{p.path}</small></div>)}
                </section>
              ))}
              {translator && (
                <section>
                  <strong><Languages size={16} /> 翻译供应商<small>仅预填</small></strong>
                  <small>{translator.url} · {translator.model}</small>
                </section>
              )}
            </div>
          )}
          <div className="notice">
            {preview.config.hosts.length > 0 && (json
              ? '仅列出本次涉及的主机，含本机清单中保留的项目。请核对账号、目录和主机指纹。'
              : '按 SSH 地址和端口合并，不删除已有项目。请核对账号、目录和主机指纹。')}
            {preview.config.hosts.some((h) => h.terminal) && '终端环境会执行远端启动脚本。'}
            {translator && '翻译仅预填，下一步单独确认并输入 Key。'}
          </div>
          <small className="fieldHint">
            {checks ? '将通过 SSH 验证 ' + checks + ' 个新目录，全部通过后再保存。' :
              changes ? '不涉及新目录，仅更新本机清单。' : '无需更改主机清单。'}
          </small>
        </>
      )}
      {error && <p className="warning" role="alert">{error}</p>}
      <div className="actions setupActions">
        <button disabled={busy} onClick={back}>返回</button>
        {preview && <>
          <button disabled={busy} onClick={() => input.current?.click()}>换文件</button>
          <button disabled={busy} className="primary" onClick={() => void save()}>
            {busy ? '处理中…' : checks ? '验证并保存' : changes ? '保存清单' : translator ? '下一步' : '完成'}
          </button>
        </>}
      </div>
    </Modal>
  )
}
