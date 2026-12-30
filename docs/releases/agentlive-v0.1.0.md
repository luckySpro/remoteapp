RemoteApp 的“开发”插件：在主控电脑上，给其他电脑里的编程助手派任务、审批操作、收发文件。只传文字和文件，延时高也能用。

装在主控电脑上，被控电脑不用装。需要 RemoteApp 0.3.9 或以上才会出现“开发”按钮。

## 安装

- **Mac，Apple 芯片：** 下载 `AgentLive-macOS-arm64.zip`，解压后把 AgentLive 拖到“应用程序”并打开。程序没有经过苹果公证，第一次打开会被拦住，到“系统设置”的“隐私与安全性”里点“仍要打开”。
- **Windows 11，64 位：** 下载 `AgentLive-Win11-x64.zip`，完整解压后运行 `AgentLive.cmd`。

## 使用

1. 在被控电脑上打开 SSH，装好并登录要用的编程助手。
2. 在主控电脑上配置免密登录，命令见插件左下角的“使用说明”。
3. 保持插件运行，在 RemoteApp 的“我控制的电脑”里点“开发”，填用户名和项目目录。

[完整使用说明](https://github.com/luckySpro/remoteapp/blob/HEAD/plugins/agentlive/README.md)

## 支持的编程助手

Claude Code、GPT（Codex）、Gemini、GitHub Copilot、OpenCode、通义千问。点输入框左下角的名称切换，会显示安装和登录命令。

## 注意

- 命令以你填写的 SSH 账号运行，拥有该账号的全部权限。默认每次先问你。
- 除 Claude Code 外，是否需要确认由助手自己判断，它认为只读的操作不会问。
- 被控电脑暂不支持原生 Windows，可以使用其中的 WSL。
- Gemini 的 `agy` 命令按官方文档接入，还没有实测。

安装包里的 Claude Agent SDK 归 Anthropic 所有，适用 [Anthropic 商业条款](https://www.anthropic.com/legal/commercial-terms)，不属于 AGPL-3.0。
