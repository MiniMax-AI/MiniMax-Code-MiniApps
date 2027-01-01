# MiniMax Mail

本地优先的多账户 AI 邮件客户端，以 MiniMax Code Mini App 的形式运行。邮箱账号与邮件保存在本地加密存储中，支持 IMAP/POP3 收信、SMTP 发信，并可在邮件正文右键调用 AI：总结、逐句对照翻译、提取待办、生成回复草稿或自定义提问。

[English](README.md) | 简体中文

## 界面截图

全部截图与 GIF 均使用内置演示邮箱数据；侧边栏中仅有的一个真实账户地址已做模糊处理。

![主界面：左侧账户与文件夹、中间邮件列表、右侧阅读区与附件](docs/screenshots/inbox.png)

*主界面：账户与文件夹、邮件列表、阅读区。*

![动画演示：在正文右键打开菜单，翻译加载时已先显示原文，随后英文原文与中文译文左右逐句对照](docs/screenshots/translation-demo.gif)

*右键翻译：点击后先显示原文，翻译完成后逐句左右对照，面板自动定位到阅读区顶部。*

![翻译结果：英文原文与中文译文两栏逐句对齐](docs/screenshots/translation.png)

*翻译完成后的双栏对照面板。*

## 功能

- **多邮箱账户**：可添加任意多个邮箱账户，内置 QQ、163、Gmail、Outlook 等常见服务商预设（自动填充主机、端口与加密方式），可单独测试连接、读取文件夹。
- **IMAP / POP3 / SMTP**：IMAP 支持中文文件夹名 UTF-7 处理、UID 增量同步，以及按批翻页加载更早的历史邮件（每批 30 封，不在超大邮箱上执行 `UID SEARCH ALL`）；POP3 保留已取 UIDL，可分页拉取更早的邮件；SMTP 支持 SSL/STARTTLS/明文与 AUTH PLAIN/LOGIN。
- **阅读与操作**：三栏布局、纯文本 / 消毒后的 HTML 原文切换、附件下载、星标、未读、删除（移至回收站）、回复、转发、写信、草稿、附件（单附件 20MB / 总量 28MB）。
- **正文右键 AI 菜单**：总结邮件、翻译为中文 / 英文、提取待办、生成回复草稿、自定义提问；先选中文字则只分析选中片段。
- **逐句对照翻译面板**：原文与译文左右双栏逐段对齐（后端按 `segments` 顺序翻译并返回等长数组）；点击翻译后左侧立即显示原文、右侧显示“翻译中…”，自动去除主题、发件人、收件人、时间等邮件头；面板自动滚动到阅读区顶部并适配可视高度，内容在内部滚动。
- **默认使用宿主 AI，可选自定义 AI**：默认通过 `permissions.agent: ["run"]` 使用 MiniMax Code 宿主 AI（使用当前登录账号的模型与额度）；也可在「设置 → AI 设置」配置 OpenAI Chat Completions 兼容接口。AI 检索会把自然语言问题解析为关键词、发件人与日期范围后检索本地邮件。
- **本地全文检索**：支持 `from:`、`subject:`、`is:unread`、`is:flagged`、`has:attachment`、`after:`、`before:`。
- **MCP 工具**：在 `/mcp/mail` 暴露 `list_accounts`、`search_mail`、`read_mail`、`sync_mail`、`send_mail`、`mark_mail`、`ai_summarize_mail`、`ai_translate_mail`、`ai_search_mail`。
- **演示数据**：一键加载 / 清除演示邮箱与合成邮件，便于离线体验；演示账户只读（禁止同步与发信）。

## 环境要求

