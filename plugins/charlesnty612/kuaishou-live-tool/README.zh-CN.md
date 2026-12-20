# 快手直播助手（Kuaishou Live Assistant）

一个面向快手直播卖家的桌面式中控面板，以 Mini App 形式重做为左侧导航、七个分页的界面。
覆盖账号授权与登录态校验、选品（关键词搜索 / 链接导入 / 本地商品库 / 固定商品区）、自动添加
商品、自动更换商品、自动跟播助手、本地运行日志，以及由 MiniMax Code 宿主自带订阅模型驱动的
可选 AI 自动回复。

这是个人自用的单用户工具，通过本机 Chrome/Edge 会话操作快手商家直播网页。**仅支持 Windows**。
任务仅在 Mini App 运行期间执行。

## 安装与打开

在本仓库路径下通过 MiniMax Code 安装本包，然后按名称（"快手直播助手"）或示例问题
"打开快手直播助手"打开。页面入口为 `/dashboard`。

首次使用前请在本机安装 Google Chrome 或 Microsoft Edge。可在应用内扫码添加快手商家账号，
或导入浏览器导出的 cookie JSON。登录态只存于本机数据目录。

## 测试环境

- MiniMax Code 3.1.23，Microsoft Windows 11 专业版（build 26200）x64。
- 本包声明 `engines.mcode: ">=3.1.20"`；请使用不低于该版本的客户端。
- 在本 AI 版本上重跑门禁：`node scripts/test-all.mjs` / `npm test`
  （82 个测试文件、1,117 项断言、7 项结构检查，0 崩溃 / 0 失败用例集），其中包含对随包
  `playwright-core` 实际拉起的进程 `argv`（默认有头与无头模式）的校验，确认不含 `--no-sandbox`。
- 宿主 Agent API 已验证：宿主接受 `permissions.agent: ["run"]`；`agent.models()` 返回真实的订阅
  模型列表；一次 `context.agent.run` 连通性冒烟回合返回 `status: finished`、文本 `SMOKE_OK`。
  本次使用的模型为 **MiniMax-M4**。这仅是 Agent API 连通性检查，未使用真实账号与真实弹幕完成
  整条直播自动回复链路。
- 未做视觉验证：声明窗口 1180x820 下的左侧竖排导航。验收所用聊天内浏览器视口固定为
  584px，侧栏折叠为顶部横条；未取到真实宽窗口截图。>=681px 的侧栏布局仅有 CSS 源码依据。

## 数据与访问

- 读写文件：在宿主提供的 `dataDir`（仅独立启动时回退到 `<pluginRoot>/.local-data`；不支持任何
  环境变量把数据根目录重定向到其外部）下：`state.json`、`stats.json`、`catalog.json`、
  `collection.json`、`reply.json`、`jobs.log`、`logs/`、`secrets/`、`auth-profiles/`、
  `backend-profiles/`。`state.json` 同时保存 AI 自动回复设置（提示词、触发/排除关键词、限频、
  所选模型、是否自动发送）。登录 cookie 以明文写入 `secrets/` 并收紧文件权限；`backend-profiles/`
  为首次打开后台时创建的账号专属浏览器 profile。
- 网络主机：`login.kwaixiaodian.com`、`cps.kwaixiaodian.com`、`zs.kwaixiaodian.com`，
  以及商家直播页面用到的快手直播助手网关。不访问其他网络目标，不向作者上传数据。Node 进程不
  运行任何自有服务：没有自建后端、遥测、更新检查或统计上报。
- 启动的进程：本机 Chrome 或 Edge，经随包 `playwright-core`（`chromium.launchPersistentContext`）
  以持久化 profile（`--user-data-dir`）启动，显式传入 `chromiumSandbox: true` 与一方附加参数
  `['--disable-blink-features=AutomationControlled']`（会与 `playwright-core` 内置的标准 Chromium
  启动参数合并，无头模式另附 `--headless`），参数直接以数组传入进程、不经过 shell。因已显式开启
  `chromiumSandbox: true`，实际生成的浏览器进程参数中不会附加 `--no-sandbox`，保持 Chromium
  原生沙箱开启。浏览器驱动已随包内置，无需全局 npm 安装。

### 宿主 Agent 轮次（AI 自动回复）

AI 自动回复**默认关闭**，是本包唯一会发起宿主 Agent 轮次的功能。开启后，对每一条未命中关键词
回复的弹幕，本包调用宿主内置 Agent（`context.agent.run`，以 `permissions.agent: ["run"]` 声明）
生成回复。

- 送进模型的内容：弹幕文本与观众昵称，加上你配置的提示词（或内置默认提示词），以及一段固定的
  「不要调用工具」约束。本机其他内容都不会带上。
- 使用的模型是宿主当前的订阅模型，或你从宿主经 `agent.models()` 暴露的模型列表里选的某个；
  不需要、也不使用任何外部 API Key。验收时使用的模型为 **MiniMax-M4**。
- 本包不读取宿主会话内容，也不自行调用 MCP 或 Connector 工具。提示词会要求模型不要调用工具，
  但工具审批仍由宿主把关。
- AI 自动回复可设为自动发送，或只生成候选等你逐条确认；发送结果未知时不会自动重发。AI 自动回复
  关闭时，不发起任何 Agent 轮次，页面只通过宿主分配的回环端口与自己的 Node 入口通信。

- 读取的会话：无。本包调用的 Connector/工具：无。麦克风、摄像头、通知：无。读取宿主导航：无。
- 处理的文件类型：`.json`（通过页面内 cookie 导入解析，未声明宿主 `fileHandlers`）。运行状态只存
  于本机数据目录；cookie 不进入可导出的日志或响应。

作者：[charlesnty612](https://github.com/charlesnty612)。开发仓库：
https://github.com/charlesnty612/kuaishou-live-tool

[English README](README.md)
