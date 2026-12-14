# 快手直播助手（Kuaishou Live Assistant）

一个面向快手直播卖家的桌面式中控面板，以 Mini App 形式重做为左侧导航、七个分页的界面。
覆盖账号授权与登录态校验、选品（关键词搜索 / 链接导入 / 本地商品库 / 固定商品区）、自动添加
商品、自动更换商品、自动跟播助手与本地运行日志。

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
- 已验收的客户端表现：七个导航分页及其标题、浅色主题（白卡片 / 深色侧栏 / 紫色强调）、
  十个原板块均存在、分页切换机制。门禁检查通过：`node scripts/test-all.mjs` / `npm test`
  （81 个测试文件、1,093 项断言、6 项结构检查），其中包含对随包 `playwright-core`
  实际拉起的进程 `argv`（默认有头与无头模式）的校验，确认不含 `--no-sandbox`，并在
  Windows 本机完成了显式开启 `chromiumSandbox: true` 的 Chrome/Edge 无头启动冒烟验证。
- 未做视觉验证：声明窗口 1180x820 下的左侧竖排导航。验收所用聊天内浏览器视口固定为
  584px，侧栏折叠为顶部横条；未取到真实宽窗口截图。>=681px 的侧栏布局仅有 CSS 源码依据。

## 数据与访问

- 读写文件：在宿主提供的 `dataDir`（仅独立启动时回退到 `<pluginRoot>/.local-data`；不支持任何
  环境变量把数据根目录重定向到其外部）下：`state.json`、`stats.json`、`catalog.json`、
  `collection.json`、`reply.json`、`jobs.log`、`logs/`、`secrets/`、`auth-profiles/`、
  `backend-profiles/`。登录 cookie 以明文写入 `secrets/` 并收紧文件权限；`backend-profiles/`
  为首次打开后台时创建的账号专属浏览器 profile。
- 网络主机：`login.kwaixiaodian.com`、`cps.kwaixiaodian.com`、`zs.kwaixiaodian.com`，
  以及商家直播页面用到的快手直播助手网关。不访问其他网络目标，不向作者上传数据。
- 启动的进程：本机 Chrome 或 Edge，经随包 `playwright-core`（`chromium.launchPersistentContext`）
  以持久化 profile（`--user-data-dir`）启动，显式传入 `chromiumSandbox: true` 与一方附加参数
  `['--disable-blink-features=AutomationControlled']`（会与 `playwright-core` 内置的标准
  Chromium 启动参数合并，无头模式另附 `--headless`），参数直接以数组传入进程、不经过 shell。
  因已显式开启 `chromiumSandbox: true`，实际生成的浏览器进程参数中不会附加 `--no-sandbox`，
  保持 Chromium 原生沙箱开启。浏览器驱动已随包内置，无需全局 npm 安装。
- Agent 轮次：未声明 Agent 权限，业务代码也未调用 Agent API；本 Mini App 不会发起 Agent 轮次。
- 读取的会话：无。调用的 Connector/工具：无。麦克风、摄像头、通知：无。读取宿主导航：无。
- 处理的文件类型：`.json`（通过页面内 cookie 导入解析，未声明宿主 `fileHandlers`）。运行状态只存
  于本机数据目录；cookie 不进入可导出的日志或响应。

[English README](README.md)
