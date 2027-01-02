# Linux host

Native C11 Wayland and X11 host with PipeWire audio, Wayland/portal/X11 capture and input, hardware HEVC/H.264 encoding (NVENC, VA-API, and x264/OpenH264 software fallback), native Wayland Hub UI, clipboard sync (`wl-clipboard`, or `xclip` on X11), sleep inhibit, Wake-on-LAN, and in-app updates.

## Install

- **Arch Linux / Omarchy (x86_64):**
  ```sh
  sudo pacman -U remoteapp-*.pkg.tar.zst
  systemctl --user enable --now remoteapp-host.service
  ```
- **Ubuntu 24.04+ / Debian (amd64 / arm64):**
  ```sh
  sudo apt install ./remoteapp*amd64.deb   # or remoteapp*arm64.deb
  systemctl --user enable --now remoteapp-host.service
  ```

Enable HTTPS Certificates in your [Tailscale Admin Console](https://login.tailscale.com/admin/dns) (or switch RemoteApp to **LAN / VPN** mode), then run `remoteapp status` or open the Hub UI (`remoteapp`) to connect.

## Support Matrix

### Tested & Supported

These environments are actively tested on real x86_64 and ARM64 (`.deb`) setups and receive full bugfix support:

| Environment | Packaging | Capture & Input | Audio | Virtual Display | Hardware Video |
| :--- | :--- | :--- | :---: | :---: | :--- |
| **Hyprland** (Omarchy / Arch) | `.pkg.tar.zst` | Native Wayland / wlroots | **Yes** | **Yes** | NVENC / VA-API / SW |
| **Sway** (Arch / Ubuntu / Debian) | `.pkg.tar.zst` / `.deb` | Native Wayland / wlroots | **Yes** | **Yes** | NVENC / VA-API / SW |
| **GNOME Wayland** (Ubuntu 24.04+ / Arch) | `.deb` / `.pkg.tar.zst` | `xdg-desktop-portal` + PipeWire | **Yes** | **Yes**¹ | NVENC / VA-API / SW |
| **KDE Plasma 6 Wayland** (Arch / Ubuntu / Debian) | `.pkg.tar.zst` / `.deb` | `xdg-desktop-portal` + PipeWire | **Yes** | **Yes**² | NVENC / VA-API / SW |

<sub>¹ GNOME virtual displays use `xdg-desktop-portal` with live Match Screen resize; requires a one-time local approval (remembered automatically) and an active unlocked session.</sub><br />
<sub>² KDE virtual displays require Plasma 6.5+ (live Match Screen resize requires Plasma 6.8+) and a one-time local approval (remembered automatically).</sub><br />
<sub>System audio uses PipeWire across all supported sessions. Display wake (DPMS) works on Hyprland and Sway; sleep inhibit works everywhere.</sub>

### Best-Effort

May work via standard Wayland protocols, without per-compositor guarantees:

- Other Wayland compositors implementing `xdg-desktop-portal` (`ScreenCast` + `RemoteDesktop`) + PipeWire, or standard `wlroots` screencopy / virtual-pointer / virtual-keyboard protocols (e.g. Niri, River, COSMIC).
- Other Linux distributions (e.g. Fedora, NixOS, openSUSE) built from source with CMake + Ninja.

### X11 Sessions

The entire desktop and single windows work through XShm/XTest, including clipboard sync (needs `xclip`) and resolution changes while connected. This was tested on a virtual desktop with Openbox, not yet on real hardware. Virtual displays are not available.

The user service needs to know the session's display. Most desktops pass it on by themselves. If the service reports that there is no desktop session, run this once after login, for example from the desktop's autostart:

```sh
systemctl --user import-environment DISPLAY XAUTHORITY
systemctl --user restart remoteapp-host.service
```

### Not Supported

- Legacy distributions without PipeWire and `xdg-desktop-portal`.

## Requesting New Distros or Compositors

To keep issues organized, please upvote or comment on the pinned **[Linux Support Tracking Issue (#1)](https://github.com/LewisOrton/tailremote/issues/1)** for additional distributions, package formats (`.rpm`, Nix, Flatpak), Wayland compositors, or architectures. Open a separate issue only for concrete bugs on **Tested & Supported** setups above.

## Build from source

Requires CMake 3.20+, Ninja, pkg-config, a C11 compiler, Wayland development headers (`wayland-protocols`), DRM headers (`libdrm-dev` / `libdrm`), OpenSSL (`libssl-dev` / `openssl`), and PAM headers (`libpam0g-dev` / `pam`). Install PipeWire (`libpipewire-0.3-dev`) for audio/portal capture and `libsystemd` (`libsystemd-dev`) for `xdg-desktop-portal` support, plus `libei` (`libei-dev`) for virtual display input. X11 support needs `libx11-dev`, `libxext-dev`, `libxrandr-dev`, `libxtst-dev` and `libxfixes-dev`; without them the build leaves it out, unless `-DREMOTEAPP_REQUIRE_X11=ON` makes that an error (`libxkbcommon` and `wl-clipboard` are runtime dependencies):

```sh
cmake -S linux -B linux/build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build linux/build
```

Run the C contract test suite with:

```sh
ctest --test-dir linux/build --output-on-failure
```
