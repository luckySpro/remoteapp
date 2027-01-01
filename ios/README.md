# iOS 客户端

iPhone 和 iPad 上的 RemoteApp。结构和[安卓版](../android/README.md)一样，只有两个网页：

- **起始页**（[`mobile/`](../mobile)）：电脑列表、扫码添加、输入地址。随应用安装，和安卓版是同一份。
- **电脑的页面**：由被控电脑自己提供，电脑更新后手机不用跟着更新。[`mobile/remote.js`](../mobile/remote.js) 在里面加上返回按钮和剪贴板。

外壳（[`MainController.swift`](RemoteApp/MainController.swift)）只做网页做不到的事。没有用任何第三方库，需要 iOS 16.4 以上。网页和应用之间的消息见[安卓版的说明](../android/README.md#应用和网页之间的消息)，iOS 另外多两条：

| 网页发出 | 来自 | 含义 |
| --- | --- | --- |
| `keep` | 起始页 | 保存的内容，应用也存一份，因为系统可能清理网页的存储 |
| `full` | 电脑的页面 | 进入或退出全屏 |

和安卓版不同的地方：

- **全屏**：iPhone 的网页没有全屏功能，所以 [`remote-shell.js`](RemoteApp/Scripts/remote-shell.js) 替网页补上，由应用隐藏状态栏并转成横屏。
- **返回**：iPhone 没有返回键，从左边缘向右滑就是返回。全屏时左右两边都可以，第一次叫出功能栏，第二次退出全屏。
- **屏幕上下边缘**：看画面时，第一次在边缘滑动归远程电脑，再滑一次才是系统的手势。
- **局域网权限**：应用里的网页不需要，见苹果的 [TN3179](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)。
- **下载**：存到“文件”里的 RemoteApp 文件夹。

## 编译

用 Xcode 26 以上打开 `RemoteApp.xcodeproj`。装到自己的手机时，新建 `ios/Signing.xcconfig`（不会提交），写上开发者账号的团队编号：

```
DEVELOPMENT_TEAM = ABCDE12345
```

## 测试

```sh
ios/test.sh <二维码里的链接> <截图目录> [测试名…]   # 在模拟器里用一遍，需要一台打开了“文本编辑”的 Mac 作为被控端
```

在 GitHub 上只跑其中几个测试：提交说明里写 `[only testConnect testFullScreen]`。

GitHub 上的 “iOS App” 会编译应用，并在 iOS 26 和 27 的模拟器里用它连接一台装了最新发布版 RemoteApp 的 Mac。

## TestFlight

“iOS App” 的 `testflight` 任务会签名并上传。手动运行，或者提交说明里带 `[testflight]` 时才会执行。要先做一次准备：

1. 在 [App Store Connect](https://appstoreconnect.apple.com/apps) 新建应用，套装 ID 用 `com.mjgroup.remoteapp`。
2. 在“用户和访问 → 集成 → App Store Connect API”里新建团队密钥，权限选“管理”，下载 `.p8` 文件。
3. 在仓库的 Settings → Secrets and variables → Actions 里添加 `APPLE_TEAM_ID`、`ASC_KEY_ID`、`ASC_ISSUER_ID`，以及 `ASC_KEY`（`.p8` 文件的全部内容）。
