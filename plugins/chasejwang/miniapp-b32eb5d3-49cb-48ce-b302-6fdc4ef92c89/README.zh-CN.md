# 定时任务指挥台（`miniapp-b32eb5d3-49cb-48ce-b302-6fdc4ef92c89`）

[English](./README.md) | 简体中文

管理本机 MiniMax Code 定时任务的界面：启停任务，新建、编辑与删除任务，查看每次运行产出了什么、为什么失败，以及每个任务接下来的运行时间。

## 功能

- **总览**：下一次运行与倒计时、已启用和已暂停的任务数、近 7 天运行次数与成功率、近 7 天失败次数，以及每个任务一张卡片（排期、状态、最近一次运行的结果与失败原因）。
- **任务详情**：排期预测（按 cron 表达式和时区算出接下来的 8 次运行时间）、任务目标指令、完整运行历史（产出全文、模型、token 用量、用时），以及暂停或恢复、编辑、删除和「在对话中查看」。
- **新建与编辑**：按周期重复的五字段 cron 表达式（含常用预设与时区）或仅运行一次；会话模式（每次新建对话或一个专用对话）；智能体；可选的模型与项目目录；创建后立即启用或先暂停；输入时实时预览接下来 5 次运行，保存前提示无效表达式。

实现方式：Node 服务只读地读取 MiniMax Code 的本地运行状态并展示；写入从不直接操作数据库，而是由 Node 服务让本 App 自带的智能体会话加载 `cron-manage` 技能并调用一次 `cron_create`、`cron_update` 或 `cron_delete`，随后回读状态确认修改已生效。

## 安装与使用

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录下，目录名为 `miniapp-b32eb5d3-49cb-48ce-b302-6fdc4ef92c89/`（默认 `~/.minimax/plugins/`）；如果 MiniMax Code 正在运行请重启，然后让 Agent 打开「定时任务指挥台」或在插件列表中打开。

本包声明了 `permissions.agent: ["run"]`。第一次写入时 Host 会询问这项权限（允许本次 / 始终允许 / 拒绝）；选择「始终允许」后不再询问。本包使用了 `permissions` 与 `surface.window`，需要 MiniMax Code 3.1.20 或更高版本（`engines.mcode`）。

## 测试环境

- MiniMax Code 3.1.30，macOS 26.5.2（arm64），本地运行时。
- 从工作区包发布后，在内置浏览器面板中打开并针对真实运行时验收：
  - 列表、空状态、任务详情、排期预测、运行产出与新建/编辑表单均以真实数据显示；浏览器 console 无输出，所有接口返回 200；
  - 用为验收创建的两个临时任务验证了暂停、恢复、修改排期（cron 表达式变更并在运行状态中确认）、新建，以及两个任务的删除（标记为已删除，列表回到空状态）。每次写入都通过本 App 自己的智能体会话完成，约 4–5 秒，前提是在 Host 权限提示中点击了允许。
- 本次未验证：
  - 「在对话中查看」按钮没有实际点击（它会打开主聊天页并切换到该会话），`host.navigation.open` 按文档接线但没有真实点击证据；
  - 「仅运行一次」任务没有从表单真正提交到运行时（只在本地做了预览校验）；
  - 失败横幅、失败原因和无效表达式提示是用状态数据库副本在本地测试环境中验证的，因为当时没有真实的失败运行。

## 数据与访问

- **依赖未公开的 Host 内部布局**：本 App 直接读取 MiniMax Code 的本地运行数据，依赖 Host 的内部文件布局（未公开、不保证稳定），布局变化时可能失效；失效时页面显示「不可用」状态而不会崩溃。
  - `<数据目录>/v2/sqlite/runtime-state.sqlite`（只读）：`local_runtime_v2_cron_definitions`、`local_runtime_v2_scheduler_jobs`、`local_runtime_v2_cron_runs`、`local_runtime_sessions`。优先用 `node:sqlite` 只读打开，不可用时回退到 `/usr/bin/sqlite3 -readonly -json`。
  - `<数据目录>/v2/sessions/<history_relative_dir>/messages.jsonl`（定时运行产生的对话），用于提取每次运行的产出文字、模型名与 token 用量。
  - 数据目录依次从 `MINIMAX_DATA_DIR`、`~/.minimax`、`~/.minimax-agent-cn` 查找。
- **写文件**：仅写 `context.dataDir`（Host 分配给本 Mini App 的私有数据目录）里的 `state.json`，保存写入用的智能体会话 ID。本 App 不写 Host 的数据库或其它文件。
- **网络**：不访问外部主机。Node 服务只在 `context.listen.host:port`（回环）上提供 `/dashboard`、`/assets/*` 与 `/api/*`。
- **进程**：通常不启动子进程；仅当 `node:sqlite` 不可用时才启动 `/usr/bin/sqlite3`（只读）。测试环境中 `node:sqlite` 可用，未启动任何子进程。
- **智能体轮次**：有。声明了 `permissions.agent: ["run"]`。`context.agent.list()` 用于填充智能体下拉框。每次新建、编辑、暂停、恢复或删除，都会在属于本 Mini App 的一个持久智能体会话里运行一轮（默认智能体，首次写入时创建）；该轮加载 `cron-manage` 技能并调用一次 `cron_create`、`cron_update` 或 `cron_delete`。App 不写死模型或智能体。
- **读取的对话**：仅上述定时运行对话的 transcript，按文件读取；未声明 `permissions.session`。「在对话中查看」按钮在用户点击时调用 `host.navigation.open({ id: "session", sessionId, source: "local" })`；未声明 `host.navigation.read`。
- **工具**：未声明 `permissions.tool`；cron 工具由本 App 的智能体轮次调用，而不是 Node 服务直接调用。
- **Connector**：无。
- **页面 API**：`host.ui.subscribe`（主题）与 `host.navigation.open`（按钮点击）。
- **麦克风、摄像头、通知**：未使用。
- **浏览器存储**：`localStorage` 的 `cronDeck.theme`（主题偏好）与 `cronDeck.view`（上次路由），用于重新打开时回到上次的位置。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
catalog.json                  社区目录条目（英文与中文）
LICENSE                       MIT 许可证
icon.png                      插件图标
miniapp/miniapp.json          载荷根目录、Node 入口、页面路由、窗口尺寸、权限
miniapp/node/server.mjs       Node 入口：HTTP 服务、JSON API、路由
miniapp/node/store.mjs        只读视图：运行状态数据库与运行对话
miniapp/node/writer.mjs       经智能体执行并回读校验的写入
miniapp/node/cron.mjs         cron 解析、中文描述与时区预测
miniapp/client/index.html     /dashboard 提供的页面外壳
miniapp/client/styles.css     明暗双主题样式
miniapp/client/app.js         列表、详情、新建/编辑表单、删除确认、主题
```

## 许可证

[MIT](./LICENSE)
