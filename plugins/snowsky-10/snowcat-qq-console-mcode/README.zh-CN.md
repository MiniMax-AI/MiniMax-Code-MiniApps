# SnowCat QQ 控制台

[English](README.md)

一个 MiniMax Code 轻应用，用于在 Windows 上管理 **SnowCatQQ** 便携 QQ 服务及其 OneBot/MCP 端点：一键启停服务、扫码登录、多账号管理、好友/群聊及成员管理、按联系人设置允许/禁止自动回复，以及通过 MiniMax Code Agent 自动回复 QQ 消息。

SnowCatQQ 是独立的第三方开源项目（GitHub 上的 `DandanLLab/SnowCatQQ`），**不随本包分发**；包内自带的 `snowcat-qq-setup` Skill 会从 GitHub 克隆并配置它。使用第三方注入客户端存在 QQ 账号被限制的风险，请只在自己的账号上使用。

## 环境要求

- Windows 10/11 x64。
- MiniMax Code 3.1.20 或更高版本（使用 `permissions.agent: ["run"]` 和 `engines.mcode >=3.1.20`）。
- 已用 `snowcat-qq-setup` Skill 准备好的 SnowCatQQ 服务：需要 Git、Node.js 22+、npm，以及官方 QQ **9.9.37-54395** 运行环境（或官方安装包 + 7-Zip）。
- 默认安装目录为 `%USERPROFILE%\SnowCatQQ\portable`；如装在别处，请为 MiniMax Code 设置环境变量 `SNOWCAT_QQ_HOME`。

## 安装与打开

1. 将本插件包放入 MiniMax Code 的本地插件目录（或通过社区仓库安装），在插件管理中启用 **SnowCat QQ Console**。
2. 在对话里让 Agent 安装 SnowCatQQ 服务（会调用插件自带的 `snowcat-qq-setup` Skill 的 `setup-snowcat.ps1`），或自行运行：
   `powershell -NoProfile -ExecutionPolicy Bypass -File "<plugin-root>\skills\snowcat-qq-setup\scripts\setup-snowcat.ps1"`
3. 打开轻应用（可对 Agent 说“打开 SnowCat QQ 控制台”）。在「概览」点「启动」，然后在「账号」页用手机 QQ 扫码并确认；登录成功后 OneBot MCP 端点会在 `127.0.0.1:3002` 启动。

## 功能

- **概览**：服务状态、QQ 账号、MCP 端点与工具数、进程数、自动回复状态、注入日志、重启/启动/停止。
- **联系人**（登录后可用）：好友与群聊列表、搜索、刷新；每个好友/群可设「默认（遵循回复策略）/ 允许 / 禁止」；改好友备注、删除好友；查看群成员、改群名片、禁言/解除禁言（群操作需要 QQ 账号本身有相应权限）。
- **账号**：当前账号与登录阶段；扫码登录卡片与「刷新二维码」；已保存账号（QQ 号 + 可选备注名，可添加/删除/切换登录；切换会先停止当前 SnowCatQQ 再以 `-q <QQ号>` 启动，本机没有该账号的快速登录记录时会弹出二维码）；「退出登录」会停止 SnowCatQQ 并断开登录。
- **回答模式**：简易模式只配自动回复策略；自定义模式额外配置回复风格（简短/标准/详细）、回复格式（纯文本/引用原消息）和额外提示词。策略：关闭 / 全部消息 / 仅私聊 / 仅群内 @我；联系人的「允许」不受策略限制，「禁止」永不自动回复。
- **自动回复引擎**：服务运行期间监听 OneBot 事件流，每条符合条件的消息调用一次 Agent，把发送者/场景/消息正文（标记为不可信数据）以及自定义模式下的风格与额外提示词拼成提示，Agent 最终文本通过 OneBot 发回原聊天。Agent 请求工具权限时会在页面顶部显示，由用户选择「允许一次」或「拒绝」，180 秒未处理自动拒绝；以追问结束的回合会被跳过。首次调用 Agent 时需在页面打开时选择授权（选「始终允许」后关闭页面仍可自动回复）。

## 已知限制

