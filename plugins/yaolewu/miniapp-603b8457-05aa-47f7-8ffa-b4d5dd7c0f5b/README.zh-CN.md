# AI Infra 系统架构导读

[English](README.md) | 简体中文

一个 AI Infra 推理系统架构的互动导读，围绕 **Mooncake**、**NIXL**、**NCCL** 三份官方文档展开：把 KV 缓存存储、点对点数据搬运和集合通信放回同一张架构图。包含 7 个章节、4 张内嵌架构图、组件对比表、8 道闭卷自测（可写笔记）以及本地保存的学习进度。

![全景地图与阅读进度](docs/preview-home.png)

![Mooncake 章节与内嵌架构图](docs/preview-reader.png)

## 能做什么

- **全景地图**：展示章节列表、阅读进度、自测得分，以及“继续阅读”入口。
- **章节阅读**：7 个章节，带内嵌 SVG 架构图、表格和官方文档链接：
  1. 坐标系 —— 六层结构 × 控制面/数据面两个平面。
  2. Mooncake —— Transfer Engine、Store、EP & PG、Conductor 与官方文档阅读顺序。
  3. NIXL —— Transfer Agent、Memory Section、后端插件、Metadata Handler 与五步传输流程。
  4. NCCL —— 集合原语、拓扑感知、调优开关，以及它在 TP / PP / EP / DP 中的位置。
  5. 放在一起看 —— 什么场景用谁，以及三个容易混的边界。
  6. 官方文档阅读路线 —— 20 条按顺序阅读的官方文档与公开课程。
  7. 来源与边界 —— 资料清单与引用边界。
- **闭卷自测**：8 道开放题；可写答案要点，展开参考答案后标记“我答对了”或“还需要复习”。
- **学习进度**：章节与自测状态、最近阅读、笔记数量，以及带确认的重置入口。

全部内容随包提供，不发起外部请求，不运行 Agent 回合，也不需要 Connector。

## 安装与打开

1. 把本目录复制到 MiniMax Code 的插件目录（或通过 MiniMax Code 的插件导入流程安装）。
2. 在 MiniMax Code 中说“打开 AI Infra 系统架构导读”，或从插件列表中打开。页面路由为 `/dashboard`。

## 测试环境

- MiniMax Code **3.1.29**，macOS（darwin 25.5.0, arm64）。
- 需要 **MiniMax Code 3.1.20 或更高版本**（`engines.mcode: ">=3.1.20"`；页面在可用时会通过 `window.miniapp.host.ui` 读取宿主的明暗主题）。
- 已在 MiniMax Code 3.1.29 中完成验收：打开全景地图；打开章节并渲染架构图；标记章节已读；展开自测答案、填写笔记并标记答对；查看学习进度；刷新页面确认视图与数据持久化；取消重置对话框后再确认重置（随后清除了测试数据）。未观察到控制台报错或失败的请求。
- 额外本地检查：Node.js 26.4.0 接口冒烟测试（参数校验、原子持久化、重启恢复、重置）；Chromium 模拟暗色 `prefers-color-scheme` 与 390 px 窄屏，无页面级横向溢出。
- 未验证：Windows、早于 3.1.20 的宿主、读屏软件走查，以及桌面面板内真实的 Host 主题订阅（仅验证了本地 `prefers-color-scheme` 模拟）。

## 数据与访问

- **声明的权限**：无（`miniapp/miniapp.json` 未声明 `permissions`）。
- **读取的文件**：Node 入口启动时读取 `miniapp/client/` 下的静态文件（`index.html`、`app.mjs`、`styles.css`、`guide-content.mjs`），之后从内存提供。
- **写入的文件**：在宿主提供的 `context.dataDir` 中写入 `progress.json`（章节已读标记、最近阅读章节与时间、每题判定 `correct`/`review`、最多 4000 字笔记）。采用临时文件 + 重命名原子写入；无法解析时改名为 `progress.json.corrupt-<timestamp>` 并使用新状态。
- **浏览器存储**：`localStorage` 键 `infra-guide.prefs.v1` 只保存视图偏好（当前视图、章节、滚动位置），用于刷新后恢复视图。
- **网络**：Node 与页面代码都不发起对外请求。点击章节里的外链会在新标签打开官方文档（域名：github.com、kvcache-ai.github.io、docs.nvidia.com、arxiv.org、usenix.org、lmsys.org、docs.vllm.ai、developer.nvidia.com、github.io）。
- **子进程**：无；只有一个 `node:http` 服务监听 `context.listen`。
- **Agent / 会话 / 工具 / Connector**：均未使用。
- **设备 / Host**：不使用麦克风、摄像头、通知、文件处理器；不读取 Host 导航。页面可选订阅只读的宿主主题（`window.miniapp.host.ui`）。
- **状态位置**：持久状态在 `context.dataDir/progress.json`，插件包内不保存运行时状态。

## 许可

MIT，见 [LICENSE](LICENSE)。
