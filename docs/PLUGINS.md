# RemoteApp 插件规范

协议版本 1。写给想为 RemoteApp 开发插件的人。用任何语言都可以，最快的办法是复制[示例插件](../plugins/example/README.md)再改。

> 收录第三方插件、开发用端口和安装确认需要 RemoteApp 0.3.11 或以上。

## 插件是什么

插件是一个独立程序，装在用户面前的那台电脑（主控机）上，被控电脑不用装。它做三件事：

1. 在本机的一个固定端口上提供网页，这就是它的界面。
2. 在固定地址提供一张“说明卡”。RemoteApp 读到后，在“我控制的电脑”里每台电脑旁边加一个按钮。
3. 收到停止请求时自己退出。

用户点按钮时，RemoteApp 用浏览器打开插件的页面，并告诉它是哪台电脑。RemoteApp 不会把密码、密钥或远程画面交给插件。需要登录那台电脑时，插件自己处理，例如使用系统的 `ssh`。

## 必须提供的两个接口

### 说明卡：`GET /remoteapp-plugin.json`

```json
{
  "remoteappPlugin": 1,
  "id": "example",
  "name": { "zh": "测速", "en": "Latency" },
  "open": "/#computer",
  "help": "/#help",
  "os": ["macos", "windows", "linux"]
}
```

| 字段 | 要求 |
| --- | --- |
| `remoteappPlugin` | 固定为 `1` |
| `id` | 1 到 32 个小写字母、数字或 `-`，不以 `-` 开头。与收录文件里的 `id` 相同 |
| `name` | 按钮上的字，中英文都要有，各不超过 12 个字符 |
| `open` | 点按钮时打开的页面，以 `/` 开头，不能带 `?` |
| `help` | 使用说明的页面，以 `/` 开头。**没有使用说明的插件不会显示** |
| `os` | 能用于哪些被控电脑：`macos`、`windows`、`linux` |

RemoteApp 约每 30 秒读一次，1.5 秒内没有回应就当作没有运行。

点按钮时，RemoteApp 在 `open` 后面加上这台电脑的信息，例如：

```
http://127.0.0.1:4180/#computer?name=Mac+mini&host=mini.tail1.ts.net&os=macos
```

`name` 是用户起的名字，`host` 是域名或 IP，`os` 不知道时不带。`open` 里有 `#` 时，这些参数在 `#` 后面，要从 `location.hash` 里读。

### 停止：`POST /remoteapp-plugin/stop`

| 情况 | 回答 | 然后 |
| --- | --- | --- |
| 可以停止 | `{"stopping": true}` | 10 秒内退出 |
| 正在做不能中断的事 | `{"busy": true}` | 继续运行，RemoteApp 会问用户 |
| 地址带 `?force` | `{"stopping": true}` | 用户已同意中断，收尾后退出 |

更新和卸载之前，RemoteApp 也会先发这个请求。

## 安全要求

用户浏览器里的任何网页都能向 `127.0.0.1` 发请求，所以下面每一条都是必须的：

- **只监听 `127.0.0.1`。** 不要监听 `0.0.0.0`。
- **检查 `Host`。** 不是 `127.0.0.1:<自己的端口>` 就拒绝，防止别的网站把自己的域名指向本机。
- **检查 `Origin`。**
  - 上面两个接口只允许 `http://127.0.0.1:<任意端口>`，并在 `Access-Control-Allow-Origin` 里原样返回它，不要写 `*`。
  - 其他接口只允许插件自己的页面。会改变东西的操作不要用 `GET`。
- **不能被别的网页嵌入。** 返回 `Content-Security-Policy: frame-ancestors 'none'`。
- **打开页面时不自动执行操作。** 任何网页都能链接到你的页面并带上参数，所以参数只用来填表，要等用户点击再动手。
- **不保存明文密码。** 用系统的 SSH 密钥或系统的密码存储。
- **不下载并运行别的程序，不自己更新自己。** 更新走下面的收录流程，这样每个版本都有人看过。

## 端口

| 端口 | 用途 |
| --- | --- |
| 4177、4178 | 官方插件 |
| 4179 | 开发时使用。不用收录，RemoteApp 直接能认出来 |
| 4180–4299 | 第三方插件，每个插件一个，在收录文件里登记 |

端口要能用命令行参数设置。端口被占用时直接退出，不要换一个端口。

## 开发和自检

1. 让插件监听 4179，然后运行。
2. 打开 RemoteApp 的主窗口，最多等 30 秒，电脑旁边会出现你的按钮。
3. 在本仓库里运行自检，需要 Node 20 或以上：

   ```sh
   node scripts/check-plugin.mjs running http://127.0.0.1:4179 --stop
   ```

