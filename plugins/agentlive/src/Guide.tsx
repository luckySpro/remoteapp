import { BookOpen } from 'lucide-react'
import { windowsKeyCommand } from '../shared.js'
import { CopyText, Modal } from './ui.js'

export function Command({ text }: { text: string }) {
  return (
    <div className="guideCommand">
      <code dir="ltr">{text}</code>
      <CopyText text={text} label="复制" />
    </div>
  )
}

// `login` is what the person typed so far in the form, such as "@10.144.144.2" or "dev@mini.example.ts.net".
export function PrepareSteps({ login = '', port = 22, windows }: { login?: string; port?: number; windows?: boolean }) {
  const [user, host] = login.trim().split('@')
  const target = (user || '用户名') + '@' + (host || '电脑地址')
  const on = port === 22 ? '' : `-p ${port} `
  // Windows has no ssh-copy-id.
  const copyKey = navigator.platform.startsWith('Win')
    ? `Get-Content "$HOME\\.ssh\\id_*.pub" | ssh ${on}${target} "umask 077; mkdir -p .ssh; tr -d '\\r' >> .ssh/authorized_keys"`
    : `ssh-copy-id ${on}${target}`
  if (windows) return <WindowsSteps ssh={`ssh ${on}${target}`} />
  return (
    <ol className="guideSteps">
      <li>
        <strong>在被控电脑上打开 SSH</strong>
        Mac：系统设置 → 通用 → 共享 → 打开「远程登录」。Linux：安装并启动 openssh-server。
      </li>
      <li>
        <strong>在被控电脑上装好 Claude Code</strong>
        打开终端运行 <code>claude</code>，确认已登录、能正常对话。
      </li>
      <li>
        <strong>在这台电脑上配置免密登录</strong>
        {navigator.platform.startsWith('Win') && '在 PowerShell 里运行。'}
        还没有 SSH 密钥时先运行第一行，一路回车。第二行会让你核对指纹，并输入一次那台电脑的登录密码。
        <Command text="ssh-keygen -t ed25519" />
        <Command text={copyKey} />
      </li>
      <li>
        <strong>试一下</strong>
        不用输密码就显示版本号，说明已经准备好。
        <Command text={`ssh -F none ${on}${target} 'PATH="$PATH:$HOME/.local/bin" claude --version'`} />
      </li>
    </ol>
  )
}

function WindowsSteps({ ssh }: { ssh: string }) {
  const key = navigator.platform.startsWith('Win') ? 'Get-Content "$HOME\\.ssh\\id_ed25519.pub"' : 'cat ~/.ssh/id_ed25519.pub'
  return (
    <ol className="guideSteps">
      <li>
        <strong>在那台 Windows 电脑上打开 SSH</strong>
        右键开始菜单，打开「终端（管理员）」，运行：
        <Command text="Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0; Set-Service sshd -StartupType Automatic; Start-Service sshd" />
      </li>
      <li>
        <strong>在那台电脑上装 Git 和编程助手</strong>
        需要用到 Git 自带的 Bash。装完后<b>重启那台电脑</b>，再运行一次 <code>claude</code> 完成登录。
        <Command text="winget install --id Git.Git -e" />
        <Command text="irm https://claude.ai/install.ps1 | iex" />
      </li>
      <li>
        <strong>在这台电脑上配置免密登录</strong>
        {navigator.platform.startsWith('Win') && '在 PowerShell 里运行。'}
        还没有 SSH 密钥时先运行第一行，一路回车。第二行把这台电脑的公钥加到那台电脑，会让你核对指纹，并输入一次 Windows 密码（不是 PIN）。
        <Command text="ssh-keygen -t ed25519" />
        <Command text={`${key} | ${ssh} '${windowsKeyCommand}'`} />
      </li>
      <li>
        <strong>试一下</strong>
        不用输密码就显示版本号，说明已经准备好。
        <Command text={`${ssh.replace('ssh ', 'ssh -F none ')} "claude --version"`} />
      </li>
    </ol>
  )
}

export function Guide({ close }: { close: () => void }) {
  return (
    <Modal title="使用说明" icon={<BookOpen />} close={close} wide>
      <div className="guide">
        <p>在这台电脑上给另一台电脑里的 Claude Code、GPT（Codex）、Gemini 等编程助手派任务。只传文字和文件，延时高也能用；需要看画面时，再用 RemoteApp 打开那台电脑的窗口。</p>
        <h3>第一次使用：每台被控电脑准备一次</h3>
        <PrepareSteps />
        <details className="prepare">
          <summary>被控电脑是 Windows</summary>
          <PrepareSteps windows />
        </details>
        <h3>使用 GPT、Gemini 等其他助手</h3>
        <ul className="guideSteps">
          <li>点输入框左下角的助手名称，可选 Claude、GPT（Codex）、Gemini、Copilot、OpenCode、通义千问。选中后会显示要在那台电脑上运行的安装和登录命令。</li>
          <li>用的是那台电脑上已登录的账号，费用按各家的规则算。会话开始后不能换助手，要换就新建会话。</li>
          <li>除 Claude 外只有「手动」和「计划」。是否需要确认由助手自己判断，它认为只读的操作不会问你，也可能读取项目以外的文件。</li>
        </ul>
        <h3>添加电脑和项目</h3>
        <ol className="guideSteps">
          <li>在 RemoteApp 的「我控制的电脑」里点「开发」，名称和地址会自动填好。</li>
          <li>在 @ 前面填那台电脑的登录用户名，点「扫描 Claude 项目」选目录，或手动填写完整路径。</li>
          <li>点「验证并保存」。以后再点「开发」会直接进入项目。</li>
        </ol>
        <h3>发任务</h3>
        <ul className="guideSteps">
          <li><strong>手动（默认）</strong>运行命令、改文件、上网前都先问你，点「允许一次」才执行。5 分钟不处理会自动拒绝。</li>
          <li><strong>Auto</strong>由 Claude Code 自行判断，很多操作不再询问。只用于你信任的项目。</li>
          <li><strong>计划</strong>只读文件并给出方案，不做任何修改。</li>
          <li>回形针可以发送图片和文件。让 Claude 把结果写成文件，就能在「会话文件」里下载，其他助手暂不支持下载。</li>
        </ul>
        <h3>连不上时</h3>
        <ul className="guideSteps">
          <li><strong>SSH 连接失败</strong>重新运行上面「试一下」的命令，按它的提示处理。</li>
          <li><strong>找不到 claude</strong>在被控电脑上重新安装 Claude Code，再试一次。</li>
          <li><strong>提示认证失败</strong>打开「主机与项目 → 连接检查」，点「检查 Claude 登录」，再试「用终端环境检查」。</li>
          <li><strong>Windows 被控电脑</strong>提示操作没有完成时，先确认装了 Git for Windows，并在安装后重启过那台电脑。项目目录写成 <code>C:\Users\名字\项目</code> 的形式。</li>
        </ul>
        <div className="notice">命令以你填写的 SSH 账号运行，拥有该账号的全部权限，那台电脑锁屏时也能执行。翻译供应商是可选的，不配置时消息原样发给编程助手。</div>
      </div>
    </Modal>
  )
}
