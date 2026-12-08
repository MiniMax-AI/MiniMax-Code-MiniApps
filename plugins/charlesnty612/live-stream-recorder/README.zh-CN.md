# Live Stream Recorder

[English](README.md)

原生 MiniMax Code Mini App，把录制引擎变成桌面式工作台：在聊天客户端里监控多个直播房间、录制并保存弹幕、回看与切片、备份短视频、管理转播任务。

本包**只是客户端/工作台**，不捆绑录制引擎。首次使用时应用会检测本机是否已有引擎；没有则弹窗询问是否下载，你同意后才从本项目自己的 GitHub Release 下载固定版本。没有引擎时页面照常打开并显示 `engine not ready` 状态，不会崩溃。

## 安装与打开

1. 把本目录复制到 MiniMax Code 工作区的 `plugins/` 下（或从插件列表安装打包好的插件），保留隐藏的 `.minimax-plugin/` 与 `miniapp/` 目录。
2. 重启 MiniMax Code 让插件被识别。
3. 对 Agent 说 "Open Live Stream Recorder"，或从插件列表选择。界面在 `/app` 提供。

## 引擎配置

引擎按需安装，不随包分发：

- 首次使用时应用会检测本机是否已有引擎；没有则弹窗询问是否下载。在你选择之前不会发起任何下载。
- 你同意后，应用通过 HTTPS 从本项目的 GitHub Release 下载固定版本 `engine-v1.1.5`，安装前用固定 SHA-256 校验和验证。下载仅提供 Windows x64 版本。
- 设置页的引擎面板显示当前引擎状态，并提供 **下载引擎**（未安装时）、**重新下载**（带二次确认对话框，会先备份现有引擎）、**取消下载**（下载中或校验中）、**重启引擎** 四个按钮。不提供引擎版本列表。
- 该面板中的引擎路径输入框为只读：控制接口拒绝改写可执行路径，会静默丢弃 `binaryPath`。要使用自定义路径的引擎，直接编辑 `<context.dataDir>/miniapp-config.json` 的 `binaryPath` 字段，随后重启 Mini App 宿主进程使文件被重新读入（设置页的「重启引擎」按钮不会重新读取磁盘上的该文件）。`<context.dataDir>/bin/` 与 `PATH` 也会被自动探测。
- Sidecar 模式（默认）下，应用以 server 模式拉起引擎并传入 `-b 127.0.0.1 -p <空闲端口> --no-fleet --shutdown-on-stdin-eof`（旧版降级为 `--relay-listen 127.0.0.1:0`），并通过回环地址代理界面。Remote 模式下，把 `remote.baseUrl` 设为正在运行的引擎服务的 `http(s)` 地址，认证可选 无 / Cookie / Bearer Token；链路本地与云元数据地址会被拒绝。

外部转码与流下载工具为录制引擎自选工具，不属于本 Mini App。

## 测试环境

- MiniMax Code 3.1.23（exe 3.1.23.240），Windows 11 Pro（build 26200）x64。本包声明 `engines.mcode: ">=3.1.20"` 与 `permissions`，这些特性从该版本起可用。
- 客户端验收（2026-12-05，FilePanel Browser）：冷启动与就绪 400–465 ms；宿主保留路径 `/__mavis/` 返回 401 且无 SPA 回退；私有路由 404 拦截；仅回环网络、零外部请求；584 px 窄屏布局与两套主题；设置页诊断与通知权限控件。验收中发现的两个缺陷已修复并复验。验收环境没有录制引擎与直播源，依赖引擎的行为未在运行态验证。
- 源项目结构门禁：11/11。`npm run check` 结果见 PR 描述。
- 未在运行态验证：真实录制、有活引擎时的进程树回收、多会话/休眠恢复、远端 401、大文件拖动播放、本地文件投递。完整列表见 PR。

## 数据与访问

