# SVN 仓库浏览器

在 MiniMax Code 内只读浏览远程 Subversion 仓库：输入仓库地址、用户名和密码，即可查看目录结构和文件内容，无需检出工作副本。每次连接成功的仓库都会自动保存在本机，下次点一下即可继续使用。

[English](README.md) | 简体中文

![护眼模式演示：在工作区依次切换 8 种主题——深空黑、云白、星灰、同温层蓝、极光绿、曙光金、霞光橙、银河紫](docs/demo-themes.gif)

| 连接页与已保存的仓库 | 「护眼模式 · 配色」菜单 |
| --- | --- |
| ![云白主题下的连接页：已保存的仓库卡片与连接表单](docs/preview.png) | ![银河紫主题下的「护眼模式 · 配色」菜单，展示 8 种配色选项](docs/themes.png) |

![曙光金主题下的工作区：目录列表、BUILDING 文件预览与最近提交](docs/workspace.png)

## 功能

- **连接表单** — 填写仓库地址、用户名和密码，内网自签名 HTTPS 服务器可勾选「忽略 HTTPS 证书错误」。公开仓库可留空用户名和密码。支持 `http`、`https`、`svn`、`svn+ssh` 和 `file` 地址。
- **已保存的仓库** — 每次连接成功都会自动保存到插件的私有目录 `context.dataDir`（`connections.json`，密码用 AES-256-GCM 加密，密钥在 `secret.key`）。连接页列出已保存的仓库，点击卡片即可直接重新连接，无需再输入密码；点垃圾桶图标后需在 3 秒内再点一次才会删除。同一地址和用户名再次连接会更新原记录而不是新增。页面后续请求只携带 `profileId`，接口从不返回密码或密文。
- **目录浏览** — 顶部显示仓库根、连接地址与最新版本号（`HEAD rNNN`）。目录排在文件前，列出大小、最后修改时间和作者；点击文件夹进入，用面包屑或「上一级」返回。
- **当前目录完整地址与复制按钮** — 目录内容面板中显示从连接地址到当前这一级的完整地址（例如 `svn://host/repos/project/trunk/docs`），右侧复制图标点击后把地址写入剪贴板并提示「已复制目录地址」；每次切换目录都会更新。
- **文件预览** — 点击文件读取 `HEAD` 版本内容。文本在等宽视图中显示，优先按 UTF-8 解码，失败时回退 GB18030，旧的中文编码文件也能正常显示。常见图片（`.png`、`.jpg`、`.jpeg`、`.gif`、`.webp`、`.bmp`、`.ico`）在 2 MB 内直接预览；超过 4 MB 的文件会截断并提示；二进制文件只显示大小。
- **最近提交** — 面板下方列出当前路径最近 20 条提交，包含版本号、作者、时间和提交说明。
- **可读的错误提示** — 认证失败、无法连接、证书不受信任、路径不存在、无权访问（403）等会转换为简短中文提示，而不是原始 svn 输出。
- **主题与布局** — 跟随系统亮/暗色；页面右上角「护眼模式 · 配色」菜单提供 8 种护眼主题：**深空黑**（深色）、**云白**、**星灰**、**同温层蓝**、**极光绿**、**曙光金**、**霞光橙**、**银河紫**。每个选项显示色点与简短说明，选择会保存在 `localStorage` 中，刷新后自动恢复；色值按蔚来车漆颜色名称设计，并非蔚来官方色值。宽度小于 960 px 时两栏合并为一栏。

界面为简体中文。应用是只读的，不会提交、更新或修改仓库。密码经本机回环页面路由传给 Node 运行时，再通过标准输入（`--password-from-stdin`）配合 `--no-auth-cache` 传给 `svn`，不写日志、不回显，也不会出现在 `svn` 命令行参数中。落盘时仅以 AES-256-GCM 密文形式存在于 `connections.json`，密钥在同目录的 `secret.key`（权限 600）；页面只在 `localStorage` 里保留上次的地址、用户名和证书勾选状态。

## 环境要求

- MiniMax Code **3.1.2 或更高版本**（清单声明了 `surface.window`）。
- 本机 `svn` 命令行客户端 **1.10 或更高版本**（`--password-from-stdin` 从 1.10 开始提供）。macOS 可用 `brew install subversion` 安装；Windows 需安装 Subversion 或带命令行工具的 TortoiseSVN。运行时会依次查找 `PATH` 中的 `svn`、`/opt/homebrew/bin/svn`、`/usr/local/bin/svn`、`/usr/bin/svn` 以及 TortoiseSVN/Subversion 默认安装路径；也可用环境变量 `SVN_BINARY` 指定可执行文件。
- 无其他依赖：Node 入口只使用 Node.js 内置模块（`node:http`、`node:child_process`、`node:fs`、`node:crypto`）。

## 安装与使用

1. 在 MiniMax Code 中安装插件包（本地安装或社区插件列表），然后从插件列表打开 **SVN 仓库浏览器**，或对 Agent 说“打开 SVN 仓库浏览器”。
2. 填写仓库地址、用户名和密码，点击「连接仓库」。成功后该仓库会自动出现在「已保存的仓库」中，工作区显示仓库根和 `HEAD` 版本号。
3. 点击目录进入，点击文件预览；用目录面板地址右侧的复制图标复制当前目录地址；「刷新」重新读取当前目录，「切换仓库」回到连接页并显示已保存列表。
4. 下次直接点击已保存的仓库卡片即可重新连接。删除已保存的仓库需在 3 秒内再次点击垃圾桶图标确认。

