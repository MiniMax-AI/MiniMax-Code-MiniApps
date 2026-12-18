# MiniMax-ide-tree

面向 MiniMax Code 的轻量代码工作台。左侧以 IDE 风格展示项目目录、Git 改动与搜索，右侧查看、编辑文件并审查 diff；内置 AI 助手可对文件或改动提问，并可把 AI 建议一键交给宿主 Agent 执行后对比修改。

English documentation: [README.md](README.md)。

## 功能

- **目录树与文件查看**：左侧懒加载项目目录树，点击目录展开或折叠；右侧显示带行号与语法高亮的文件内容。支持显示/隐藏隐藏文件、手动刷新目录树与当前文件；记住展开的目录、选中的文件、隐藏文件开关与项目目录，刷新或重启后恢复。
- **图片预览**：点击 PNG、JPEG、GIF、WebP、BMP、ICO、AVIF、TIFF 等常见图片文件时，右侧直接显示图片预览及尺寸、大小、格式信息；点击图片可切换「适应窗口 / 原始大小」，加载失败或超过 20 MB 预览上限时会给出提示。SVG 属于可编辑文本，仍按源码显示。
- **HTML 预览**：打开 `.html` / `.htm` 文件时，界面顶部工具栏会显示「预览HTML」按钮；点击后在右侧以隔离沙箱 `iframe` 渲染页面，支持页面脚本及同目录相对资源（CSS、JS、图片、字体、媒体等；由主页面抓取后内联，嵌套的本地 HTML iframe 递归内联）。点击「返回源码」或顶部「退出预览」可回到源码视图。预览页面运行在不透明源（opaque origin）沙箱中，并由 CSP 禁止网络 API 请求（`fetch`/XHR/WebSocket）与表单提交，无法访问编辑器接口；预览内相对链接跳转被拦截并提示。单个页面或资源超过 20 MB 时拒绝预览。非 HTML 文件不显示该按钮；编辑、Git diff 与修改对比视图中也不显示。
- **全局搜索**：搜索文件名与文本内容（自动跳过 `.git`、`node_modules` 等依赖与构建目录，可随「显示隐藏文件」开关切换），点击结果直接打开文件并定位、高亮对应行。
- **符号大纲与 import 跳转**：对 JavaScript/TypeScript、Python、Java/Kotlin/Groovy/C#、Go、Rust 与 Markdown 文件提取符号大纲（函数、类、方法、常量/变量、标题等），点击符号在代码区滚动定位并高亮；识别 JS/TS、Python、Java/Kotlin/Groovy、Go 的 import/require/from 引用，相对路径与 Python 相对导入可直接点击跳转到目标文件。大纲与引用为轻量解析，仅用于导航定位。
- **直接编辑与保存（需手动开启，默认关闭）**：先在顶部「权限设置」中开启「允许写入项目文件」（未开启时「编辑」按钮禁用，`POST /api/file` 返回 HTTP 403 `writes_disabled`）。开启后点击文件视图的「编辑」进入行号编辑器，支持 Tab 缩进、`Ctrl/⌘+S` 保存、`Esc` 取消；有未保存修改时离开会二次确认。保存采用内容哈希乐观锁，若磁盘文件已被外部修改则拒绝覆盖、保留草稿并提示「重新加载最新内容」。保存时保留 UTF-8 BOM、CRLF/LF 行尾与文件权限。首版仅支持 UTF-8 且未截断（≤256 KB、≤4,000 行）的普通文本文件；GB18030/UTF-16、二进制或截断文件只读。
- **运行 BAT（Windows，需手动开启，默认关闭）**：先在顶部「权限设置」中开启「允许运行本地脚本」（未开启时 `POST /api/run-bat` 返回 HTTP 403 `script_execution_disabled`）。打开 `.bat` 文件时，内容区上方的工具条会显示「运行BAT」按钮。在 Windows 上点击后，通过 `cmd.exe` 在新控制台窗口运行该文件（工作目录为文件所在目录，运行结束后保留窗口）。非 `.bat` 文件不显示该按钮；非 Windows 系统上按钮禁用并在提示中注明当前系统；编辑模式下按钮禁用，需先保存并退出编辑。路径含 cmd 特殊字符的 BAT 文件会被拒绝运行。
- **运行 Shell 脚本（macOS / Linux，需手动开启，默认关闭）**：先在顶部「权限设置」中开启「允许运行本地脚本」（未开启时 `POST /api/run-shell` 返回 HTTP 403 `script_execution_disabled`）。打开 `.sh`、`.bash`、`.zsh` 文件时，内容区上方的工具条会显示「运行Shell脚本」按钮。在 macOS 上点击后，通过系统 Terminal 在新窗口运行该脚本（先按 shebang 或扩展名选择 sh/bash/zsh 解释器，工作目录为文件所在目录，运行结束后显示退出码并保留交互式 shell 窗口）；在 Linux 上依次尝试 `gnome-terminal`、`konsole`、`xfce4-terminal`、`x-terminal-emulator`、`kitty`、`alacritty`、`xterm`，需要图形桌面环境。非 shell 文件不显示该按钮；Windows 上按钮禁用并注明当前系统；编辑模式下按钮禁用，需先保存并退出编辑。
- **Git 改动视图**：侧栏「Git 改动」标签列出已修改、已暂存、未跟踪文件及状态徽标；点击文件查看 unified diff（带新增/删除行号与 `+N −M` 统计），支持工作区/暂存区切换与未跟踪文件合成 diff；可把 diff 交给 AI「解释改动」「审查改动」「生成测试」，或「在文件中打开」。非 Git 仓库或缺少 `git` 时自动降级并提示。
- **AI 助手与持久化**：对当前文件、选中代码行、本地修改对比或 Git diff 执行解释/审查/生成测试或自由提问；选中代码行可作为行号范围与代码片段引用发送给宿主会话的 Agent，支持流式回复、停止、新对话、打开会话，并渲染工具调用授权卡片与问卷卡片。AI 会话（会话 ID 与消息记录）保存在插件自有数据目录，刷新或重新打开后自动恢复。
- **AI 建议交给 Agent 执行**：AI 回复下方提供「交给 Agent 执行」，由宿主 Agent 按该建议修改当前文件；执行前记录目标文件快照，执行后自动读取新内容并展示行级修改对比（`Agent 执行后的修改`），可随时返回文件并刷新 Git 状态。
- **编码与大文件**：文本解码支持 UTF-8、GB18030（中文 Windows 的 `.bat`/`.cmd` 等旧编码文本常用）以及带 BOM 的 UTF-16，批处理脚本可正常按文本显示并提供语法高亮。二进制文件显示占位提示，超过 256 KB 或 4,000 行的文件会截断并给出提示，单个目录最多列出 5,000 项。
- 跟随宿主明暗主题与界面语言，窄窗口自适应布局。

