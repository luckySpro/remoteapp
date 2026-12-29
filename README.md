<div align="center">

<img src="docs/assets/logo.png" width="112" alt="RemoteApp 图标" />

# RemoteApp

**只远程一个软件，不必打开整个桌面。**

被控端支持 Windows、macOS 和 Linux；在任何地方用浏览器就能打开和操作，不用装客户端。

</div>

<img src="docs/screenshots/home-light.png" alt="应用列表：正在运行的窗口和整个桌面" />

RemoteApp 基于 [TailRemote](https://github.com/LewisOrton/tailremote)（作者 LewisOrton，AGPL-3.0）改造。连接、编码、远程桌面、文件传输等能力来自上游；本项目加上了**单窗口远程、应用列表、预热连接和新界面**。

## 怎么用

1. 在要控制的电脑上安装并启动，记下它显示的网址和 6 位安全码。
2. 在另一台电脑或手机的浏览器里打开网址。通过 Tailscale 打开时不用输入安全码；其他网络输入一次，之后这个浏览器不再询问。
3. 双击一个窗口打开它，手机上点一下。“全部应用”里可以启动还没运行的软件，“整个桌面”就是普通的远程桌面。

打开过的窗口留在顶部的标签页里，切换时不重新连接。

| 单个窗口 | 深色 |
| --- | --- |
| ![在浏览器中操作表格窗口](docs/screenshots/window-light.png) | ![深色的应用列表](docs/screenshots/home-dark.png) |
| **安全码** | **设置** |
| ![输入安全码](docs/screenshots/pair-light.png) | ![流量、外观和颜色设置](docs/screenshots/settings-light.png) |

| 手机上的列表 | 手机上的窗口 | Windows 被控端 | macOS 被控端 |
| --- | --- | --- | --- |
| <img src="docs/screenshots/home-phone.png" width="240" alt="手机上的应用列表" /> | <img src="docs/screenshots/window-phone.png" width="240" alt="手机上操作一个窗口" /> | <img src="docs/screenshots/windows-window.jpg" width="480" alt="在浏览器中操作 Windows 的记事本" /> | <img src="docs/screenshots/macos-window.jpg" width="480" alt="在浏览器中操作 Mac 的文本编辑" /> |

每台电脑有自己的颜色和形状，打开它的窗口时整个界面跟着变色，同时管理几台电脑时不容易操作错。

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
| Linux：GNOME、KDE | 不支持 | 支持 | 这两个桌面的 Wayland 会话不向程序提供窗口列表。 |

已知限制：

- 被控端一次只接受一个浏览器，新打开的会接管画面。
- 电脑一次只显示一个窗口给你，这个窗口会被带到最前面，坐在电脑前的人也会看到你的操作。
- Windows 以系统服务方式运行时，启动软件的功能没有实测。
- 端口、网络方式等被控端设置仍在那台电脑的程序里修改，网页上只有流量和外观设置。

## 安装

从[发布页](https://github.com/luckySpro/remoteapp/releases)下载，里面有各系统的安装步骤。目前是测试版，安装包没有签名，Windows 和 macOS 第一次打开时会拦一下。

也可以自己编译：

```sh
# macOS（Swift 5.10 以上，或 Xcode 命令行工具）
./macos/install.sh

# Windows（CMake 3.24 以上，Visual Studio 2022 生成工具）
.\windows\build.ps1 -Architecture x64

# Linux（CMake、Ninja、Wayland、PipeWire、OpenSSL）
cmake -S linux -B linux/build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build linux/build
```

命令行程序叫 `remoteapp`，例如 `remoteapp status` 会显示网址和安全码。它和原版 TailRemote 可以同时安装，数据和端口互不影响：Tailscale 用 7543，直连默认用 7544。依赖和各发行版的说明见 [Linux](linux/README.md)、[Windows](windows/README.md) 与 [开发文档](docs/DEVELOPMENT.md)。

## 安全

- 画面直接从被控电脑传到浏览器，全程加密，不经过本项目的服务器。
- Tailscale 模式下，同一个 Tailscale 网络里的设备都能打开它。只想让部分设备访问，请在 Tailscale 里设置访问规则。
- 其他网络用 6 位安全码。不要把端口直接开放到公网。

## 许可证

[AGPL-3.0](LICENSE)，与上游一致：分发程序，或让别人通过网络使用改过的版本时，要提供对应源码。第三方组件见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)。

要合并上游的新版本，先对上游代码运行 `scripts/rename-from-upstream.py`，再比较差异。

上游作者：[LewisOrton / TailRemote](https://github.com/LewisOrton/tailremote)。本项目的改动：M&J Group，473276@qq.com。
