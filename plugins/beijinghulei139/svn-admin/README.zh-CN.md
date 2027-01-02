# Minimax-code-SVN仓库远程管理面板（`svn-admin`）

一个只读的 Mini App 看板，用于查看由 `svnserve` 提供服务的 Subversion 服务器。Node 服务通过 SSH 只读采集数据，展示仓库总览（`svn://` 地址、最新版本、最近提交作者/时间、占用大小）、磁盘与各仓库容量（附本地采样历史），以及按时间范围和仓库统计的提交活跃度（趋势、作者分布、最近提交）。页面内置 14 套护眼主题，包含深色与浅色方案。

## 使用要求

- 仓库位于服务器 `/data/svncode` 目录下（每个仓库一个目录），由 `svnserve` 在 3690 端口提供服务。
- 需要一个可用密码登录的 SSH 账号，且能读取 `/data/svncode` 并执行 `svnlook`、`svn log`、`du`、`df`、`ps`、`ss`（或 `netstat`）。
- 当前版本（M1）为只读模式，不会修改仓库或服务器配置。

## 安装与打开

将整个目录（包含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 插件目录下并命名为 `svn-admin/`（默认 `~/.minimax/plugins/svn-admin/`）。重启 MiniMax Code 后让 Agent 打开“Minimax-code-SVN仓库远程管理面板”，或通过 `miniapp` 工具发布。首次打开时填写 SSH 主机、端口、用户名和密码。首次连接未知主机时会在认证前中止并显示 SHA-256 主机指纹，确认后才会发送密码。

## 测试环境

- MiniMax Code 0.8.8 桌面版，Windows 10（10.0.26300 x64）。
- MiniMax Code 3.1.31 桌面版，macOS 27.3.1，Node 24.15.0：在浏览器中通过本地模拟 SSH 服务器验证了插件与页面改名、首次连接主机指纹提示（`SHA256:<base64>` 格式，与 `ssh-keygen -lf` 一致）、连接表单草稿回填与密码沿用，以及 16px 卡片间距；`npm run check` 通过。
- 已执行 `miniapp publish`、`miniapp inspect`、`miniapp open`。浏览器验收覆盖：
  - 通过真实 SSH 读取一台 CentOS 7 / Subversion 1.7.14 服务器（`/data/svncode` 下 11 个仓库）：仓库数量、版本号、各仓库大小、磁盘使用率与 svnserve 运行状态正常显示；
  - 30 天与 90 天提交活跃统计、仓库筛选，以及所选仓库在范围内无提交时的空状态；
  - 仓库名筛选（命中列表与无匹配空状态）；
  - 深色与浅色主题切换、刷新后主题与视图状态恢复、最近提交列表从 15 条展开到 40 条；
  - 控制台无报错，页面 API 请求全部返回 200。
- 未验证：除 CentOS 7 / Subversion 1.7.14 以外的 SSH 服务器；写入类操作（不属于本次只读版本）。

## 数据与访问

- 读取的文件：自身的 `miniapp/client/index.html`、`app.css`、`app.js` 以及 `miniapp/node/` 下的内嵌 Node 模块。
- 写入的文件：仅写入 `context.dataDir` 内的 `config.json`（主机、端口、用户名、SSH 主机指纹、AES-256-GCM 加密后的密码）、`draft.json`（最近一次提交的主机、端口、用户名与 AES-256-GCM 加密后的密码，连接失败也会保存，供下次进入时回填表单并沿用密码）、`secret.key`（本机生成的 256 位密钥）和 `capacity-history.json`（最多 180 条容量采样）。页面在 `localStorage` 中保存视图偏好（主题、时间范围、仓库筛选、搜索词）。
- 网络：仅向用户填写的主机和端口发起 SSH 连接。通过 SSH 只执行只读命令：`svnlook youngest/date/author`、对 `file:///data/svncode/<repo>` 执行 `svn log --xml`、`du -sb`、`df -Pk`、`ps -ef`、`ss`/`netstat`。自身 HTTP 服务只监听 `context.listen`。不访问其他网络主机，不加载 CDN、远程字体或远程图片。
- 进程：不启动子进程；SSH 通过内嵌的 `ssh2` 2.0.0（MIT）在 Node 进程内运行，其依赖 `asn1`、`bcrypt-pbkdf`、`safer-buffer`、`tweetnacl` 一并放在 `miniapp/node/vendor/` 下，并保留各自的许可证文件。
- Agent 调用：无。读取会话：无。调用工具/Connector：无。麦克风、摄像头、通知：无。读取 Host 导航：无。处理的文件扩展名：无。
- 机密信息：密码与密钥不会进入页面、日志或 API 响应，只返回 `hasPassword`。下次进入时连接表单会自动回填已保存的主机、端口和用户名；已保存密码时密码框显示掩码占位（`••••••••`），留空即沿用已保存的密码。

## 安全说明

- 未知主机密钥会在用户认证前被拒绝，密码不会发送到未验证的主机；确认后的指纹会被保存并在之后每次连接时校验。
- 请求参数均经过校验，远程命令中使用的仓库名仅限 `/data/svncode` 下发现的仓库名。

## 许可证

[MIT](./LICENSE)
