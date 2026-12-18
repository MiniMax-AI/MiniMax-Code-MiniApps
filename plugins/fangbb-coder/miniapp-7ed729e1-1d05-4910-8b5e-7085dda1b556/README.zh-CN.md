# 供应商尽调评估（`miniapp-7ed729e1-1d05-4910-8b5e-7085dda1b556`）

[English](README.md) | 简体中文

本地运行的供应商尽调 Mini App。录入一批候选公司名称与合作场景（如我方付款采购、签约合作），应用为每家公司展示基础工商信息、经营与司法风险要点、风险等级和是否建议合作的结构化结论；支持最多五家公司的横向对比，并按公司维度分别导出独立风险报告。后续追加的新公司沿用同一套固定评估口径，便于反复评估。

风险评分是确定性规则而非模型判断，口径固定为 v1.0（2026-12-16 生效），应用内不提供修改口径的入口，保证各次报告可比较。

## 安装与打开

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录下，目录名为 `miniapp-7ed729e1-1d05-4910-8b5e-7085dda1b556/`（默认是 `~/.minimax/plugins/`）。重启 MiniMax Code 后让 Agent 打开「供应商尽调评估」。

包内声明了 `permissions.connector: ["qichacha"]` 与 `engines.mcode: ">=3.1.20"`，需要 MiniMax Code 3.1.20 或更高版本。企查查 Connector 是可选的：只手工录入也能完整使用；首次从 Connector 拉取时，MiniMax Code 会请求你在授权提示里允许访问。

## 使用方式

- **公司列表**：批量录入公司名称（自动去重）、单条新增、搜索、按风险等级或场景筛选，顶部是 KPI 汇总。
- **公司详情**：结构化合作结论、数据来源与完整性、工商基本信息、经营与股权、经营与司法风险要点、舆情要点、人工补充风险、备注和评分明细。可在此编辑工商信息、拉取企查查数据（核心四项必选，另六项可选）、增删人工风险项、预览并复制报告、导出或删除公司。
- **横向对比**：最多选择五家公司，查看对比表与结论摘要。
- **评估口径与数据源**：展示评分规则、等级映射和数据通道现场状态。

## 风险等级

| 分数 | 等级 | 合作建议 |
| --- | --- | --- |
| 0–9 | 低 | 建议合作 |
| 10–19 | 中低 | 建议合作（限定品类） |
| 20–34 | 中 | 有条件合作（限定品类 + 履约担保） |
| 35–54 | 中高 | 谨慎合作（条件苛刻才用） |
| 55 以上 | 高 | 不建议合作 |
| 无数据 | 待评估 | 待补充数据后评估 |

红线指标（失信信息、被执行人、限制高消费、终本案件、严重违法、经营异常、破产重整、注销备案、简易注销、清算信息）触发时，风险分下限为 35，等级不低于中高。

## 导出格式

报告由服务端按公司生成，下载文件名为 `<公司名>_供应商风险报告.<ext>`：

- Markdown（`.md`，默认）：完整可读报告
- JSON（`.json`）：结构化数据加评分明细
- CSV（`.csv`，UTF-8 带 BOM）：扁平指标清单

详情页另外提供预览并复制全文的兜底方式。

## Tested environment

- MiniMax Code 3.1.27，Windows 11（x64）。最低客户端版本：3.1.20（`permissions.connector`、`engines.mcode`）。
- 通过 Agent 发布并打开，Client 验收在应用内 Browser 中完成：初始空状态、批量录入并跳过重复、单条新增、编辑工商信息、快速添加与表单添加人工风险、备注在刷新后保留、报告预览、三家合成公司的横向对比、搜索与等级筛选、评估口径页的数据通道状态、导出请求返回 200、删除测试公司后刷新仍为空状态；页面控制台无报错、无失败请求、无横向溢出。
- 未验证：运行时内真实拉取企查查 Connector 数据。验收时首次调用等待 Host 的授权提示约两分钟且页面内未能响应，随后触发前端 120 秒超时。请连接企查查 Connector 并允许访问后重试拉取。另外未确认：导出文件下载后最终落盘位置（HTTP 响应为 200，浏览器已开始下载）。

## Data & access

- **文件**：只读取随包携带的 `miniapp/client/*` 与 `miniapp/node/*`。在 Host 提供的 `context.dataDir` 下读写 `state.json`（公司记录、备注、人工风险项、口径版本；通过临时文件加改名原子写入，文件损坏时保留原文件并报错）。不读取其他 Host 文件。报告在内存中生成后经 HTTP 返回，应用自身不写导出文件。
- **网络**：无对外请求。只在 Host 提供的 `context.listen` 地址上用 `node:http` 提供页面和自有 JSON 接口。外部公司数据只经 Host 的 Connector 代理获取。
- **进程**：不启动子进程。
- **Agent 轮次**：无。**读取会话**：无。
- **工具与 Connector**：通过 `context.connector.list` / `context.connector.call` 调用 `qichacha` Connector。用到的工具：`get_company_by_query`（名称锚定），核心 `get_company_registration_info`、`get_company_risk_scan`、`get_company_related_risk_scan`、`get_news_sentiment`，可选 `get_company_profile`、`get_shareholder_info`、`get_actual_controller`、`get_key_personnel`、`get_qualifications`、`get_taxpayer_qualification`。某维度被拒绝或额度不足时显示为「未取得」而非「无记录」。
- **麦克风、摄像头、通知**：未使用。
- **读取 Host 导航**：否。
- **处理的文件扩展名**：未通过 `fileHandlers` 声明；报告以 `.md`、`.json`、`.csv` 下载形式提供。
- **状态存储**：`context.dataDir` 下的 `state.json`；页面自己的 `localStorage` 以 `vendor-dd-view-v1` 保存视图偏好（筛选条件、当前标签）。
- **前端资源**：不加载外部脚本、字体、图片或统计代码，只用随包文件。

## 文件

```text
.minimax-plugin/plugin.json    插件清单
package.json                   Mini App 声明
catalog.json                   社区目录元数据（en / zh-CN）
icon.png                       插件图标
LICENSE                        MIT
miniapp/miniapp.json           载荷根目录、Node 入口、页面路由、权限
miniapp/client/index.html      页面骨架
miniapp/client/app.js          前端逻辑（hash 路由、表单、对比、导出）
miniapp/client/styles.css      样式（使用宿主主题变量）
miniapp/node/server.mjs        Node 入口：start(context) -> { dispose }
miniapp/node/store.mjs         原子 JSON 状态存储与校验
miniapp/node/scoring.mjs       确定性评分口径 v1.0
miniapp/node/report.mjs        Markdown / JSON / CSV 报告生成
miniapp/node/qichacha.mjs      企查查 Connector 拉取与字段归一
miniapp/node/host-connector-value.mjs  Connector 返回值解码
miniapp/node/miniapp-api.ts    运行时上下文的类型声明（不参与运行）
```

## License

[MIT](./LICENSE)
