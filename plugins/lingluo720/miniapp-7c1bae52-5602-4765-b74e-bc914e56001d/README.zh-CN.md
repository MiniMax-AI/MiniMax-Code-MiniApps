# 模型 Token 用量看板

[English](README.md)

本地 Token 用量看板：把 zcode 历史用量数据库和 MiniMax Code 会话记录里的用量按「模型 × 计费渠道」汇总展示，区分套餐与官方 API Key，并把 DeepSeek 用量拆成「MiniMax 订阅套餐」与「DeepSeek 官方 API Key」两部分；另提供可选的 MiniMax 订阅套餐额度面板（5 小时窗口、周额度、重置时间与倒计时），默认关闭，只有在用户手动开启并选择凭据和站点后才会查询。

![模型 Token 用量看板（合成示例数据）](docs/preview.png)

## 功能

- **总览**：总 Token 用量及输入 / 缓存读取 / 输出构成、调用次数（成功 / 失败 / 取消）、模型数与计费渠道数。
- **套餐额度**（默认关闭）：MiniMax 订阅套餐的 5 小时窗口与周额度，显示剩余 / 已用百分比、状态、重置时间和倒计时。开启并选择凭据（密钥文件或环境变量）和站点（国内站或海外站）之前，面板只显示一个小表单；关闭后立即停止额度请求。未开启或查询失败时，本地用量看板照常工作，面板内说明状态。
- **计费方式构成**：套餐与官方 API Key 各自占多少 Token、调用多少次、包含哪些渠道。
- **DeepSeek 用量拆分**：同一模型族通过「套餐」和「官方 API Key」各用了多少，分别列出 Token 数、调用次数、渠道和模型；某一侧为 0 时也会显示。
- **渠道用量占比**：环形图 + 图例，按计费渠道展示 Token 占比。
- **用量趋势**：按渠道堆叠柱状图；「全部」按月，其余范围按天，没有记录的日期显示为零柱。
- **模型用量明细**：每行一个「模型 × 渠道」，包含合计 Token、占比、调用次数（下方附失败 / 取消次数）、非缓存输入、缓存读取（附命中率）和输出。
- **调用场景**：zcode 请求类型（主对话、子代理、工作流子任务、会话标题、上下文压缩、目标校验、目标摘要等）的调用次数与 Token。
- **时间范围**：全部 / 近 30 天 / 近 7 天 / 今天，会记住上次选择。
- **刷新**：重新扫描本地数据、重新查询套餐额度，并更新页面和快照。
- **状态**：加载中、无记录、所选范围无记录、数据来源未找到、数据库无法读取、额度不可用、读取失败都有对应提示。

## 渠道归类规则

| 计费方式 | 渠道 | 来源服务商 |
| --- | --- | --- |
| 套餐 | Z.ai Coding Plan | zcode `zai-api` |
| 套餐 | MiniMax 订阅套餐 | MiniMax Code `minimax_api` |
| 套餐 | Z.ai Start Plan | zcode `account:zai-start-plan` |
| 官方 API Key | DeepSeek 官方 API Key | zcode `deepseek` 与 MiniMax Code 自定义 DeepSeek 服务商 |
| 官方 API Key | OpenAI 官方 API Key | zcode `openai` |

其他服务商按来源归入各自的渠道（`custom:*` 与 `zcode:*` 视为 API Key 渠道，`account:*` 视为套餐渠道；无法识别的归入未知渠道）。模型按「渠道 + 模型名」区分，因此走 MiniMax 订阅套餐的 DeepSeek 模型与走 DeepSeek 官方 API Key 的 `deepseek-flash` 不会合并。

## 安装

把整个目录（含隐藏的 `.minimax-plugin/` 文件夹）复制到 MiniMax Code 的插件目录，目录名为 `miniapp-7c1bae52-5602-4765-b74e-bc914e56001d`（默认是 `~/.minimax/plugins/`）。必要时启用插件，然后让 Agent 打开“模型 Token 用量看板”（例如说“打开模型 Token 用量看板”）。