它会扮演 RemoteApp、别的网站和别的电脑，逐项检查上面的要求。全部显示 `ok` 才能提交。

## 安装包

| 平台 | 格式 |
| --- | --- |
| `macos-arm64` | `.zip` |
| `windows-x64` | `.zip` |
| `linux-x64`、`linux-arm64` | `.tar.gz` |

至少支持一个平台。

- 把所有文件放在一个文件夹里，再打包这个文件夹。每个包不超过 300 MB，不要用符号链接指向包外面。
- 自带运行环境，不要求用户另装 Node 或 Python。确实需要系统组件时，在使用说明里写清楚。
- Mac 上的程序至少要有临时签名（`codesign -s -`），否则 Apple 芯片不会运行它。Go 编译的程序自带。
- RemoteApp 启动它时不显示窗口，当前文件夹是插件文件夹。程序要一直运行；启动失败时用非 0 的退出码结束。
- 用户没有停止它，RemoteApp 下次启动时会再次启动它。
- **设置和数据存到用户的配置文件夹，不要存到插件文件夹。** 更新会替换整个插件文件夹。

## 提交收录

1. 把源代码公开，把安装包发布到固定的 `https` 地址，例如 GitHub Release。
2. 新建 `plugins/community/<id>.json`：

   ```json
   {
     "id": "example",
     "version": "0.1.0",
     "port": 4180,
     "name": { "zh": "测速", "en": "Latency" },
     "about": { "zh": "测量其他电脑的端口多久有回应。", "en": "Measures how fast a port of your other computers answers." },
     "help": "https://github.com/you/example#readme",
     "author": "你的名字",
     "source": "https://github.com/you/example",
     "license": "MIT",
     "access": ["internet"],
     "platforms": {
       "linux-x64": {
         "url": "https://github.com/you/example/releases/download/v0.1.0/example-linux-x64.tar.gz",
         "sha256": "64 位小写十六进制",
         "size": 2976484,
         "run": ["example/example", "--port", "4180"]
       }
     }
   }
   ```

3. 检查，然后提 PR：

   ```sh
   node scripts/check-plugin.mjs entry plugins/community/example.json --download /tmp/example
   ```

| 字段 | 要求 |
| --- | --- |
| `version` | `1.2.3` 的形式。安装包有任何变化都要换版本号 |
| `port` | 4180 到 4299 里还没有人用的一个 |
| `name`、`about` | 插件管理页显示的名称（24 字符内）和介绍（200 字符内） |
| `help` | 安装前就能看的使用说明：怎么准备、怎么用、连不上怎么办 |
| `license` | 必须允许别人原样分发安装包 |
| `access` | 插件会用到的权限，见下表。没有就写 `[]` |
| `run` | 第一项是包里的程序，要带文件夹名，例如 `example/example`，后面是参数，最多 8 项。Mac 上可以写 `.app` |

`access` 会在安装前显示给用户：

| 值 | 用户看到 |
| --- | --- |
| `ssh` | 用你的 SSH 登录访问其他电脑 |
| `files` | 读写这台电脑上你的文件 |
| `run` | 在这台电脑上运行其他程序 |
| `internet` | 连接互联网上的服务 |

连接了哪些互联网服务、发送了什么，要在使用说明里写清楚。

**更新：** 改 `version`、`url`、`sha256`、`size`，再提一次 PR。用户会看到“更新”按钮，不会自动更新。

## 审核和安全边界

合并前，维护者会检查：

- 自检和 `entry` 检查都通过，安装包能从公开的源代码对应出来。
- `access` 如实填写，使用说明完整。
- 名称不冒充官方插件，没有与说明不符的联网、收集数据或下载程序的行为。

合并并重新发布插件列表后：

- 审核过的安装包会原样存到本仓库的 Release。作者之后更换自己的文件，不影响用户下载到的内容。
- 插件列表用 RemoteApp 的发布密钥签名，里面有每个包的 SHA-256。签名或校验不对就不安装。
- 安装前，RemoteApp 会标明“第三方插件”和作者，列出 `access`，由用户确认。

**这些不能做到的事也要知道：** 插件以用户的身份运行，不在沙箱里。`access` 是作者的说明，RemoteApp 不能强制限制。审核能降低风险，不能保证没有问题。

发现有问题的插件，维护者会删掉它的收录文件并重新发布列表，之后不能再安装。已经装上的不会自动卸载，需要用户自己卸载。安全问题请按 [SECURITY.md](../SECURITY.md) 报告。

## 兼容性

- 协议版本 1 里只会增加可选的字段，请忽略不认识的字段。
- 不兼容的改动会使用新的版本号。
