# 安卓客户端

手机上的 RemoteApp。它只有一个 `Activity` 和两个网页：

- **起始页**（[`mobile/`](../mobile)）：电脑列表、扫码添加、输入地址。随应用安装，和手机系统无关，以后的 iOS 版用同一份。
- **电脑的页面**：由被控电脑自己提供，和浏览器里看到的一样，所以电脑更新后手机不用跟着更新。[`mobile/remote.js`](../mobile/remote.js) 在里面加上返回按钮和剪贴板。

外壳（[`MainActivity.java`](app/src/main/java/com/mjgroup/remoteapp/MainActivity.java)）只做网页做不到的事：局域网和相机权限、全屏和转屏、屏幕常亮、返回键、选择和下载文件。没有用任何第三方库。

需要 Android 11 以上，以及较新的 Android System WebView。

## 编译

需要 JDK 17 以上和 Android SDK（平台 37）。

```sh
cd android
./gradlew assembleDebug   # app/build/outputs/apk/debug/app-debug.apk
```

测试版的应用编号带 `.debug`，可以和正式版同时安装。

## 测试

```sh
node --test mobile/test/computers.test.mjs       # 地址和二维码
node mobile/test/home.cjs               # 起始页，需要 playwright
node android/test/phone.mjs <二维码里的链接> [截图目录]   # 在连着的手机或模拟器上用一遍
```

GitHub 上的 “Android App” 会编译应用，并在模拟器里用它连接一台装了最新发布版 RemoteApp 的 Linux 电脑。

## 应用和网页之间的消息

网页调用 `RemoteAppShell.post(json)`，应用调用 `window.raShell`。换一个系统时，实现下面这些就够了。

| 网页发出 | 来自 | 含义 |
| --- | --- | --- |
| `network` | 起始页 | 请求局域网权限，用 `raShell.network(是否允许)` 回答 |
| `open`、`cancel` | 起始页 | 打开电脑、停止连接 |
| `settings`、`browse` | 起始页 | 打开系统设置、用浏览器打开链接 |
| `theme` | 起始页 | 页面底色 |
| `page` | 电脑的页面 | 电脑的名称、系统、皮肤，以及是否正在看画面 |
| `home`、`add` | 电脑的页面 | 回到列表、添加电脑 |
| `copy` | 电脑的页面 | 写入手机剪贴板；读取用 `RemoteAppShell.paste()` |