所有功能都不需要 Key 或联网就能使用。如果想看 MiniMax 套餐额度：把 MiniMax 订阅（M Plan / Token Plan）Key 写进 `~/.minimax-quota/keys.env`（`MINIMAX_API_KEY=...`，或用 `MINIMAX_QUOTA_KEY_FILE` 指向别的文件），或在环境变量里设置 `MINIMAX_API_KEY`；然后打开看板，在「套餐额度」面板里选择凭据和站点（国内站 / 海外站），点「开启实时额度」。实时额度默认关闭，完成这一步之前不会发出任何额度请求。本机没有某个工具或数据库时，对应来源会显示“未找到”。

## Tested environment

- MiniMax Code 3.1.27，Windows 11（x64），内置 Node.js 24 运行时（使用内置的 `node:sqlite`）。
- 从工作区包发布、经宿主打开，并在内置浏览器中检查：初始渲染与页面结构、四个时间范围筛选、无记录日期补零的按天趋势、刷新页面后仍保留所选范围、刷新按钮重新扫描并更新、无 console 警告或错误、无失败或 4xx/5xx 请求；在测试的 651 px 面板宽度下页面无横向溢出（模型明细表在自身容器内横向滚动）。
- 实时额度默认关闭：没有设置文件时，打开看板不会发出任何额度请求，面板显示设置表单。开启流程用本机订阅 Key 在内置浏览器里实测：选择密钥文件凭据和国内站后点「开启实时额度」，成功显示 MiniMax 实时额度（5 小时窗口与周额度的剩余 / 已用百分比、状态、重置时间、倒计时）；点「关闭」回到表单并停止请求；重新开启正常，设置在运行时重启后仍保留。凭据未配置、鉴权失败、网络失败、限流、无法识别的响应等分支用模拟响应验证过，并确认未开启时不发请求、国内站失败不会自动转海外站。
- 无记录、接口错误、范围为空、加载中状态：用同一个本地测试桩服务提供同一份 `miniapp/client` 文件完成验证。
- Node 服务用真实本地数据（36,800 条 zcode 用量记录与 MiniMax Code 会话记录）和合成样例验证过：合成 SQLite 库（成功 / 失败 / 取消记录与重复 ID）、合成 MiniMax Code 消息、字符串形式的 usage、缺少 `totalTokens`、数据库缺失或无法读取。
- 未验证：深色主题的实际显示（测试机为浅色系统主题）、Windows 以外的系统、`model_usage` 表结构不同的 zcode 版本，以及 MiniMax 以外的订阅额度来源。

## Data & access

- **读取的数据（只读，在 Node 进程中）**：
  - zcode 历史用量数据库：`<home>/.zcode/cli/db/db.sqlite` 的 `model_usage` 表，用 Node 内置的 `node:sqlite` 以只读方式打开。查询读取 `id`、`provider_id`、`model_id`、`status`、`started_at`、`input_tokens`、`output_tokens`、`reasoning_tokens`、`cache_creation_input_tokens`、`cache_read_input_tokens`、`computed_total_tokens`、`query_source` 和 `session_id`。不读取对话正文，也不读取其他表。zcode 的 `input_tokens` 含缓存读取，因此服务把 `input_tokens - cache_read_input_tokens` 作为非缓存输入；`status` 用于区分成功、失败和取消（在 zcode 的数据中失败和取消记录的 token 为 0）。
  - MiniMax Code 会话记录：`<home>/.minimax/v2/sessions/` 下所有 `messages.jsonl`（递归查找，跳过 `reports/` 和 `tool-outputs/`）。对助手消息读取 `message_id`、`model`、`provider`、`timestamp` 和 `usage`（`input`、`output`、`cacheRead`、`cacheWrite`、`totalTokens`）。这些文件同时包含对话内容；消息正文不会被展示、保存或发送到任何地方。
  - MiniMax 订阅 Key（仅套餐额度面板使用）：只有在开启实时额度后，且只从用户选定的凭据来源读取——环境变量 `MINIMAX_API_KEY`，或 `~/.minimax-quota/keys.env` 里的 `MINIMAX_API_KEY` 行（或 `MINIMAX_QUOTA_KEY_FILE` 指定的文件）。未开启时，面板只在本地读取这些来源以显示「已配置 / 未检测到」，不向任何地方发送。Key 只留在 Node 进程中，仅作为 Bearer 凭证发送给所选站点的 MiniMax 额度接口，不会写入快照、日志、页面或错误响应。
  - 两个数据位置都从操作系统用户主目录定位。MiniMax Code 与 zcode 并未把这些结构作为公开 API；读取依赖其未约定的内部布局，相关工具改动后可能失效。目录或数据库不存在时显示“未找到”；数据库无法读取时显示读取失败，另一个来源继续工作。测试时可用环境变量 `TOKEN_USAGE_BOARD_MCODE_DIR`、`TOKEN_USAGE_BOARD_ZCODE_DB` 和 `MINIMAX_QUOTA_KEY_FILE` 覆盖这些位置；页面请求不能指定路径。