- **MiniMax Code 3.1.20 或更高版本**（清单声明了 `permissions`，从 3.1.20 开始支持）。已在 Windows 10.0.26300 x64 的 3.1.31.268 上测试，见 [Tested environment](#tested-environment)。
- **Windows x64**：包内附带原生 Rust 后端 `miniapp/node/bin/minimax-mail.exe`；未附带 macOS/Linux 后端二进制，安装无需构建步骤。
- 支持 IMAP/POP3/SMTP 并使用授权码或应用专用密码的邮箱；不支持 OAuth2。
- 界面为简体中文。

## 安装与打开

将插件包目录（包含隐藏目录 `.minimax-plugin/`、`package.json`、`miniapp/` 与 `icon.png`）复制到 MiniMax Code 插件目录，或通过插件市场 / 本地安装导入。重启 MiniMax Code 后，在插件列表打开 **MiniMax Mail**，或直接让 Agent 打开（例如“打开 MiniMax Mail 查看我的邮件”）。

1. **添加邮箱**：点击 **＋ 添加** 或 **⚙ 设置 → 邮箱账户 → ＋ 新建账户**，选择服务商预设（或手动填写 IMAP/POP3/SMTP），填写邮箱地址与授权码，保存后可「测试连接」「读取文件夹」。请先在邮箱网页端开启 IMAP/SMTP（或 POP3/SMTP）服务。
2. **同步与历史邮件**：选中真实账户后点击 **⟳ 刷新** 同步最新一批；点击邮件列表底部的 **加载更早的历史邮件（每批 30 封）**，每次从服务器再取 30 封更早邮件并追加到列表；本地已缓存但未显示的邮件通过 **加载更多邮件** 分批展示。
3. **AI 设置**：打开 **⚙ 设置 → AI 设置**，默认来源为 **自动（优先使用 MiniMax Code 宿主 AI）**，无需 API Key；宿主在插件详情中控制 `agent:run` 权限开关。也可选择 **自定义 OpenAI 兼容接口**，填写接口地址（写到 `/v1`，系统自动拼接 `/chat/completions`）、模型、默认输出语言与 API Key，并点击 **测试 AI 连接**。
4. **右键 AI**：在阅读区正文中右键，选择总结邮件 / 翻译为中文 / 翻译为英文 / 提取待办 / 生成回复草稿 / 自定义提问。翻译时先显示原文，再与译文逐句对齐。
5. **AI 检索**：在顶部搜索框输入自然语言问题（例如“上周财务发的关于发票的未读邮件”），点击 **✦ AI 检索**。

## Tested environment

- **MiniMax Code 3.1.31.268，Windows 10.0.26300 (x64)**：通过宿主完成 `publish → inspect → open`；验证了初始空态、加载/清除演示数据、打开邮件、正文右键 AI 菜单、右键翻译（立即显示原文、等长数组逐句对齐且首行位置一致、面板定位到阅读区顶部且完整可见、内容内部滚动）、AI 总结、AI 检索、本地搜索过滤、写信弹窗以及刷新后数据持久化；浏览器控制台无错误/警告，无失败或 4xx/5xx 网络请求。
- **Rust 后端单元测试**：11/11 通过（AES-256-GCM 往返与防篡改、存储、搜索语法、MIME 解析、HTML 消毒、POP3/SMTP 回环）；release 自检确认 PE 导入表正常并输出 `MINIMAX_MAIL_READY`。
- **Node 代理冒烟测试**：静态资源、bootstrap、演示数据增删、邮件列表/详情与 `remote=1`、本地搜索、已读/星标、AI 设置读写（密钥不回显）、草稿增删、MCP `initialize` / `tools/list` / `tools/call`、`dispose()` 远小于 2 秒。
- **邮箱历史邮件翻页**：真实 139 IMAP 邮箱实测，本地邮件数按 30 封一批从 32 累积到 62、92、126，无重复、无遗漏、无崩溃。
- **真实网易 163 邮箱**：POP3 连接测试与 `INBOX` 同步成功（服务器共 265 封，分批拉取无重复），正文读取正常；SMTP 发信后经 POP3 成功收取。该账号服务器拒绝 IMAP 登录（未开启 IMAP 服务），因此公网 IMAP 收信未验证。
- **宿主 AI 路径**：使用当前宿主模型验证了 AI 连接测试、右键总结与 AI 检索。

未验证：

- macOS / Linux 宿主（附带的后端二进制仅支持 Windows x64）。
- 自定义 OpenAI 兼容接口与真实第三方服务的联调（测试机未配置第三方 API Key）；设置表单与错误处理已实现。
- 开启 IMAP 的公网服务器实测（测试的 163 账号仅开启了 POP3/SMTP）。

## Data & access

### 读写文件

所有持久化状态都位于插件自己的数据目录（`context.dataDir`，由宿主提供）；其位置视为不透明，不向目录外写入任何文件。

| `context.dataDir` 下的路径 | 内容 |
| --- | --- |
| `mail-backend/mail.redb` | 本地 redb 数据库，包含 accounts、settings、messages、attachments、sync_state、drafts 表。邮箱授权码/密码与可选的自定义 AI API Key 以 AES-256-GCM 加密存储；邮件正文、头部与附件缓存也存放在该数据库中。 |
| `mail-backend/master.key` | 32 字节随机密钥，用于上述凭据的 AES-256-GCM 加密。它与数据库位于同一目录，没有主密码：能读取数据目录即可解密凭据，请将数据目录视为敏感数据。 |
| `runtime-lifecycle.log` | 轻量生命周期日志（启动、dispose、后端意外退出，记录 PID、端口与少量错误尾部；超过 256 KiB 截断），不含凭据或邮件内容。 |

Node 入口在启动时读取包内 `miniapp/client/index.html`、`app.css`、`app.js` 到内存，并从 `.minimax-plugin/plugin.json` 或 `package.json` 读取版本号。后端二进制定位顺序为：`MINIMAX_MAIL_BACKEND_BIN` 环境变量（若设置）、包内 `miniapp/node/bin/minimax-mail.exe`、`~/.minimax/bin/minimax-mail.exe`；本包仅附带包内二进制。后端只在 `context.dataDir/mail-backend` 下打开数据库与密钥文件。

### 网络

- 本地后端会向**你配置的邮件服务器**发起出站连接（IMAP/POP3/SMTP 主机与端口，按配置使用 TLS），用于测试连接、读取文件夹、同步/获取邮件与附件、发送邮件；仅在你的操作（刷新、加载更早邮件、打开/刷新邮件、下载附件、发信）时发起。
- HTML 邮件默认屏蔽远程图片；点击 **显示远程图片** 后，由后端为该视图代理获取远程图片。
- 若配置了自定义 OpenAI 兼容接口，后端向所配置的接口地址发送 HTTPS 请求（`/chat/completions`）。默认宿主 AI 路径不直接请求模型 API：Node 入口调用 `context.agent.run`，由宿主完成模型请求。
- 页面只向 `context.listen` 上的 Node 监听器发起同源请求（`/api/*`、`/mcp/mail`）；静态资源由包内本地提供，无 CDN、遥测、统计或更新检查。
- Node 入口与后端仅通过回环地址通信：后端监听 `127.0.0.1` 随机端口并校验每次运行生成的随机 `x-mail-token`；宿主 AI 桥接监听 `127.0.0.1` 随机端口并使用随机 secret，均不持久化。

### 进程

- Node 入口启动一个子进程：包内 `miniapp/node/bin/minimax-mail.exe` 后端，传入 `MINIMAX_MAIL_DATA_DIR`、`MINIMAX_MAIL_HOST=127.0.0.1`、`MINIMAX_MAIL_PORT=0`、`MINIMAX_MAIL_TOKEN`，以及宿主提供时的 AI 桥接地址与 secret。后端意外退出时，Node 入口会在同一数据目录上重新拉起。不启动 shell 或其他外部程序；`dispose()` 会关闭 HTTP 服务、连接与后端子进程。

### Agent、会话、工具与设备

- **Agent 任务**：声明 `permissions.agent: ["run"]`。只有在你触发 AI 操作（右键总结/翻译/待办/回复/自定义提问、AI 检索，或下述 AI 类 MCP 工具）时，Node 入口才调用 `context.agent.run({ text })`，把相关的邮件内容或检索请求合并为一段提示发送，并返回文本与模型标识；插件不记录提示词与响应。宿主在插件详情中控制 `agent:run` 权限开关；`PERMISSION_DENIED` / `APPROVAL_REQUIRED` 等错误会提示用户，应用继续运行。
- **读取会话**：无。未声明 `permissions.session`，不列出或读取任何对话。
- **工具、Connector 与 MCP**：不调用 `permissions.tool` / `permissions.connector`，也不使用外部 Connector。本包**对外暴露自己的 MCP 服务** `minimax-mail`（`servers.mcp.json` 中为占位 URL，由 `miniapp/miniapp.json` 的 `mcpEndpoints` 在 Mini App 运行时挂载到 `/mcp/mail`）。其工具 `list_accounts`、`search_mail`、`read_mail`、`sync_mail`、`send_mail`、`mark_mail`、`ai_summarize_mail`、`ai_translate_mail`、`ai_search_mail` 可读取、同步、发送你配置的邮箱邮件并调用宿主 AI；端点挂载后宿主 Agent 可调用这些工具。
- **麦克风、摄像头、系统通知**：无。未声明 `permissions.device`，不使用 `getUserMedia` 或 `new Notification`。
- **当前宿主页面导航**：不读取，未声明 `permissions.host`。
- **文件扩展名**：无，未注册 `fileHandlers`。
- **浏览器存储与剪贴板**：`localStorage` 键 `minimax-mail-eyecare-v1` 仅保存护眼模式显示开关，不含凭据；结果面板的“复制结果”按钮使用 `navigator.clipboard.writeText` 复制 AI 生成文本，不读取剪贴板。

### 局限

- **仅支持 Windows x64**：包内仅附带原生后端二进制，不包含 Rust 源码或构建脚本。
- **公网 IMAP 收信未验证**（测试的 163 账号未开启 IMAP）；POP3/SMTP 与 139 IMAP 历史邮件翻页已验证。
- **自定义 AI 接口未与真实第三方联调**；默认宿主 AI 路径已验证。
- **MCP 服务依赖 Mini App 运行时**：`servers.mcp.json` 为占位 URL，宿主通过 `mcpEndpoints` 将 `/mcp/mail` 指向运行中的实例；脱离宿主直接启动 `server.mjs` 不可用。
- **单机单用户本地存储**，无多设备同步，不支持 OAuth2（仅授权码/应用专用密码）。
- 附件上限为单附件 20 MB / 总量 28 MB；本地搜索仅覆盖已同步到本地的邮件。

## License

[MIT](./LICENSE)
