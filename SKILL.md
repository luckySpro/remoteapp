---
name: remoteapp
description: Install, configure, start, inspect and troubleshoot the RemoteApp host from the command line.
---

# RemoteApp

RemoteApp lets a browser use one application, or the whole desktop, of a computer. The computer runs a small host on macOS 14 or later (Apple silicon), Windows 10 / 11 (x64), or Linux with Wayland. There is no relay server and no account. It is a modified version of TailRemote by Lewis Orton (AGPL-3.0).

Reply in the user's language. Ask before changing firewalls, routers, VPNs or system permissions, and never publish tokens, IP addresses or crash dumps.

## Install

Packages and `SHA256SUMS` are at `https://github.com/luckySpro/remoteapp/releases`. Test versions carry no code signature, so check the SHA-256 value.

- **macOS:** open the `.dmg` and copy `RemoteApp.app` to `/Applications`. The first start needs System Settings > Privacy & Security > Open Anyway, then Screen Recording and Accessibility.
- **Windows:** run the `-setup.exe`.
- **Ubuntu / Debian:** `sudo apt install ./remoteapp-*.deb`, then `systemctl --user enable --now remoteapp-host.service`.

## Network

- **Tailscale:** devices in the same tailnet connect without a code, at `https://<computer>.ts.net:7543`. HTTPS certificates must be enabled in the Tailscale console.
- **Direct network** (LAN or another VPN): `remoteapp direct on`. The browser asks once for the 6-character code. The default port is 7544. Never expose it to the internet.

## Check

Run `remoteapp status` first; it prints the address, displays, permissions, sessions, peers and hints. `remoteapp --help` lists the commands.

- **Applications are missing on Linux:** single windows need Sway or Hyprland. GNOME and KDE offer only the whole desktop.
- **Page loads but the picture never starts:** the video uses UDP between the two devices. Allow UDP from the viewer to the host.
- **Slow or relayed:** run `tailscale status` and `tailscale netcheck`. IPv6 or UPnP on the router usually restores a direct path. Otherwise choose Data Saver in the settings.
- **Shortcuts do not arrive:** try a private window, because browser extensions can take keys first.