- **写入的文件**：Mini App 自己的 `context.dataDir` 下：`snapshot.json`（最近一次全量范围扫描结果及当时的额度结果，每次新扫描后原子写入；不含 Key）和 `quota-settings.json`（实时额度的选择：`enabled`、凭据类型 `file` / `env`、站点 `cn` / `global`；不含 Key）。浏览器 `localStorage` 的 `token-usage-board.range` 保存所选时间范围。
- **网络**：默认不发起任何网络请求。只有在用户开启实时额度并选定凭据和站点后，Node 进程才会向所选站点发起 `GET https://api.minimax.cn/backend/account/token_plan/remains_percent`（国内站）或 `GET https://api.minimax.io/backend/account/token_plan/remains_percent`（海外站），Authorization: Bearer <订阅 Key>；不会自动改试另一个站点。页面通过同源的 `POST /api/quota/config` 保存用户的选择。没有其他网络请求；页面只访问同源的 Node 服务。额度结果在内存中缓存 45 秒，开启状态下点刷新会重新查询。
- **子进程**：无；SQLite 数据库通过内置的 `node:sqlite` 在进程内只读打开。
- **Agent、工具、Connector**：均未使用（不调用 `context.agent`、`context.session`、`context.tool`、`context.connector`）。
- **读取的对话**：按上文读取 zcode 的 `model_usage` 记录与 MiniMax Code 会话记录文件（只解析元数据与 token 用量，不读取或展示对话正文）。
- **设备与宿主权限**：不使用麦克风、摄像头、通知、宿主导航或文件处理器；`miniapp/miniapp.json` 未声明 `permissions`。

## 文件

```text
.minimax-plugin/plugin.json     插件清单
package.json                    Mini App 声明
miniapp/miniapp.json            载荷根目录、Node 入口、页面路由
miniapp/client/index.html       页面骨架（/dashboard）
miniapp/client/app.js           客户端逻辑：数据加载、SVG 图表、筛选、刷新
miniapp/client/styles.css       主题变量、布局、图表与状态样式
miniapp/node/server.mjs         Node 入口：HTTP 路由、静态资源、/api/usage
miniapp/node/usage-service.mjs  本地数据扫描（zcode SQLite + MiniMax Code 记录）、渠道聚合、快照持久化
miniapp/node/quota-service.mjs  MiniMax 订阅套餐额度查询（5 小时与周窗口）与 Key 读取
miniapp/node/miniapp-api.ts     运行时上下文类型声明，运行时不加载
icon.png                        插件图标
catalog.json                    社区目录条目（英文与中文）
docs/preview.png                使用合成示例数据的页面截图
README.md、README.zh-CN.md      说明文档
LICENSE                         MIT 许可证
```

## License

[MIT](./LICENSE)