## 安装与打开

- **从插件市场安装**（上架后）：安装并启用 **MiniMax-ide-tree**，然后在轻应用页面的已安装卡片、会话右侧面板的 `+` 入口，或输入框 `@` 引用中打开。
- **手动安装**：将整个插件目录（包含隐藏的 `.minimax-plugin` 目录）复制到 MiniMax Code 数据目录的 `plugins/minimax-ide-tree/`（默认 `~/.minimax/plugins/minimax-ide-tree/`）。重启 MiniMax Code，确认插件已启用后按上方方式打开。
- **从目录或 ZIP 安装**：把包目录或 ZIP 交给 Agent，按成品 Mini App 包流程发布即可。

页面打开后会自动使用当前会话的项目目录。若当前会话没有项目目录，或未授权读取会话信息，可在页面中手动输入目录的绝对路径进行浏览；手动选择目录需要先在顶部「权限设置」中开启「允许打开任意目录」（默认关闭）。

## 权限

- `session: read` —— 仅用于读取当前会话的项目目录路径。页面首次加载时宿主会询问一次，可在插件详情中逐项开启或关闭。
- `agent: run` —— 用于 AI 助手通过宿主 Agent API 发起对话轮次，以及「交给 Agent 执行」触发宿主 Agent 修改文件。首次点击 AI 操作时宿主会询问授权，可在插件详情中逐项开启或关闭；宿主 Agent 的读取、修改或命令调用仍由宿主按次授权。
- 关闭 `session: read` 时仍可使用：在顶部「权限设置」中开启「允许打开任意目录」后，在页面中手动输入目录路径即可。关闭 `agent: run` 时文件浏览、搜索与（开启写入后）编辑仍可使用，仅 AI 助手与「交给 Agent 执行」不可用。

## 本地操作开关

非只读的本机操作默认全部关闭。页面顶部的「权限设置」对话框提供三个开关；切换后会保存到插件自有数据目录下的 `preferences.json`，并由 Node 服务在对应路由上强制校验（关闭时返回 HTTP 403）：

