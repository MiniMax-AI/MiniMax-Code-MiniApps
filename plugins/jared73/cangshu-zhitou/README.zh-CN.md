# 仓鼠智投（Cangshu Zhitou）

[English](README.md)

MiniMax Code 的轻量行情看板：自选、A 股/美股指数与榜单、暗盘、美基、个股与 ETF 搜索、分时与 K 线、资讯，以及可选的 MCode 内置模型 AI 研判。

## 功能

- **自选**：最多保存 50 个 A 股、美股、港股、ETF 和指数标的，查看行情、添加和移除。
- **A股 / 美股**：指数、涨跌分布、榜单（A 股）、搜索；详情页含分时、5/15/30/60 分钟与日/周/月 K 线、MA5/10/20/60、成交量、MACD、资金流和相关新闻。
- **暗盘**：合约列表、行情、板块和 24 小时/UTC 资金流。
- **美基**：热门/全部基金列表、市场主题和汇率参考。
- **资讯**：7×24 快讯、自选相关新闻和 AI 今日简报。
- **AI**：详情页可运行 **AI 研判**，资讯页可运行 **AI 今日简报**，均调用 `window.miniapp.agent.run`；首次调用会请求 Agent 授权，若在插件设置里关闭权限，页面会提示 `PERMISSION_DENIED`，其余功能不受影响。

## 安装与打开

1. 把本目录（包含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 插件目录，命名为 `cangshu-zhitou/`（默认是 `~/.minimax/plugins/cangshu-zhitou/`）。
2. 重启 MiniMax Code，确认插件已启用，然后对 Agent 说“打开仓鼠智投”，或从轻应用列表打开。

需要 MiniMax Code 3.1.20 或更高版本（用到了 `permissions` 和 `window.miniapp`）。

## 测试环境

- MiniMax Code 3.1.30.266，Windows 11（x64）。
- 已确认：`npm run validate` 返回 `plugins/jared73/cangshu-zhitou: OK`、`examples/hello-miniapp: OK` 和 `repository: OK`；相同的已安装包在 MiniMax Code 中的运行状态为 `running`（Host inspect）。
- 本机 Windows 11 上 `npm test`：113 通过、2 失败、2 跳过。两个失败都是 `test/files.test.mjs` 创建符号链接时报 `EPERM`（本机账号缺少符号链接权限），与本包无关。
- 本次未验证：看板各 Tab 与交互流程（本次打包未重新点测）、提交时第三方行情接口的实时连通性，以及 AI 研判 / AI 今日简报的完整 Agent 流程（需要联网和 Agent 授权弹窗）。

## 数据与访问

- 文件：读取自身 `miniapp/client/` 资源；在 Host 提供的 `context.dataDir` 写入/读取 `watchlist.json`；不读取 Host 文件。
- 网络（Node 服务发出的 HTTPS 请求）：`api2.huangjinetf.com`（行情、榜单、暗盘、基金数据）、`hq.sinajs.cn` 与 `quotes.sina.cn`（A 股行情与 K 线）、`searchapi.eastmoney.com`、`push2his.eastmoney.com`、`search-api-web.eastmoney.com`、`np-anotice-stock.eastmoney.com`、`newsapi.eastmoney.com`（搜索、K 线、新闻与公告）。不发送用户凭据；东方财富搜索接口 URL 带的是该站点公开网页使用的固定 token。
- Agent 调用：声明 `permissions.agent: ["run"]`，页面通过 `window.miniapp.agent.run` 发起 AI 研判和 AI 今日简报；不读取会话，不调用工具或 Connector。
- 子进程、麦克风、摄像头、通知、Host 导航、文件扩展名处理：无。
- 状态：自选保存在 `context.dataDir/watchlist.json`；页面偏好保存在 `localStorage`（`yj-hero-expanded`）和 `sessionStorage`（`yj-return-tab`）。

## 许可证

[MIT](./LICENSE)
