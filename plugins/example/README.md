# 示例插件：测速

一个完整的 RemoteApp 插件，用来照着写新插件。它测量其他电脑的端口多久有回应。规则见[插件规范](../../docs/PLUGINS.md)。

这个文件夹用 MIT-0 许可证，可以随意复制和修改，不用署名。

## 运行

需要 Go 1.22 或以上。

```sh
go run .                                                                      # 监听开发端口 4179
node ../../scripts/check-plugin.mjs running http://127.0.0.1:4179 --stop      # 在另一个终端里自检
```

RemoteApp 开着时，最多 30 秒后，“我控制的电脑”里每台电脑旁边会出现“测速”。

## 改成你的插件

1. 复制整个文件夹，改 `main.go` 开头的五个常量。
2. 把 `measure` 换成你的功能，改 `web` 里的页面和使用说明。
3. 填好 `entry.json` 里的介绍、作者、源代码地址、许可证和 `access`，换成你自己的 `LICENSE`。
4. 在 Linux 上打包，需要 `jq` 和 `zip`：

   ```sh
   ./package.sh 输出文件夹 0.1.0 4180 https://github.com/you/example/releases/download/v0.1.0
   ```

   它生成四个平台的安装包，以及可以直接提交的 `<id>.json`。

| 文件 | 内容 |
| --- | --- |
| `main.go` | 说明卡、停止、安全检查和测速 |
| `web/` | 插件的页面和使用说明 |
| `entry.json` | 收录文件里手写的部分 |
| `package.sh` | 打包 |