- **允许写入项目文件**（`allowFileWrites`，默认关闭）：开启后「编辑」按钮与 `POST /api/file` 才可用。关闭时 `POST /api/file` 返回 403 `writes_disabled`，不会修改任何项目文件。
- **允许运行本地脚本**（`allowScriptExecution`，默认关闭）：开启后「运行BAT」「运行Shell脚本」与 `POST /api/run-bat`、`POST /api/run-shell` 才可用。关闭时这两个路由均返回 403 `script_execution_disabled`，不会启动任何进程或终端。
- **允许打开任意目录**（`allowCustomRoot`，默认关闭）：开启后才允许通过 `POST /api/root` 选择当前会话项目目录以外的目录。关闭时只接受当前会话的项目目录：服务端通过宿主会话 API（`session: read`）读取该会话的 `workspaceDir` 并校验路径一致；其他路径或未通过校验的请求返回 403 `custom_root_disabled`。

三个开关全部关闭（默认状态）时应用为只读模式：只浏览、搜索、预览图片与沙箱 HTML、查看当前会话项目目录的只读 Git diff，不写入项目文件也不启动本机进程。所有 `/api/*` 路由还会拒绝非回环的 `Host` 头与跨源 `Origin` 头，返回 403 `forbidden_origin`。

## 测试环境

- MiniMax Code 3.1.27 桌面端，macOS（Apple silicon）。
- 要求 MiniMax Code 3.1.20 及以上版本（`miniapp/miniapp.json` 中的 `engines.mcode`）。
- 客户端验收覆盖（1.2.3–1.2.5；从 1.2.5 起，写入与脚本功能需先开启对应开关）：自动加载当前项目目录树、嵌套目录展开与折叠、点击文件显示高亮内容与行号、二进制文件占位、隐藏文件开关、刷新后状态恢复、全局搜索与点击命中定位行、符号大纲定位与 import 跳转、GBK 编码的 `.bat` 文件显示、图片预览、Git 状态与工作区/暂存区/未跟踪 diff、直接编辑与 `Ctrl/⌘+S` 保存、外部修改冲突保留草稿、AI 会话刷新后恢复、「交给 Agent 执行」后自动展示修改对比、`.bat` 文件显示「运行BAT」按钮且非 Windows 下禁用并提示、shell 脚本显示「运行Shell脚本」按钮且非 shell 文件不显示、HTML 文件顶部显示「预览HTML」按钮并可在沙箱中渲染页面与相对资源，以及浏览器 console 与网络日志无错误、无失败请求。Windows 上调用 `cmd.exe` 实际运行 BAT 的行为需在 Windows 宿主上验证；Linux 下终端模拟器启动需在对应桌面环境验证。1.2.5 的默认关闭「权限设置」对话框已在同一客户端验证（三个开关默认关闭，开启「允许写入项目文件」前「编辑」禁用、开启后可用、关闭后再次禁用），服务端 403 行为由 `node --test tests/server.test.mjs` 覆盖（默认只读模式下文件写入、脚本执行与自定义目录切换均返回 HTTP 403；开启写入开关后保存成功）。

## 数据与访问

- **读取的文件**：仅所选项目目录内的目录列表与文件内容。读取范围被限制在所选根目录内（解析并校验真实路径不越界），单文件读取上限 256 KB、4,000 行，单目录上限 5,000 项；图片预览同样校验路径不越界，仅读取受支持图片格式且单张不超过 20 MB。HTML 预览通过本地只读路由 `/preview/…` 由主页面读取页面及同目录相对资源并内联到沙箱 `srcdoc`（按扩展名返回受限 MIME 类型，单文件上限 20 MB，内联资源总数上限 200 个、总大小上限 25 MB），仅接受项目根目录内路径。全局搜索同样只在所选根目录内遍历（不跟随符号链接，跳过依赖与构建目录，单文件内容搜索上限 512 KB，并限制扫描文件数与总字节数）。
- **写入的文件**：
  - 项目文件（需手动开启，默认关闭）：仅在「权限设置」中开启「允许写入项目文件」后，且用户在编辑器中主动点击保存（或触发保存快捷键）时，才写入当前打开的文件。保存前校验路径不越界、文件为 UTF-8 未截断文本，以 sha256 `contentHash` 做乐观锁（冲突时返回 409 并保留草稿，不覆盖外部修改）；采用「临时文件 + rename」原子写入，保留 UTF-8 BOM、CRLF 行尾与文件权限。本应用不会自行修改项目中的其他文件。
  - 插件自有状态：Mini App 自有数据目录（`context.dataDir`）下的 `state.json`（选中的项目目录、展开目录、选中文件、隐藏文件开关）、`ai-state.json`（AI 会话 ID 与有界消息记录，最多保留 200 条、单条 20,000 字符）与 `preferences.json`（三个本地操作开关，默认全部关闭），均采用原子写入。不会修改或删除项目目录中的其他内容。
