# 安全说明

- **Tailscale 模式：** 网页和连接信息走 Tailscale 的加密网络，同一网络里的设备都可以打开。访问范围由 Tailscale 的访问规则决定。
- **直连模式：** 用 6 位安全码。网页和安全码以普通 HTTP 传输，只适合可信的局域网或 VPN，不要开放到公网。画面、声音和输入由 WebRTC 加密。
- **没有中转服务器，没有账号，不收集使用数据。** 程序会访问 GitHub 检查新版本。
- 测试版没有代码签名。请从[发布页](https://github.com/luckySpro/remoteapp/releases)下载，并核对 `SHA256SUMS`。

发现安全问题时，请发邮件到 473276@qq.com，不要在公开的 issue 里写细节，也不要附上安全码、IP 地址或崩溃转储文件。

本项目基于 [TailRemote](https://github.com/LewisOrton/tailremote)，它的安全设计和致谢名单见上游仓库。
