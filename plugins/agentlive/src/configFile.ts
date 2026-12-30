import { MAX_SETUP_BYTES, type Info, type SetupConfig } from '../shared.js'

// Include only portable fields, never local ids, task status or version tags.
export function exportConfig(info: Info, selected: Set<string>, withTranslator: boolean): SetupConfig {
  if (!info.local) throw new Error('只能在控制端本机导出配置。')
  const config: SetupConfig = { hosts: [] }
  for (const host of info.hosts) {
    const projects = host.projects.filter((p) => selected.has(p.id)).map(({ name, path }) => {
      if (!path) throw new Error('缺少项目路径，请刷新页面。')
      return { name, path }
    })
    if (!projects.length) continue
    if (!host.address || !host.port) throw new Error('缺少主机地址，请刷新页面。')
    config.hosts.push({
      name: host.name, address: host.address, port: host.port, terminal: !!host.terminal, projects,
    })
  }
  if (withTranslator && info.translator) {
    const { url, model } = info.translator
    config.translator = { url, model }
  }
  return config
}

export function formatConfig(config: SetupConfig) {
  return JSON.stringify(config, null, 2) + '\n'
}

// Freeze the exact portable data the user reviewed, even if the live inventory changes.
export function previewExport(info: Info, selected: Set<string>, withTranslator: boolean) {
  const config = exportConfig(info, selected, withTranslator)
  if (!config.hosts.length && !config.translator) throw new Error('没有可预览的配置，请重新选择。')
  const text = formatConfig(config)
  const file = new Blob([text], { type: 'application/json' })
  const tooLarge = file.size > MAX_SETUP_BYTES || config.hosts.length > 32
  return { config, text, file, tooLarge }
}

const fields = new Set(['hosts', 'name', 'address', 'port', 'terminal', 'projects', 'path', 'translator', 'url', 'model'])

// Refuse unknown fields before sending the file to the local validation endpoint.
export function readConfig(text: string): unknown {
  try {
    return JSON.parse(text, function (name, value) {
      if (name && !Array.isArray(this) && !fields.has(name))
        throw new Error('文件中有不支持的字段。不要在配置中填写 Key、密码或私钥。')
      return value
    })
  } catch (e) {
    if (e instanceof SyntaxError) throw new Error('JSON 格式错误。请检查引号、逗号和括号，并以 UTF-8 保存。')
    throw e
  }
}
