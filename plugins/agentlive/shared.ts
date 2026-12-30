export const MAX_FILES = 8
export const MAX_BYTES = 25 * 1024 ** 2
export const MAX_TEXT = 16000
export const CLAUDE_MODELS = ['opus', 'sonnet', 'haiku', 'fable'] as const
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
// Coding agents that can run on the remote computer. All but Claude Code speak the Agent Client Protocol.
export const AGENTS = ['claude', 'codex', 'gemini', 'copilot', 'opencode', 'qwen'] as const
export type AgentId = (typeof AGENTS)[number]
export const agents: Record<AgentId, { name: string; label: string; install: string; login: string }> = {
  claude: { name: 'Claude Code', label: 'Claude', install: 'curl -fsSL https://claude.ai/install.sh | bash', login: 'claude' },
  codex: { name: 'Codex', label: 'GPT（Codex）', install: 'npm install -g @openai/codex @agentclientprotocol/codex-acp', login: 'codex login' },
  gemini: { name: 'Gemini', label: 'Gemini', install: 'npm install -g @google/gemini-cli', login: 'agy（或 gemini）' },
  copilot: { name: 'GitHub Copilot', label: 'Copilot', install: 'npm install -g @github/copilot', login: 'copilot login' },
  opencode: { name: 'OpenCode', label: 'OpenCode', install: 'npm install -g opencode-ai', login: 'opencode auth login' },
  qwen: { name: 'Qwen Code', label: '通义千问', install: 'npm install -g @qwen-code/qwen-code', login: 'qwen' },
}
export type ClaudeOptions = {
  model?: (typeof CLAUDE_MODELS)[number]
  effort?: (typeof EFFORT_LEVELS)[number]
}
export const PERMISSION_MODES = ['auto', 'default', 'plan'] as const
export type PermissionMode = (typeof PERMISSION_MODES)[number]
export const DEFAULT_MODE: PermissionMode = 'default'
export const modeLabels = { auto: 'Auto', default: '手动', plan: '计划' }
// Also identifies connection notices already stored in conversation history.
export const sshNotices = {
  connection: 'SSH 连接失败，请检查 Tailscale 或 EasyTier、主机指纹和免交互登录。',
  timeout: '远端 SSH 操作超时。',
  dns: '无法解析远端主机名，请检查 Tailscale MagicDNS 或填写 IPv4 地址。',
}
export type Provider = { url: string; model: string; key: string }
// A computer runs Windows when its project directories look like C:\\work. `windows` is only needed before one is known.
export const isWindowsPath = (path: string) => /^[a-z]:[\\/]/i.test(path)
export const trimPath = (path: string) => path.trim().replace(isWindowsPath(path.trim()) ? /[\\/]+$/ : /\/+$/, '')
export const baseName = (path: string) => path.split(isWindowsPath(path) ? /[\\/]/ : '/').at(-1)!
export type SSHHost = { address: string; port: number; terminal?: boolean; windows?: boolean }
// Adds the public key on stdin for an SSH login on Windows. Administrators have one shared file with strict permissions.
// cmd.exe reads this line, so it contains no quotes, pipes or redirections.
export const windowsKeyCommand = 'powershell -NoProfile -Command $k=@($input); $a=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(544); if($a){$f=Join-Path $env:ProgramData ssh\\administrators_authorized_keys}else{$null=mkdir -Force $HOME\\.ssh; $f=Join-Path $HOME .ssh\\authorized_keys}; Add-Content $f $k; if($a){icacls $f /inheritance:r /grant *S-1-5-32-544:F /grant *S-1-5-18:F}'
export type HostConfig = Omit<SSHHost, 'windows'> & { name: string; projects: { path: string; name?: string }[] }
export type SetupConfig = { hosts: HostConfig[]; translator?: Omit<Provider, 'key'> }
export type SetupPreview = {
  config: SetupConfig
  etag: string
  changes: { kind: 'new' | 'update' | 'same'; verify: number }[]
}
export const MAX_SETUP_BYTES = 4 * 1024 * 1024
export type Remote = SSHHost & { project: string }
export type Scan<T> = { items: T[]; partial: boolean }
export type ClaudeProject = { path: string; updated: number }
export type ClaudeSession = { id: string; title: string; updated: number; linked?: string }
export type HostSession = ClaudeSession & { path: string }
export type LoginStatus = { loggedIn: boolean; userInstall: boolean }
export type UsageLogin = 'ssh' | 'saved'
export type ClaudePlanUsage = {
  plan?: string
  windows: { label: string; used: number | null; resetsAt: number | null; reportedAt?: number }[]
  unavailable?: 'environmentOAuth' | 'session' | 'noSavedLogin'
  conversation?: 'unreported' | 'expired'
}
export type Project = { id: string; name: string; path?: string; running: number; approvals: number }
export type Host = {
  id: string
  name: string
  address?: string
  port?: number
  terminal?: boolean
  etag?: string
  projects: Project[]
}
export type Info = {
  local: boolean
  platform: string
  hosts: Host[]
  translator?: Omit<Provider, 'key'>
  translatorIssue?: string
}
export type Attachment = { id: string; name: string; size: number; image: boolean }
export type TokenUsage = {
  reportedModel?: string
  reportedEffort?: ClaudeOptions['effort']
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  total?: number
}
export type ClaudeCall = {
  service: 'claude'
  agent?: AgentId
  completed?: true
  configuredModel?: ClaudeOptions['model']
  configuredEffort?: ClaudeOptions['effort']
  usage?: TokenUsage
  suggestion?: string
}
export type ModelCall =
  | ClaudeCall
  | { service: 'toEnglish' | 'toChinese'; configuredModel: string; usage?: TokenUsage }
export type ChatMessage = {
  id: string
  role: 'user' | 'assistant' | 'activity' | 'error'
  text: string
  mode?: PermissionMode
  translation?: string
  files?: Attachment[]
  calls?: ModelCall[]
}
export const approvalLabels = {
  Write: '写入文件',
  Edit: '编辑文件',
  Bash: '运行命令',
  WebSearch: '搜索网页',
  WebFetch: '读取网页',
  Other: '执行操作',
}
export type Approval = {
  id: string
  tool: keyof typeof approvalLabels
  path?: string
  detail: string
  autoUnchecked?: boolean
}
export type Summary = {
  id: string
  project: string
  title: string
  updated: number
  status: 'idle' | 'running' | 'translating' | 'approval' | 'stopping'
}
export type Session = Summary & { agent: AgentId; messages: ChatMessage[]; approvals: Approval[]; remoteOnly?: boolean }
export const formatSize = (size: number) =>
  size < 1024
    ? `${size} B`
    : size < 1024 ** 2
      ? `${Math.ceil(size / 1024)} KB`
      : `${(size / 1024 ** 2).toFixed(1)} MB`
