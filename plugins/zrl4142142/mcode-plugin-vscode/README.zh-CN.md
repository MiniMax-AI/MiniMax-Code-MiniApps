# VS Code Web 编辑器

[English](README.md) | 简体中文

一个 MiniMax Code Mini App 插件：在对话侧边栏打开完整的 VS Code 网页版工作台。插件会为你在本机安装并运行 VS Code Server，打开当前对话的项目目录，并通过同源反向代理把编辑器呈现在 Mini App 页面中。

## 功能

- **侧边栏里的 VS Code。** 资源管理器、编辑器、终端、源代码管理、扩展，以及 VS Code Server 网页版提供的其他功能，都显示在 Mini App 页面里。
- **跟随对话的项目目录。** 页面加载时读取当前对话的 `workspaceDir`（声明为 `agentAccess: ["session.read"]`）并打开；也可以在设置里固定文件夹。
- **引导式首次使用。** 先展示微软 VS Code Server 许可条款并请求同意，再显示下载进度（支持 HTTP Range 断点续传）和解压状态，失败时给出最后一次错误信息。
- **设置面板。** 打开文件夹、固定 VS Code 版本、发布通道、遥测级别、下载基础 URL、手动指定服务器目录、自动下载/自动重启，以及内置 JetBrains Mono 字体开关。
- **不额外暴露端口。** Node 入口把 `/vscode/`（HTTP 与 WebSocket 升级）反向代理到动态选择的本地回环端口，并注入连接令牌 Cookie；工作台 HTML、CSP 和重定向地址会重写为页面上报的浏览器来源地址与路径前缀，因此既支持每应用独立来源，也支持共享路径前缀的宿主代理。
- **自动清理。** POSIX 下服务器运行在独立进程组中（Windows 下用 `taskkill /T` 结束进程树），Mini App 停止时一并关闭；上一次运行留下的健康服务器可通过保存的端口和令牌被接管复用。
- **适配宿主外观。** 宿主提供 `host.ui` 时，亮/暗主题和英文/简体中文文案跟随宿主；旧宿主则回退到系统主题与浏览器语言。语言包版本不匹配时显示可关闭的提示横幅。
- **内置字体。** 把 JetBrains Mono（latin 与 latin-ext，400/700 字重）注入插件管理的服务器工作台样式表（外部 `serverDir` 不会被修改）；只有在你没有自定义字体时，才写入编辑器与终端默认字体设置。

## 安装与打开

1. 把整个目录（包含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 插件目录下的 `mcode-plugin-vscode/`（默认是 `~/.minimax/plugins/mcode-plugin-vscode/`），或通过 MiniMax Code 的插件安装功能导入。
2. 如果插件没有立即出现，重启或重新加载 MiniMax Code。
3. 在插件列表打开 **VS Code Web**，或直接对 Agent 说“打开 VS Code Web 编辑器”/“Open VS Code beside the conversation”。
4. 首次打开时阅读许可链接并点击 **同意并继续**；插件会下载并解压一次 VS Code Server，然后启动工作台。

提交到社区仓库时，把包放在 `plugins/<你的 GitHub 用户名>/mcode-plugin-vscode/`，保留包内的 `catalog.json`，然后在仓库根目录运行 `npm run check`。

## 首次运行

- 下载地址为 `https://update.code.visualstudio.com`（使用 `latest` 端点；固定版本时使用 `commit:<sha>`），压缩包通常为 100–200 MB。
- 使用系统 `tar` 解压（Windows 与 macOS 上同样支持 `.zip`），解压到 `context.dataDir/server/`（固定版本时为 `server-<版本>/`）。
- 在设置里固定版本时，通过 `https://api.github.com/repos/microsoft/vscode/commits/<tag>` 把发布标签解析为提交哈希，并缓存到 `state.json`。
- 想使用已有安装而不下载，可把 **手动指定服务器目录** 指向包含 `out/server-main.js` 的目录。

### 设置项

| 键 | 默认值 | 作用 |
| --- | --- | --- |
| `folder` | 空 | 要打开的文件夹。留空时使用当前对话的项目目录，否则使用用户主目录。 |
| `vscodeVersion` | 空 | 固定某个版本，例如 `1.148.0`。留空跟随通道最新版本。 |
| `quality` | `stable` | 发布通道：`stable` 或 `insider`。 |
| `downloadBase` | `https://update.code.visualstudio.com` | 服务器下载的基础 URL（可用于镜像）。 |
| `telemetryLevel` | `off` | 以 `--telemetry-level` 传给服务器：`off`、`crash`、`error` 或 `all`。 |
| `autoDownload` | `true` | 未安装服务器时自动下载。关闭后页面会显示“下载”按钮。 |
| `autoRestart` | `true` | 服务器意外退出后自动重启（最多 5 次）。 |
| `font` | `true` | 把内置 JetBrains Mono 注入插件管理的服务器工作台，并作为编辑器/终端默认字体。`serverDir` 指向外部安装时跳过。 |
| `serverDir` | 空 | 使用这个已安装的服务器目录，而不是插件管理的目录。插件只读取并启动该目录，不会修改其中的文件。 |

## 数据与权限

