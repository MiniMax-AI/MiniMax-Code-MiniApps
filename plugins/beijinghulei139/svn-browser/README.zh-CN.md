# SVN 仓库浏览器

在 MiniMax Code 内只读浏览远程 Subversion 仓库：输入仓库地址、用户名和密码，即可查看目录结构和文件内容，无需检出工作副本。

[English](README.md) | 简体中文

## 功能

- **连接表单** — 填写仓库地址、用户名和密码，内网自签名 HTTPS 服务器可勾选「忽略 HTTPS 证书错误」。公开仓库可留空用户名和密码。支持 `http`、`https`、`svn`、`svn+ssh` 和 `file` 地址。
- **目录浏览** — 顶部显示仓库根、连接地址与最新版本号（`HEAD rNNN`）。目录排在文件前，列出大小、最后修改时间和作者；点击文件夹进入，用面包屑或「上一级」返回。
- **文件预览** — 点击文件读取 `HEAD` 版本内容。文本在等宽视图中显示，优先按 UTF-8 解码，失败时回退 GB18030，旧的中文编码文件也能正常显示。常见图片（`.png`、`.jpg`、`.jpeg`、`.gif`、`.webp`、`.bmp`、`.ico`）在 2 MB 内直接预览；超过 4 MB 的文件会截断并提示；二进制文件只显示大小。
- **最近提交** — 面板下方列出当前路径最近 20 条提交，包含版本号、作者、时间和提交说明。
- **可读的错误提示** — 认证失败、无法连接、证书不受信任、路径不存在、无权访问（403）等会转换为简短中文提示，而不是原始 svn 输出。
- **主题与布局** — 跟随系统亮/暗色；宽度小于 960 px 时两栏合并为一栏。
- **凭据只留在内存中** — 密码经本机回环页面路由传给 Node 运行时，再通过标准输入（`--password-from-stdin`）配合 `--no-auth-cache` 传给 `svn`，不写入磁盘、不写日志、不回显。仅仓库地址、用户名和证书勾选状态保存在页面 `localStorage`。

界面为简体中文。应用是只读的，不会提交、更新或修改仓库。

## 环境要求

- MiniMax Code **3.1.2 或更高版本**（清单声明了 `surface.window`）。
- 本机 `svn` 命令行客户端 **1.10 或更高版本**（`--password-from-stdin` 从 1.10 开始提供）。macOS 可用 `brew install subversion` 安装；Windows 需安装 Subversion 或带命令行工具的 TortoiseSVN。运行时会依次查找 `PATH` 中的 `svn`、`/opt/homebrew/bin/svn`、`/usr/local/bin/svn`、`/usr/bin/svn` 以及 TortoiseSVN/Subversion 默认安装路径；也可用环境变量 `SVN_BINARY` 指定可执行文件。
- 无其他依赖：Node 入口只使用 Node.js 内置模块（`node:http`、`node:child_process`、`node:fs`）。

## 安装与使用

1. 在 MiniMax Code 中安装插件包（本地安装或社区插件列表），然后从插件列表打开 **SVN 仓库浏览器**，或对 Agent 说“打开 SVN 仓库浏览器”。
2. 填写仓库地址、用户名和密码，点击「连接仓库」。成功后工作区显示仓库根和 `HEAD` 版本号。
3. 点击目录进入，点击文件预览；「刷新」重新读取当前目录，「切换仓库」回到连接表单。
4. 密码不落盘，重新打开或重启 Mini App 后需要再输入一次密码，地址和用户名会自动带出。

包内已包含可直接运行的 `miniapp/` 文件，安装和运行不需要构建步骤。

## Tested environment

- **MiniMax Code 3.1.30，macOS 27.3.1（arm64）**，Subversion 1.14.5（`/opt/homebrew/bin/svn`）。
- **页面验收**：连接表单正常渲染；连接公网 HTTPS 仓库（`https://svn.apache.org/repos/asf/abdera/java`，`HEAD r1942898`）后能列出目录、进入子目录、在文件预览中查看 `README` 文本、显示 20 条提交记录，路径不存在时提示“该路径在仓库中不存在”；检查了暗色与亮色主题；在页面中成功连接了需要用户名和密码认证的真实仓库。
- **自动化接口验证**（`node dev/verify.mjs`，18/18 通过）：用 `svnadmin` 创建的本地 `file://` 夹具（列表、中文文件名、文本内容、历史）；本地需要密码认证的 `svnserve` 仓库（正确凭据、错误密码返回 `AUTH_FAILED`、匿名访问返回 `AUTH_FAILED`）；公网 HTTPS 仓库；以及路径穿越（`..`）、不支持的协议和非法版本号的拒绝。
- **未验证**：完全没有 `svn` 可执行文件时的报错分支；使用客户端证书的仓库；小于 720 px 的单栏布局只做了 CSS 静态检查，未在窄窗口实测；图片和二进制文件未在真实仓库中验证；`file://` 地址已验证，但 `svn+ssh` 地址未验证。

## Data & access

- **启动的进程**：本机 `svn` 可执行文件，用于 `info --xml`、`list --xml`、`cat` 和 `log --xml`，始终带 `--non-interactive --no-auth-cache`。密码（如有）通过子进程标准输入传入，不会出现在命令行参数中。每次调用 30 秒超时；关闭时会结束仍在运行的子进程。
- **网络**：只访问用户输入的仓库地址所指向的 Subversion 服务器（以及 Subversion 自身为该地址解析的地址，例如重定向目标）。`svn` 还会读取本机 Subversion 配置（macOS/Linux 为 `~/.subversion`，Windows 为 `%APPDATA%\Subversion`）；插件不向其写入任何内容，并对其自身调用禁用凭据缓存。
- **文件读写**：Node 入口只读取自己包内 `miniapp/client` 下的页面文件；不读取用户文件，不向磁盘写文件；不使用 `context.dataDir`。
- **页面存储**：`localStorage` 键 `svn-browser:view.v1` 保存上次的仓库地址、用户名和证书勾选状态；密码和仓库内容只保存在页面内存中。
- **Agent / 会话 / 工具 / 设备**：均未使用。插件不声明也不使用 `permissions`，不运行 Agent 回合，不读取会话，不调用工具或 Connector，不使用麦克风、摄像头或通知，不读取 Host 导航状态。

## 文件

- `.minimax-plugin/plugin.json` — 插件清单（名称 `svn-browser`，分类 `Code`）。
- `package.json` — Mini App 声明。
- `miniapp/miniapp.json` — 负载目录、Node 入口、页面路由 `/dashboard`。
- `miniapp/node/server.mjs` — Node 入口：页面路由与 SVN 只读操作（`/api/test`、`/api/list`、`/api/file`、`/api/log`）。
- `miniapp/client/index.html`、`app.css`、`app.js` — 页面。
- `catalog.json` — 社区目录条目。
