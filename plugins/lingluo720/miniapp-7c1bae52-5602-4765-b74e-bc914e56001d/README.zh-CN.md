# 模型 Token 用量看板

[English](README.md)

本地 Token 用量看板：把本机工具已经记录下来的用量按模型汇总展示——数据来自 MiniMax Code 的会话记录和 zcode 的模型调用日志。

![模型 Token 用量看板（示例数据）](docs/preview.png)

## 功能

- **总览**：总 Token 用量及输入 / 缓存读取 / 输出构成、调用次数、使用模型数。
- **模型占比**：环形图 + 图例，显示各模型的 Token 总量与占比。
- **每日趋势**：按本地日期堆叠柱状图，每个模型一种颜色。
- **模型明细**：每个模型一张卡片，展示总量、占比、Token 构成、精确数值、调用次数和来源工具。
- **时间范围**：全部 / 近 7 天 / 今天，会记住上次选择。
- **刷新**：重新扫描本地记录并更新页面和快照。
- **状态**：加载中、无记录、所选范围无记录、数据来源未找到、读取失败都有对应提示。

## 安装

把整个目录（含隐藏的 `.minimax-plugin/` 文件夹）复制到 MiniMax Code 的插件目录，目录名为 `miniapp-7c1bae52-5602-4765-b74e-bc914e56001d`（默认是 `~/.minimax/plugins/`）。必要时启用插件，然后让 Agent 打开“模型 Token 用量看板”（例如说“打开模型 Token 用量看板”）。

不需要 API Key、账号或联网。本机没有某个工具的记录时，对应来源会显示“未找到”。

## Tested environment

- MiniMax Code 3.1.27，Windows 11（x64），内置 Node.js 24 运行时。
- 从工作区包发布、经宿主打开，并在内置浏览器中检查：初始渲染与页面结构、三个时间范围筛选、刷新页面后仍保留所选范围、刷新按钮重新扫描并更新、无 console 警告或错误、无失败或 4xx/5xx 请求、1280 px 视口下无横向溢出。
- 无记录、接口错误、范围为空、加载中状态：用同一个本地测试桩服务提供同一份 `miniapp/client` 文件完成验证。
- Node 服务用真实本地记录和合成样例验证过（重复消息 ID、字符串形式的 usage、缺少 `totalTokens`、zcode 含缓存读取的输入）。
- 未验证：深色主题的实际显示（测试机为浅色系统主题）、Windows 以外的系统、日志结构不同的 zcode 版本。

## Data & access

- **读取的文件（只读，在 Node 进程中）**：
  - MiniMax Code 会话记录：`<home>/.minimax/v2/sessions/` 下所有 `messages.jsonl`（递归查找，跳过 `reports/` 和 `tool-outputs/`）。对助手消息读取 `message_id`、`model`、`provider`、`timestamp` 和 `usage`（`input`、`output`、`cacheRead`、`cacheWrite`、`totalTokens`）。这些文件同时包含对话内容；消息正文不会被展示、保存或发送到任何地方。
  - zcode 模型调用日志：`<home>/.zcode/cli/rollout/` 下的 `model-io-*.jsonl`。读取 `requestId`、`attempt`、`completedAt`、`model.modelId`、`model.providerId`、`response.modelId` 和 `response.usage`（`inputTokens`、`outputTokens`、`cacheReadTokens`、`cacheWriteTokens`、`totalTokens`）。
  - 两个目录都从操作系统用户主目录定位。MiniMax Code 与 zcode 并未把这些目录结构作为公开 API；读取依赖其未约定的内部文件布局，相关工具改动后可能失效。目录不存在时显示“未找到”，不视为错误。测试时可用环境变量 `TOKEN_USAGE_BOARD_MCODE_DIR` 和 `TOKEN_USAGE_BOARD_ZCODE_DIR` 覆盖两个根目录；页面请求不能指定路径。
- **写入的文件**：Mini App 自己的 `context.dataDir` 下的 `snapshot.json`，保存最近一次全量范围扫描结果（每次新扫描后原子写入）。浏览器 `localStorage` 的 `token-usage-board.range` 保存所选时间范围。
- **网络**：无。Node 服务不发起外部请求；页面只访问同源的 Node 服务。
- **子进程**：无。
- **Agent、工具、Connector**：均未使用（不调用 `context.agent`、`context.session`、`context.tool`、`context.connector`）。
- **读取的对话**：按上文读取 MiniMax Code 会话记录文件（只解析助手消息的元数据与 token 用量，不读取或展示对话正文）。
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
miniapp/node/usage-service.mjs  本地日志扫描、聚合、快照持久化
miniapp/node/miniapp-api.ts     运行时上下文类型声明，运行时不加载
icon.png                        插件图标
catalog.json                    社区目录条目（英文与中文）
docs/preview.png                使用合成示例数据的页面截图
README.md、README.zh-CN.md      说明文档
LICENSE                         MIT 许可证
```

## License

[MIT](./LICENSE)
