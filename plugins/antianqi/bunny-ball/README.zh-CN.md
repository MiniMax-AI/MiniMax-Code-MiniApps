# Bunny 悬浮球

*Bunny 的拓展形态：Bunny 已经帮我们省下很多注意力，悬浮球让它更灵活 —— 随时随地都能打开，
是通往它的唯一入口。桌面上常驻的一颗兔子头像小球：拖着走，点开是一扇对话窗，窗里的消息与你
当前那条 Bunny 会话双向同步。*

[English](README.md) | 简体中文

作者：[antianqi](https://github.com/antianqi) · 版本：`1.4.2` · 插件 ID：`bunny-ball` · 分类：`Productivity`

## 它做什么

- Bunny 的拓展形态，也是通往它的唯一入口：Bunny 已经帮我们省下很多注意力，悬浮球让这份
  省心更灵活 —— 随时随地都能打开。技术上它是一颗常驻桌面的小球：无边框、透明、置顶，
  可拖拽、吸边、位置会被记住。
- 点开是一扇深色对话窗，展示的是它所挂那条会话的同一份对话。
- 双向同步：你在小窗里发的话会真的送进目标会话跑一轮，回复再被读回小窗。
- 它跟着会话的动静换状态：注册了 6 个 Hook 事件（SessionStart / UserPromptSubmit /
  PreToolUse / PostToolUse / Stop / SessionEnd），事件写进插件自己的数据目录后推给小球。
- Agent 也能驱动它：自带 MCP 服务共 9 个工具（send / status / target / say / reply /
  ask / float / mood / tasks）。
- 不用配置：它自己认出这台机器上的 Bunny 主会话，也可以在窗里另选目标。

## 安装

把整个 `bunny-ball` 目录（含隐藏的 `.minimax-plugin`）复制到 MiniMax Code 数据目录的
`plugins/` 下，然后在插件列表里启用。启用后它会为**每个**本地会话注册 6 个 Hook 事件，
请先读下面的「数据与访问」。

## 使用

1. 从插件列表打开小球（或让 Agent 打开）。
2. 点球展开对话窗，再点一次收起。
3. 输入并发送 —— 消息会投递给目标会话，回复回到小窗。
4. 输入栏的齿轮是权限模式菜单；目标选择器用来固定小球跟哪条会话说话。

## 已验证环境

- **MiniMax Code 3.1.20**（inside 通道，构建 `3.1.20-inside.173`），**Windows 11 x64（build 26100）**。
  **仅在 Windows 上验证过**：包会拉起 PowerShell 并使用 WinForms 对话框，macOS / Linux 上不预期可用。
- 声明的访问开关（`agentAccess` / `toolAccess` / `deviceAccess` / `surface.window`）需要
  MiniMax Code **3.1.6** 或更高。
- 在上述机器上从暂存包安装：打开小球、展开窗口、投递一条消息并读回回复，均通过。

## 数据与访问

**本插件直接读取宿主数据目录里没有公开 API 的文件。** 宿主没有提供受支持的方式去做小球需要的事
（认出目标会话、镜像待答问卷、展示工具活动），所以插件直接读宿主内部布局。
**这套布局未公开，宿主更新可能让它失效** —— 届时相关功能会降级（小球本身仍可用）。

| 读什么 | 位置 | 为什么 |
| --- | --- | --- |
| 宿主运行时数据库 | `<dataDir>/v2/sqlite/runtime-state.sqlite`（只读打开；打不开时拷一份到系统临时目录） | 认出 Bunny 主会话、读会话标题与运行状态 |
| 宿主会话消息 | `<dataDir>/v2/sessions/<日期>/<目录>/messages.jsonl`（只读尾部，最多 8 MB） | 镜像对话、读回回复 |
| 宿主消息行 | 上述库里的 `local_runtime_message_rows` 表（工具名与消息体开头） | 显示会话正在跑哪个工具 |
| 待答问卷 | 上述库里的 pending 问卷记录（只读） | 展示宿主主对话里同一道题 |
| 宿主配置 | `<dataDir>/config.yaml`（`permissionMode`） | 跟随宿主的权限模式 |
| 宿主清单 | `<dataDir>/.builtin-skills`、`skills`、`agents/*/skills`、`plugins/*`、`mcp-runtime-names.json`、`v2/plugin-cache/official/*/plugin.json`、`bunny/spaces/*/meta.json` | @ 菜单与目标选择器要列出技能、插件、空间 |
| Hook transcripts | `%TMP%/minimax-plugin-hooks/transcripts/<sha256>.compatible.jsonl` 与每个 Hook 事件带的 `transcript_path` | 宿主停止给目标会话派发 Hook 时的兜底 |
| Agent 任务数据 | `<dataDir>/bunny/data/bunny.sqlite`（只读；连 WAL 一起拷到系统临时目录） | `tasks` 工具读任务进度 |

写什么：只写插件自己的数据目录（`state.json` / `events.jsonl` / `commands.jsonl` /
`results.jsonl` / `hostfacts.json` / `attachments/` 等），以及托盘图标启动时往 `%TEMP%`
写一个临时 `.ico`。**不写宿主数据库、不写宿主文件。**

Hook 与对话内容：上面 6 个事件为**每个**本地会话注册；`PreToolUse` / `PostToolUse` 用
`matcher: "*"`，即**每次工具调用都触发**。每个事件往插件数据目录写一行 JSON，其中包含会话 id、
工作目录、模型、权限模式、transcript 路径，以及 `UserPromptSubmit` / `Stop` 带的提问原文与
最后一条助手回复。**不上传。**

拉起的进程：`powershell.exe`（托盘图标、枚举桌面窗口 8 秒超时、把宿主窗口叫到前台并写剪贴板、
WinForms 文件/文件夹选择框）。参数一律走数组，不经 shell。

网络：仅回环。Node 服务绑宿主给的端口，页面全用相对路径；`servers.mcp.json` 里的
`http://127.0.0.1:9/mcp/bunny-ball` 是占位，真实端点由宿主路由。**没有任何外发请求。**

Agent / 会话 / 工具：声明 `session.read` 与 `session.run`，会跑 Agent 轮
（`context.agent.run` / `agent.create` / `agent.answer`），并在页面死掉时调一个宿主内置工具
重开自己的 surface；中继提示词会要求目标会话执行 `session_send`。

设备：麦克风（语音输入：`getUserMedia({audio})`、`miniapp.speech.transcribe`，Web Speech 兜底）。
不用摄像头、不发系统通知、不截图、不录屏，也不读你当前正在看的 MiniMax Code 页面。

附件：附加文本文件时，文件内容会被内联进消息，也就是会送进 Agent 轮。

## 已知边界

- 仅 Windows（见「已验证环境」）。
- 依赖宿主未公开的内部布局（见「数据与访问」）。
- 权限菜单复用了宿主的图标与宿主中文菜单文案，以便和宿主观感一致；宿主内部标识不随包分发。
- `tests/` 里的自检需要开发期判据台 `tools/`，它不随本包分发，详见 `tests/README.md`。
- 素材来源见 `ARTWORK.md` 与 `PROVENANCE.md`；作者已确认素材与复现的宿主图标可随本包一并分发。

## 许可

MIT —— 见 [LICENSE](LICENSE)。