- **读写文件（Node）**：`context.dataDir/miniapp-config.json` 在配置变化时创建（支持时权限 `0600`）并写入，存放 `mode`、可选的 `binaryPath`、`ffmpegPath`、`renderToolsDir`、`desktopToken` 及 `remote.{baseUrl, authMode, username, appPassword, token}`。敏感字段在 API 响应中置空并以 `has*` 标志替代。你同意安装引擎后，可执行文件写入 `<dataDir>/bin/`，Windows 上文件名为 `biliup.exe`（`engine-v1.1.5` 为 103,171,072 字节，约 103.2 MB）；下载中的临时文件为 `<dataDir>/bin/biliup.exe.part`；重新下载时会先把旧可执行文件备份为 `<dataDir>/bin/biliup.exe.old-<时间戳>`（同名已存在则追加 `-1`、`-2` …）再替换。除这些引擎文件外，本包不会把任何二进制拷进自身；引擎只在配置路径、`<dataDir>/bin/` 与 `PATH` 上做存在性探测。
- **读取文件（客户端载荷）**：仅只读提供包内 `miniapp/client/` 静态资源。只有你在 MiniMax Code 里打开受支持的文件时才会读取本地录像：宿主投递路径，Node 登记为不透明内存 token（10 分钟有效），页面只按 token 读取——路径绝不回显。
- **处理的文件类型**：`.flv`、`.mp4`、`.mkv`、`.webm`、`.xml`（在 `fileHandlers` 中声明）。
- **网络**：Node 入口只监听宿主分配的 `context.listen`（回环、动态端口）。sidecar 模式连接 `http://127.0.0.1:<空闲端口>`；remote 模式连接用户配置的 `baseUrl`。出站请求只发往该引擎：`/v1/`、`/bili/`、`/static/` 的反向代理、WebSocket `/v1/ws/*`、每 3 秒一次的 `/v1/activity-events` 轮询。唯一的例外是引擎下载：你同意后，应用会向本项目的 GitHub Release `https://github.com/charlesnty612/live-stream-recorder/releases/download/engine-v1.1.5/engine-windows-x64.exe` 发送一次 `HEAD` 与一次 `GET` 请求。页面不直连任何第三方主机；除该下载外无遥测、无统计。
- **拉起的进程**：sidecar 模式的录制引擎可执行文件，包括启动时的 `--help` 能力探测、`where` / `which` 对引擎可执行文件的 PATH 查询，以及仅在关闭兜底时使用的 `taskkill /PID /T /F` 或 `kill(-pid)`。外部转码与流下载工具如被使用，由录制引擎而非本 Mini App 拉起。
- **Agent 轮次 / 会话**：不会自动触发。两个按钮会调用 `window.miniapp.host.composer.append` 把文本放进输入框供你确认后发送："把诊断交给 Agent"（脱敏日志）与"生成切片方案"（录像元数据与弹幕密度峰值）。这些提示词提到 MCP 工具名，但本包不声明任何 MCP 服务，也不自行调用工具。不读取任何会话。
- **工具 / Connector**：无。`apps`、`mcpServers`、`skills` 以及除 `device.notifications` 外的所有 `permissions` 授权均为空。
- **麦克风 / 摄像头 / 宿主导航读取**：无。
- **通知**：有。设置页读取 `Notification.permission`，点击"开启系统通知"时调用 `Notification.requestPermission()`；已声明为 `permissions.device: ["notifications"]`。直播事件的实际送达依赖运行中的引擎，未验证。
- **状态存放位置**：持久配置在 `context.dataDir/miniapp-config.json`；下载的引擎文件位于 `context.dataDir/bin/`（见上）；打开文件的 token 只存在内存中，dispose 时清空。宿主未提供数据目录（独立启动）时回落到包目录内的 `.data/`；除上述引擎文件外不向磁盘写入其它状态，也没有任何环境变量能改写这些位置。

## 第三方声明

本项目自有代码采用 MIT 许可证（见 `LICENSE`）。捆绑及派生的第三方组件、其许可证与出处见 `NOTICE` 和 `licenses/`。本包不含录制引擎、外部转码工具或其它可执行二进制。

## 引用

按需下载的录播引擎链接了以下第三方组件，其许可文本与声明随包附于 `licenses/`。

- **rust-srec**
  - 出处：https://github.com/hua0512/rust-srec
  - 许可证：MIT OR Apache-2.0（本分发按 Apache-2.0 提供合规材料）
  - 版权：Copyright (c) 2025 the rust-srec project authors
- **Uncut**
  - 出处：https://github.com/blazejkustra/uncut
  - 许可证：MIT
  - 版权：Copyright (c) 2026 Błażej Kustra and Uncut contributors

录播引擎不随包内嵌，改为按需下载：Mini App 检测到引擎缺失时会询问是否下载，设置页的引擎面板也提供同一入口。下载使用本项目自己的 GitHub Release（HTTPS），安装前用固定 SHA-256 校验。未选择下载前不会发起任何下载，除此之外不联网、无遥测。

## 模型

本包由 MiniMax-M4 生成。