- 仅支持 Windows；SnowCatQQ v6.0.0 与 QQ **9.9.37-54395** 绑定，QQ 升级或 SnowCatQQ 变动可能导致安装脚本的补丁锚点失配（脚本会报错退出）。
- **不要在 SnowCat WebUI 里保存 OneBot 网络配置**：v6.0.0 的表单会丢掉 `mcpServers`，导致重启后 MCP 端点消失；请直接改磁盘上的 `config/onebot11_<uin>.json` 后在轻应用里重启。
- 安装脚本把 QQ 运行时复制到 `%USERPROFILE%\SnowCatQQ\portable`，不改系统 QQ 安装；QQ 自己的账号数据目录 `Documents\Tencent Files` 与普通 QQ 共用，本轻应用不会修改。

## 测试环境

- MiniMax Code 3.1.27，Windows 11 x64（10.0.26300），Node.js 26.14.0，SnowCatQQ v6.0.0，QQ 9.9.37-54395。
- 已验收：发布安装并打开轻应用；Node 运行时接口 `/api/status`、`/api/settings`（读写与重启后持久化）、`/api/accounts` 增删查、`/api/contacts/policy` 校验、`/api/qr`（页面 fetch 拿到 PNG）；浏览器检查四个标签页、启动进入扫码状态、二维码显示与刷新按钮、回答模式简易/自定义切换（自定义区块显隐）、策略保持“关闭”、联系人未登录提示，无控制台报错与失败请求。
- 未验收（需要扫码登录 QQ，验收环境未登录）：好友/群列表读取与联系人修改操作、多账号切换、自动回复端到端回合。

## 数据与访问

- **读取文件**：SnowCatQQ 根目录（`%USERPROFILE%\SnowCatQQ\portable` 或 `SNOWCAT_QQ_HOME`）下的 `SnowCat.9.9.37-54395.Shell/config/webui.json`（本地 WebUI 令牌，仅在 Node 进程内使用，不发送到页面或日志）、`cache/qrcode.png`（登录二维码）、`nc-boot.log`（注入日志）。
- **写入文件**：Host 提供的 `context.dataDir` 下的 `settings.json`（回答模式、策略、风格、格式、额外提示词、联系人允许/禁止名单、已保存账号与备注、上次使用账号、各聊天对应的 Agent 会话 ID）。安装脚本在 SnowCatQQ 根目录下写入 `SnowCatQQ-src/`、`SnowCat.9.9.37-54395.Shell/`（复制的 QQ 运行时、打过补丁的 `napcat.mjs`、运行时 `node_modules`、默认 `config/onebot11.json`）和 `tools/build/`。
- **网络主机**：轻应用运行时只访问本机回环：`http://127.0.0.1:6099`（SnowCat WebUI API：登录状态与刷新二维码）和 `http://127.0.0.1:3002/mcp`（OneBot MCP：动作调用与 SSE 事件流）。安装脚本访问 `https://github.com/DandanLLab/SnowCatQQ.git` 及 npm 源安装 `express@5.1.0`、`ws@8.18.3`。
- **启动的进程**：`powershell.exe -NoProfile -ExecutionPolicy Bypass -File <root>\tools\build\snowcat-run.ps1 [-QqUin <uin>]` 启动便携 QQ；状态查询与停止用 PowerShell 过滤 `SnowCatQQ` 路径的 QQ 进程（停止时 `Stop-Process -Force`）；参数均为固定字符串或校验过的数字，不经 shell 拼接用户输入。安装脚本会调用 `git`、`robocopy` 或 7-Zip、`node`、`npm.cmd`。
- **Agent 回合**：仅在开启自动回复且收到符合条件的 QQ 消息时调用 `context.agent.run`；`permission.requested` 在页面展示并由用户决定，不会自动允许。
- **读取会话**：无（未声明 `permissions.session`）。
- **工具/连接器**：本轻应用不声明也不调用；Agent 回合使用 Agent 自身能力，工具审批交给用户。
- **设备**：无（不使用麦克风、摄像头、通知）。
- **Host 导航**：不读取。

## 许可证

MIT，见 `LICENSE`。SnowCatQQ、NapCat、QQ、MiniMax Code 为各自独立项目，各有自己的许可；本包不包含 SnowCatQQ 代码，安装时从其仓库下载。
