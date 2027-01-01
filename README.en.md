<div align="center">

<img src="docs/assets/logo.png" width="112" alt="RemoteApp icon" />

# RemoteApp

**Remote into a single app, without opening the whole desktop.**

Hosts run on Windows, macOS and Linux. Open and control them from a browser anywhere, with no client to install. There is also an app for Android phones.

[简体中文](README.md) · **English**

</div>

<img src="docs/screenshots/home-light.png" alt="App list: running windows and the entire desktop" />

RemoteApp is based on [TailRemote](https://github.com/LewisOrton/tailremote) (by LewisOrton, AGPL-3.0). Connections, encoding, remote desktop, file transfer and other core features come from upstream. This project adds **single-window remoting, an app list, pre-warmed connections and a new interface**.

The interface is available in English; the plugins' own pages are in Chinese for now. The screenshots on this page show the Chinese interface.

## How to use it

1. Install and start RemoteApp on the computer you want to control, then choose how to connect:
   - **Set a password:** works over Tailscale, your local network and VPNs. Each device enters the password once.
   - **No password:** only devices in your own Tailscale network can connect, and it opens right away.
2. On another computer or a phone, scan the QR code in the RemoteApp window, or open the copied link.
3. Double-click a window to open it, or tap it on a phone. Apps that are not open are under “Not running”. Expand it and double-click one to start it. “Entire desktop” is an ordinary remote desktop.

Windows you have opened stay in the tabs at the top, and switching between them does not reconnect.

On Android 11 and later you can install the [Android app](android/README.md) (page in Chinese): it saves several computers, adds them by QR code and turns to landscape in full screen. The source of the iPhone and iPad app is in [`ios/`](ios/README.md); there is no download yet.

| First run | Main window | Settings |
| --- | --- | --- |
| ![Choosing between a password and no password on first run](docs/screenshots/host-first.png) | ![Main window: QR code and my devices](docs/screenshots/host-main.png) | ![Settings: connection, skin and general options](docs/screenshots/host-settings.png) |

| Entering the password | Browser settings | Phone |
| --- | --- | --- |
| ![Entering the password in the browser](docs/screenshots/pair-light.png) | ![Data use and appearance settings in the browser](docs/screenshots/settings-light.png) | <img src="docs/screenshots/home-phone.png" width="240" alt="App list on a phone" /> |

| Windows host | macOS host |
| --- | --- |
| <img src="docs/screenshots/windows-window.jpg" width="480" alt="Using Notepad on Windows from a browser" /> | <img src="docs/screenshots/macos-window.jpg" width="480" alt="Using TextEdit on a Mac from a browser" /> |

## Five skins

Liquid glass (default), Night glow, Swiss, Soft bento and Terminal. You can change the skin both in the desktop window and in the browser, and choose which one to use when the system turns dark.

![Night glow](docs/screenshots/home-dark.png)

![Swiss, Soft bento and Terminal](docs/screenshots/skins.png)

## Plugins

Plugins are separate downloads, so they do not make RemoteApp any bigger. Download, start, stop, update and uninstall them under “Settings → Manage plugins”. Each one comes with instructions. While a plugin runs, its button appears under “Computers I control”.

- **[Develop](plugins/agentlive/README.md) (Chinese):** give tasks to Claude Code, GPT (Codex), Gemini and other coding agents on your other computers, approve their actions, and send and receive files. It connects over SSH and only transfers text and files, so it stays usable on high-latency links.
- **[Mount folders](plugins/mount/README.md) (Chinese):** use a folder on another computer as a disk on this one, and open and edit its files with your usual apps.

To write your own plugin, see the [plugin specification](docs/PLUGINS.md) and the [example plugin](plugins/example/README.md) (both in Chinese).

## Speed and data use

Measured on a Linux host over a simulated network with a 300 ms round trip:

| Action | Result |
| --- | --- |
| Double-click until the window is visible | 358 ms |
| Switching tabs | 377 ms |
| First connection | 3.4 s |
| Idle on the app list | 0.12 KB/s |

It is fast because the connection is made in the background when you open the app list, so a double-click costs only one more round trip. No video is sent while you stay on the list. These are simulated results from a single machine, and real networks will vary.

## Platform support

| Host | Single app | Entire desktop | Notes |
| --- | --- | --- | --- |
| Windows 10 / 11 | Yes | Yes | Starting Notepad, opening its window and typing were tested on GitHub's Windows machines. |
| macOS 14 or later | Yes | Yes | Starting TextEdit, opening its window and typing were tested on GitHub's Macs. The window picture does not include the menu bar at the top of the screen. |
| Linux: Sway, Hyprland | Yes | Yes | Tested on Sway. Not tested on Hyprland. |
| Linux: X11 desktops | Yes | Yes | Tested on a virtual desktop with Openbox. Not tested on a real X11 computer. |
| Linux: GNOME, KDE (Wayland) | No | Yes | Wayland sessions on these two desktops do not give apps a list of windows. |

Known limitations:

- A host accepts one browser at a time. A newly opened one takes over.
- The computer shows you one window at a time. That window is brought to the front, so anyone sitting at the computer can see what you do.
- Starting apps has not been tested when RemoteApp runs as a Windows system service.
- Host settings such as the password and port can only be changed in the program on that computer. The browser only has data use and appearance settings.
- The desktop window is a local web page: macOS and Windows show it with the system's built-in web component, and Linux shows it in a standalone browser window.

## Install

Download it from the [releases page](https://github.com/luckySpro/remoteapp/releases), which has installation steps for each system (in Chinese). RemoteApp is currently a test version. The packages are not certified by Apple or Microsoft, so your system will block the first launch and ask you to confirm.

You can also build it yourself:

```sh
# macOS (Swift 5.10 or later, or the Xcode Command Line Tools)
./macos/install.sh

# Windows (CMake 3.24 or later, Visual Studio 2022 Build Tools)
.\windows\build.ps1 -Architecture x64

# Linux (CMake, Ninja, Wayland, X11, PipeWire, OpenSSL)
cmake -S linux -B linux/build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build linux/build
```

The command-line program is called `remoteapp`. For example, `remoteapp status` shows the address, and `remoteapp direct password` sets the connection password. It can be installed alongside the original TailRemote, with separate data and ports: Tailscale uses 7543, and direct connections use 7544 by default. For dependencies and notes on each distribution, see [Linux](linux/README.md), [Windows](windows/README.md) and the [development guide](docs/DEVELOPMENT.md).

## Security

- The picture goes straight from the host to your browser, encrypted all the way, and does not pass through any server of this project.
- With “No password”, every device in the same Tailscale network can open the host. To allow only some devices, set a password or use Tailscale's access rules.
- Local network and VPN connections always need a password. Local network addresses use `http`, so the sign-in information is not encrypted. Use them only on networks you trust, and never expose the port to the public internet.
- The QR code contains sign-in information, so a device that scans it does not need the password. Do not send it to anyone else. The copied link does not contain sign-in information.
- Update packages are signed, and a package with a wrong signature is not installed. All three systems check for a new version about once an hour.
  - **Windows and macOS** update automatically by default, which you can turn off in Settings. Updates install when nobody is connected. If the RemoteApp window is open, they also wait until the computer has been idle for 5 minutes and the window has no unsaved content, and the window reopens afterwards. On Windows without “Remote unlock” turned on, the system asks you to confirm before installing, so updates do not install automatically while the window is open.
  - **Linux** needs your password in a terminal to finish an update.

## License

[AGPL-3.0](LICENSE), the same as upstream: if you distribute the program, or let others use a modified version over a network, you must provide the corresponding source code. For third-party components, see [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

This repository includes the full upstream commit history. `scripts/sync-upstream.sh --check` lists new upstream commits, and `scripts/sync-upstream.sh` merges them, converting names and ports to this project's. Choose “Create a merge commit” when merging such a PR, because squash or rebase breaks the link to upstream.

Upstream author: [LewisOrton / TailRemote](https://github.com/LewisOrton/tailremote). Changes in this project: M&J Group, 473276@qq.com.