- **网络**：无。应用不发起任何对外网络请求，不访问外部主机，不上报遥测，所有数据都保存在本机。
- **进程**：MiniMax Code 启动的包内 Node 服务（`miniapp/node/server.mjs`）；查看 Git 改动或 diff 时以只读方式调用本机 `git`（`git status`、`git diff`、`git ls-files` 等只读子命令），通过 `execFile` 直接传参、不经过 shell、不使用 `--` 之外的路径拼接，并限制输出大小。本地脚本执行默认关闭（见[本地操作开关](#本地操作开关)）；「允许运行本地脚本」未开启时，`POST /api/run-bat` 与 `POST /api/run-shell` 返回 HTTP 403 `script_execution_disabled`，不会启动任何进程或终端。开启后，在 Windows 上，仅当用户点击 `.bat` 文件工具条中的「运行BAT」按钮时，才通过 `cmd.exe` 在新控制台窗口启动运行该文件（工作目录为文件所在目录）；在 macOS 上，点击 `.sh`/`.bash`/`.zsh` 文件的「运行Shell脚本」按钮时，会在系统临时目录生成一个一次性 `.command` 包装脚本（约 5 分钟后清理），并通过系统 Terminal 在新窗口运行；在 Linux 上则尝试 `gnome-terminal`、`konsole`、`xfce4-terminal`、`x-terminal-emulator`、`kitty`、`alacritty`、`xterm` 等已安装的终端模拟器（需要图形桌面环境）。脚本均以当前用户权限执行，请只运行可信的脚本。本应用不会自动运行任何脚本，也不会在不支持的系统上执行对应脚本。非 Git 仓库或缺少 `git` 时自动降级。
- **Agent 访问**：仅在用户点击 AI 操作、发送问题或点击「交给 Agent 执行」时，通过宿主 `window.miniapp.agent` API 在当前会话的 Agent 上发起一轮对话。提示词会附带项目根目录、文件相对路径以及（如有）选中行范围和代码片段或 diff 摘要。「交给 Agent 执行」只是把修改要求交给宿主 Agent，由宿主 Agent 按自身授权流程修改文件，本应用不直接应用 AI 补丁；修改后本应用仅重新读取目标文件并展示本地对比。本应用自身不调用外部模型 API，不保存任何密钥，也不读取会话消息内容（仅使用 `window.miniapp.session.get()` 返回的 `workspaceDir`）。
- **HTML 预览隔离**：预览内容由主页面通过只读 `/preview/` 路由抓取并内联本地资源后，以 `srcdoc` 交给 `sandbox="allow-scripts allow-modals allow-popups"`（不含 `allow-same-origin`）的 `iframe` 渲染，运行在不透明源（opaque origin）中，不能读取或修改编辑器页面 DOM、存储或调用 `/api/*`。内联文档注入 CSP，禁止脚本发起的网络请求（`connect-src 'none'`，即 `fetch`/XHR/WebSocket 等）与表单提交（`form-action 'none'`），并禁止 `<object>` 嵌入；页面显式引用的 http/https 外部资源（如 CDN 脚本、图片、字体、外部 iframe）仍可加载，请只预览可信的 HTML 文件。
- **设备访问**：不使用麦克风、摄像头、系统通知或宿主导航读取。
- **状态位置**：由 MiniMax Code 管理的插件自有数据目录，而非项目目录；删除 `state.json` / `ai-state.json` / `preferences.json` 可重置记住的视图状态、AI 会话与本地操作开关（所有开关恢复为关闭）。

## 包目录结构

```text
minimax-ide-tree/
├── .minimax-plugin/
│   └── plugin.json        # 插件清单（名称、版本、图标、元数据）
├── package.json           # Mini App 声明入口（mcode.miniApp）
├── icon.png
├── README.md
├── README.zh-CN.md
├── LICENSE
├── miniapp/
│   ├── miniapp.json       # Mini App 声明（页面入口、权限、兼容版本）
│   ├── client/            # 页面载荷：index.html、app.css、app.js
│   └── node/              # Node 运行时载荷：server.mjs
└── tests/
    └── server.test.mjs    # 默认只读模式检查（写入/脚本执行返回 HTTP 403）
```

插件包不依赖任何第三方运行时库，仅使用 Node 内置模块与浏览器 API。

## 许可证

MIT —— 见 [LICENSE](LICENSE)。
