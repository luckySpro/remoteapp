RemoteApp 的“挂载文件夹”插件：把其他电脑上的文件夹当作这台电脑上的磁盘，用平常的软件打开和修改。

## 安装

在 RemoteApp 0.3.10 或以上的“设置 → 插件管理”里点“下载并安装”，不用在这里手动下载。

- **Mac，Apple 芯片：** 不用另外安装东西。
- **Windows，64 位：** 先装 WinFsp：`winget install WinFsp.WinFsp`
- **Linux，x64 和 ARM64：** 先装 FUSE：`sudo apt install fuse3`

## 使用

1. 在那台电脑上打开 SSH，并配置免密登录，命令在插件的“使用说明”里。
2. 在 RemoteApp 的“我控制的电脑”里点“挂载”，填用户名和文件夹。
3. 点“打开”，像本地文件夹一样使用。不用时点“断开”。

[完整使用说明](https://github.com/luckySpro/remoteapp/blob/HEAD/plugins/mount/README.md)

## 注意

- 不适合在里面编译程序或运行数据库。写代码用“开发”插件。
- 在里面删除文件不会进废纸篓。只想查看时，勾选“只读”。