包内已包含可直接运行的 `miniapp/` 文件，安装和运行不需要构建步骤。

## Tested environment

- **MiniMax Code 3.1.30，macOS 27.3.1（arm64）**，Subversion 1.14.5（`/opt/homebrew/bin/svn`）。
- **页面验收**：连接表单与「已保存的仓库」列表正常渲染；连接公网 HTTPS 仓库（`https://svn.apache.org/repos/asf/abdera/java`，`HEAD r1942898`）后能列出目录、进入子目录、在文件预览中查看 `README` 文本、显示 20 条提交记录，路径不存在时提示“该路径在仓库中不存在”；点击「切换仓库」后仓库出现在已保存列表，点击卡片可重新连接并加载目录和提交历史；垃圾桶按钮第一次点击进入待确认状态、第二次删除；进入 `trunk` 后目录地址更新为 `https://svn.apache.org/repos/asf/abdera/java/trunk`，点击复制图标后图标变成对勾并提示“已复制目录地址”；检查了暗色与亮色主题；在页面中成功连接了需要用户名和密码认证的真实仓库。打开右上角「护眼模式」菜单，依次选择了 8 种蔚来配色主题与「跟随系统」，逐一核对主题属性、背景/卡片/文字计算色值、按钮标签、菜单选中项、提示文字和 `localStorage` 中的值，刷新后能恢复上次选择；检查了工作区表格、选中行、代码预览和提交列表在多种主题下的显示，1280×720 下菜单 9 个选项完整显示无需滚动，并测试了 Esc 关闭菜单和方向键操作。
- **自动化接口验证**（`node dev/verify.mjs`，40/40 通过，含 8 种护眼主题样式、主题名称、菜单挂载点与菜单标题静态检查）：用 `svnadmin` 创建的本地 `file://` 夹具（列表、中文文件名、文本内容、历史）；连接即自动保存、仅凭 `profileId` 读取、重复连接不新增、未知 `profileId` 返回 `PROFILE_NOT_FOUND`、接口响应不含密码或密文；本地需要密码认证的 `svnserve` 仓库（正确凭据、错误密码返回 `AUTH_FAILED`、匿名访问返回 `AUTH_FAILED`、错误密码尝试不覆盖已保存密码）；`connections.json` 不含明文密码且 `secret.key` 权限为 600；公网 HTTPS 仓库；路径穿越（`..`）、不支持的协议和非法版本号的拒绝；以及用同一 `dataDir` 重启 Node 入口后已保存仓库仍在、加密密码仍能解密读取、删除后 `profileId` 失效。
- **未验证**：完全没有 `svn` 可执行文件时的报错分支；使用客户端证书的仓库；`svn+ssh` 地址；图片和二进制文件未在真实仓库中验证；小于 720 px 的单栏布局只做了 CSS 静态检查，未在窄窗口实测；测试浏览器不允许脚本读回剪贴板，因此点击复制后只核对了写入调用、按钮状态和提示文字，未读回剪贴板内容。

## Data & access

- **启动的进程**：本机 `svn` 可执行文件，用于 `info --xml`、`list --xml`、`cat` 和 `log --xml`，始终带 `--non-interactive --no-auth-cache`。密码（如有）通过子进程标准输入传入，不会出现在命令行参数中。每次调用 30 秒超时；关闭时会结束仍在运行的子进程。
- **网络**：只访问用户输入的仓库地址所指向的 Subversion 服务器（以及 Subversion 自身为该地址解析的地址，例如重定向目标）。`svn` 还会读取本机 Subversion 配置（macOS/Linux 为 `~/.subversion`，Windows 为 `%APPDATA%\Subversion`）；插件不向其写入任何内容，并对其自身调用禁用凭据缓存。
- **文件读写**：Node 入口读取自己包内 `miniapp/client` 下的页面文件；读写 `context.dataDir` 下的 `connections.json` 与 `secret.key`（不存在时创建）：`connections.json` 保存已保存仓库的 id、名称、地址、用户名、证书标志、时间和 AES-256-GCM 加密后的密码；`secret.key` 保存 32 字节加密密钥（权限 600）。写入采用临时文件再重命名。不读写其他用户文件。
- **页面存储**：`localStorage` 键 `svn-browser:view.v1` 保存上次的仓库地址、用户名和证书勾选状态，`svn-browser:theme.v1` 保存选择的护眼模式主题 id（跟随系统时移除该键）；已保存仓库与解密后的密码只存在于 Node 进程中，页面拿不到密码，只能看到 `hasPassword` 标记。
- **Agent / 会话 / 工具 / 设备**：均未使用。插件不声明也不使用 `permissions`，不运行 Agent 回合，不读取会话，不调用工具或 Connector，不使用麦克风、摄像头或通知，不读取 Host 导航状态。

## 文件

- `.minimax-plugin/plugin.json` — 插件清单（名称 `svn-browser`，分类 `Code`）。
- `package.json` — Mini App 声明。
- `miniapp/miniapp.json` — 负载目录、Node 入口、页面路由 `/dashboard`。
- `miniapp/node/server.mjs` — Node 入口：页面路由、SVN 只读操作（`/api/test`、`/api/list`、`/api/file`、`/api/log`）、已保存仓库路由（`GET /api/connections`、`POST /api/connections/delete`）以及加密的连接存储。
- `miniapp/client/index.html`、`app.css`、`app.js` — 页面。
- `docs/preview.png`、`docs/workspace.png`、`docs/themes.png`、`docs/demo-themes.gif` — 本 README 使用的截图与主题切换演示（使用公开测试仓库截取）。
- `catalog.json` — 社区目录条目。
