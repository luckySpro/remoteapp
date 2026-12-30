RemoteApp 的“开发”插件：在主控电脑上，给其他电脑里的编程助手派任务、审批操作、收发文件。

## 这一版的改动

- **可以控制 Windows 电脑：** 那台电脑需要装好 Git for Windows，并打开 SSH。步骤和命令在插件的“使用说明”里。
- **Linux 安装包：** 主控电脑可以是 Linux，支持 x64 和 ARM64。
- **在 RemoteApp 里管理：** 下载、启动、停止、更新和卸载都在“设置 → 插件管理”里，需要 RemoteApp 0.3.10 或以上。

## 安装

在 RemoteApp 的“设置 → 插件管理”里点“下载并安装”。如果正在使用 0.1.0，先退出它。项目和会话记录会保留。

[完整使用说明](https://github.com/luckySpro/remoteapp/blob/HEAD/plugins/agentlive/README.md)

## 注意

- 命令以你填写的 SSH 账号运行，拥有该账号的全部权限。默认每次先问你。
- 除 Claude Code 外，是否需要确认由助手自己判断，它认为只读的操作不会问。
- Gemini 的 `agy` 命令按官方文档接入，还没有实测。

安装包里的 Claude Agent SDK 归 Anthropic 所有，适用 [Anthropic 商业条款](https://www.anthropic.com/legal/commercial-terms)，不属于 AGPL-3.0。