- **读写文件。** 插件自身状态全部位于 `context.dataDir`：`settings.json`、`state.json`、`connection-token`、`vscode.log`、`server.pid`，`download/` 下的压缩包，`server/` 或 `server-<版本>/` 下解压的服务器，以及 `vscode-data/` 服务器数据目录。对插件管理的服务器，字体功能会修改解压后的工作台样式表并复制四个字体文件到该目录，若 `vscode-data/` 下的服务器用户设置中没有对应键，也可能写入默认的 `editor.fontFamily`、`editor.fontLigatures` 和 `terminal.integrated.fontFamily`。外部 `serverDir` 只读取并启动，插件不会修改该目录，也不会向其中注入字体文件。编辑器按 VS Code 的正常行为读写你打开的文件夹。插件自身不会写这些位置以外的文件。
- **网络主机。** `update.code.visualstudio.com`（下载服务器）、`api.github.com`（解析固定版本的提交哈希），以及你修改后的 `downloadBase`。VS Code Server 自身可能访问扩展市场或你安装扩展对应服务；插件不发其他请求，也不上报自己的遥测。
- **启动的进程。** `<serverDir>/node out/server-main.js --host 127.0.0.1 --port <动态空闲端口> --connection-token-file <dataDir>/connection-token --server-data-dir <dataDir>/vscode-data --telemetry-level <级别> --server-base-path /vscode --accept-server-license-terms`。POSIX 下以独立进程组启动，先 SIGTERM，宽限期后 SIGKILL；Windows 下用 `taskkill /pid <pid> /T /F` 结束进程树。
- **Agent 对话。** 不发起任何 Agent 轮次。
- **读取的会话。** 声明 `agentAccess: ["session.read"]`（3.1.20 之前的写法，MiniMax Code 3.1.20 及更高版本同样接受且不产生读取诊断），仅在页面加载时通过 `window.miniapp.session.get()`（旧宿主回退到 `window.mcode.miniapp.agent.session()`）读取一次当前对话的 `workspaceDir`；默认工作区会被跳过。不读取、存储或记录标题、消息和回复，文件夹路径只发送给本地 Node 服务。
- **工具、Connector、设备权限、宿主导航、文件处理扩展名。** 均未声明也未使用。
- **浏览器存储。** 页面不使用 `localStorage` 等浏览器存储。VS Code Server 会在 Mini App 来源下设置自己的 `vscode-tkn` Cookie，代理转发时注入同一个令牌。连接令牌本身只存在于 Node 进程，不会出现在页面 HTML、客户端脚本、日志或错误响应中。
- **安全。** Node 端口受宿主回环凭据保护；`/vscode/` 只转发到动态选择的本地回环服务器，不代理任意 URL 或文件。

## 测试环境

- 最低客户端：**MiniMax Code 3.1.6**（声明 `agentAccess: ["session.read"]`；当前 3.1.20 及更高版本仍接受该旧写法且不产生读取诊断；页面会先探测 `window.miniapp`，并以 `window.mcode` 作为回退）。
- 已在 Linux arm64、Node v24.22.3 上使用 MiniMax Code WebUI 0.1.9（社区 Web 宿主及其内置本地运行时）验证：未做任何修改的插件包可以列出并打开；从 `update.code.visualstudio.com` 真实下载、解压并启动微软 VS Code Server 1.151.1；页面、`/api/*` 路由、共享路径模式下的工作台 HTML 重写、CSS/JS 静态资源，以及经 WebUI 代理和 Mini App `/vscode/` 反向代理的 WebSocket 升级（101 Switching Protocols）均正常。
- `npm test` 的 26 项测试全部通过，覆盖平台映射、固定版本提交解析、设置校验、断点续传下载、HTTP 与 WebSocket 反向代理（含共享路径前缀重写）、使用桩服务器替换初始化及服务生命周期、字体注入（插件管理的服务器与外部 `serverDir`）、Node 入口启动与释放。
- 当前环境尚未验证：macOS/Windows 上真实的 MiniMax Code 桌面端，以及浏览器中可视化操作工作台（这台 Linux arm64 主机没有可用的 Chrome/Chromium）。

## 限制

- 首次使用需要联网并同意微软 VS Code Server 许可条款，压缩包约 100–200 MB。
- 仅支持微软发布网页版服务器构建的平台（`linux-x64`、`linux-arm64`、`linux-arm`、`linux-arm64 (musl)`、`darwin-arm64`、`darwin-x64`、`win32-x64`、`win32-arm64`），其他平台需要手动指定服务器目录。
- 已支持共享路径前缀部署，并在 WebUI 0.1.9 上验证：代理会把工作台配置、根相对 URL 和重定向重写为页面上报的基础路径。其他共享路径代理以及 HTTPS 终止部署尚未测试。
- 扩展与网页版功能依赖 VS Code Server 本身和你电脑的网络环境。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
catalog.json                  社区目录元数据（en、zh-CN）
miniapp/miniapp.json          载荷目录、Node 入口、页面路由、访问声明
miniapp/client/               启动页面：index.html、app.js、app.css
miniapp/node/server.mjs       Node 入口：start(context) -> { dispose }
miniapp/node/http.mjs         静态页面、/api 路由与 /vscode 代理路由
miniapp/node/service.mjs      VS Code Server 生命周期、设置、令牌、字体
miniapp/node/vscode-server.mjs 进程启动、接管、空闲端口、清理
miniapp/node/proxy.mjs        同源 HTTP + WebSocket 反向代理
miniapp/node/download.mjs     断点续传下载与 tar/zip 解压
miniapp/node/commit.mjs       固定版本标签 -> 提交哈希解析
miniapp/node/config.mjs       设置默认值、校验与运行时路径
miniapp/node/platform.mjs     平台构建与下载 URL
miniapp/node/fonts/           内置 JetBrains Mono 子集与 OFL 许可
tests/                        Node 测试套件
icon.png、icon.svg            插件图标
README.md                     英文说明
NOTICE                        第三方软件声明
```

## 许可

本插件采用 MIT 许可。VS Code Server 由插件从微软单独下载，适用其自身的许可条款；详见 [NOTICE](./NOTICE)。
