# remoteapp v1 方案

目标：连接 → 应用列表 → 双击远程；300 毫秒延时下打开单个应用只等一次往返；同时保留整个桌面远程。

基础：fork [TailRemote](https://github.com/LewisOrton/tailremote) v2.5.1（AGPL-3.0）。

| 阶段 | 可检查结果 |
| --- | --- |
| Linux 被控端 | `/api/apps`、单窗口画面、暂停预热，Sway 下实测 |
| 界面 | 按 `prototype/` 样稿接通，深浅色与手机宽度 |
| macOS、Windows 被控端 | 同一组接口，CI 编译并冒烟 |
| 收尾 | 停用上游自动更新、README、截图、安装包 |

## 接口

- `GET /api/apps`：窗口与已安装应用。`GET /api/apps/icon?id=`、`GET /api/apps/thumb?id=`。
- `POST /api/apps/launch {id}`：启动应用，返回新窗口的 `windowId`。
- `POST /api/sessions/{id}/display {displayId:"win:…"}`：把已有连接切到一个窗口，返回它在屏幕上的位置（0 到 1）。
- `POST /api/sessions/{id}/stream {paused:true}`：保持连接但不发画面。
- 数据通道文本：`window-rect:{…}`、`window-closed:win:…`。
