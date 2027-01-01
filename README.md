<div align="center">

<img src="docs/assets/logo.png" width="112" alt="RemoteApp 图标" />

# RemoteApp

**只远程一个软件，不必打开整个桌面。**

被控端支持 Windows、macOS 和 Linux；在任何地方用浏览器就能打开和操作，不用装客户端。安卓手机也可以装应用。

**简体中文** · [English](README.en.md)

</div>

<img src="docs/screenshots/home-light.png" alt="应用列表：正在运行的窗口和整个桌面" />

RemoteApp 基于 [TailRemote](https://github.com/LewisOrton/tailremote)（作者 LewisOrton，AGPL-3.0）改造。连接、编码、远程桌面、文件传输等能力来自上游；本项目加上了**单窗口远程、应用列表、预热连接和新界面**。

## 怎么用

1. 在要控制的电脑上安装并启动，选择连接方式：
   - **设置密码：** Tailscale、局域网和 VPN 都能连接，每台设备输入一次密码。
   - **无密码直连：** 只有你自己 Tailscale 里的设备能连接，打开即用。
2. 在另一台电脑或手机上扫描窗口里的二维码，或者打开复制的链接。
3. 双击一个窗口打开它，手机上点一下。没有运行的软件收在“未运行”里，展开后双击就会启动。“整个桌面”就是普通的远程桌面。

打开过的窗口留在顶部的标签页里，切换时不重新连接。

安卓 11 以上可以安装[安卓应用](android/README.md)：保存多台电脑，扫码添加，全屏时自动横屏。iPhone 和 iPad 应用的源代码在 [`ios/`](ios/README.md)，还没有提供下载。

| 首次使用 | 主窗口 | 设置 |
| --- | --- | --- |
| ![首次使用时选择设置密码或无密码直连](docs/screenshots/host-first.png) | ![主窗口：二维码和我的设备](docs/screenshots/host-main.png) | ![设置：连接、皮肤和通用选项](docs/screenshots/host-settings.png) |

| 输入密码 | 网页端设置 | 手机 |
| --- | --- | --- |
| ![在浏览器里输入密码](docs/screenshots/pair-light.png) | ![网页端的流量和外观设置](docs/screenshots/settings-light.png) | <img src="docs/screenshots/home-phone.png" width="240" alt="手机上的应用列表" /> |

| Windows 被控端 | macOS 被控端 |
| --- | --- |
| <img src="docs/screenshots/windows-window.jpg" width="480" alt="在浏览器中操作 Windows 的记事本" /> | <img src="docs/screenshots/macos-window.jpg" width="480" alt="在浏览器中操作 Mac 的文本编辑" /> |

## 五套皮肤

液态玻璃（默认）、暗夜微光、瑞士极简、柔和便当盒、极客面板。电脑端和网页端都能换，还可以选择系统变深色时换成哪一套。

![暗夜微光](docs/screenshots/home-dark.png)

![瑞士极简、柔和便当盒和极客面板](docs/screenshots/skins.png)

## 插件

插件是单独下载的程序，不影响 RemoteApp 的大小。在“设置 → 插件管理”里下载、启动、停止、更新和卸载，每个插件都有使用说明。插件运行时，“我控制的电脑”里会多出对应的按钮。

- **[开发](plugins/agentlive/README.md)：** 给其他电脑上的 Claude Code、GPT（Codex）、Gemini 等编程助手派任务、审批操作、收发文件。通过 SSH 连接，只传文字和文件，延时高也能用。
- **[挂载文件夹](plugins/mount/README.md)：** 把其他电脑上的文件夹当作这台电脑上的磁盘，用平常的软件打开和修改。

想自己写插件，看[插件规范](docs/PLUGINS.md)和[示例插件](plugins/example/README.md)。

## 速度和流量

在 Linux 被控端上，用 300 毫秒往返延时的模拟网络测得：

| 操作 | 结果 |
| --- | --- |
| 双击到看见窗口画面 | 358 毫秒 |
| 切换标签页 | 377 毫秒 |
| 第一次建立连接 | 3.4 秒 |
| 停在应用列表时 | 0.12 KB/s |

快的原因是打开应用列表时就在后台连好，双击时只多一次往返。停在列表时不传画面。这是单台机器上的模拟结果，真实网络会有出入。

## 各系统的支持情况

| 被控端 | 单个软件 | 整个桌面 | 说明 |
| --- | --- | --- | --- |
| Windows 10 / 11 | 支持 | 支持 | 在 GitHub 的 Windows 机器上实测过启动记事本、打开窗口和打字。 |
| macOS 14 以上 | 支持 | 支持 | 在 GitHub 的 Mac 上实测过启动文本编辑、打开窗口和打字。窗口画面不含屏幕顶部的菜单栏。 |
| Linux：Sway、Hyprland | 支持 | 支持 | 在 Sway 上实测过；Hyprland 没有实测。 |
| Linux：X11 桌面 | 支持 | 支持 | 在 Openbox 的虚拟桌面上测过，没有用真实的 X11 电脑测过。 |
| Linux：GNOME、KDE（Wayland） | 不支持 | 支持 | 这两个桌面的 Wayland 会话不向程序提供窗口列表。 |

已知限制：

- 被控端一次只接受一个浏览器，新打开的会接管画面。
- 电脑一次只显示一个窗口给你，这个窗口会被带到最前面，坐在电脑前的人也会看到你的操作。
- Windows 以系统服务方式运行时，启动软件的功能没有实测。
- 密码、端口等被控端设置只能在那台电脑的程序里修改，网页上只有流量和外观设置。
- 电脑端窗口是一张本机网页：macOS 和 Windows 用系统自带的网页组件显示，Linux 用浏览器的独立窗口显示。

## 安装

从[发布页](https://github.com/luckySpro/remoteapp/releases)下载，里面有各系统的安装步骤。目前是测试版，安装包没有经过苹果和微软认证，第一次打开时会拦一下。

也可以自己编译：

```sh
# macOS（Swift 5.10 以上，或 Xcode 命令行工具）
./macos/install.sh

# Windows（CMake 3.24 以上，Visual Studio 2022 生成工具）
.\windows\build.ps1 -Architecture x64

# Linux（CMake、Ninja、Wayland、X11、PipeWire、OpenSSL）
cmake -S linux -B linux/build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build linux/build
```

命令行程序叫 `remoteapp`，例如 `remoteapp status` 会显示网址，`remoteapp direct password` 设置连接密码。它和原版 TailRemote 可以同时安装，数据和端口互不影响：Tailscale 用 7543，直连默认用 7544。依赖和各发行版的说明见 [Linux](linux/README.md)、[Windows](windows/README.md) 与 [开发文档](docs/DEVELOPMENT.md)。

## 安全

- 画面直接从被控电脑传到浏览器，全程加密，不经过本项目的服务器。
- 选择“无密码直连”后，同一个 Tailscale 网络里的设备都能打开它。只想让部分设备访问，请设置密码，或在 Tailscale 里设置访问规则。
- 局域网和 VPN 必须有密码。局域网网址是 `http`，登录信息没有加密，只在你信任的网络里使用。不要把端口直接开放到公网。
- 二维码里带有登录信息，扫码的设备不用再输入密码，所以不要把它发给别人。复制的链接不带登录信息。
- 更新包有签名，签名不对就不会安装。三个系统大约每小时检查一次新版本。Windows 和 macOS 默认自动更新，可以在设置里关闭：没有人连接时安装；RemoteApp 的窗口开着时，还要等电脑 5 分钟没人操作、窗口里没有没保存的内容，装好后窗口会重新打开。Windows 没有打开远程解锁时，安装前系统会请你确认，所以窗口开着时不会自动安装。Linux 需要在终端里输入密码完成更新。

## 许可证

[AGPL-3.0](LICENSE)，与上游一致：分发程序，或让别人通过网络使用改过的版本时，要提供对应源码。第三方组件见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)。

仓库里接有上游的完整提交历史。`scripts/sync-upstream.sh --check` 列出上游的新提交，`scripts/sync-upstream.sh` 把它们合并进来，名称和端口会自动换成本项目的。合并这类 PR 时要选 “Create a merge commit”，用 squash 或 rebase 会断开和上游的关系。

上游作者：[LewisOrton / TailRemote](https://github.com/LewisOrton/tailremote)。本项目的改动：M&J Group，473276@qq.com。
