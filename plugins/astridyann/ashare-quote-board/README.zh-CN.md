# A股行情看板（`ashare-quote-board`）

一个极简的 A 股实时行情看板：三大指数卡片、宁德时代（300750）焦点卡（含 PE(TTM)、PB 与总市值），
以及可排序的锂电产业链自选清单。Node 入口通过 HTTPS 拉取行情并提供一个页面，页面每 20 秒自动刷新。

## 安装

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，命名为
`ashare-quote-board/`（默认 `~/.minimax/plugins/ashare-quote-board/`）。重启 MiniMax Code，
让 Agent 打开「A 股行情看板」。

## 测试环境

- MiniMax Code 3.1.24，Windows 11（10.0.26300，x64）。从本目录安装，经 Agent 打开，页面正常渲染。
- 客户端验收覆盖：三大指数与六只自选标的行情均正常渲染；点击 PE(TTM) 表头可重排表格并更新
  `aria-sort`；名称筛选可过滤到唯一一行、清空后恢复全部；刷新按钮可更新时间戳；页面控制台无报错，
  无失败请求。
- 测试网络中东方财富行情接口拒绝连接，本次由腾讯财经行情源提供数据；两个数据源在页面上所有标的的
  数值完全一致。

## 数据与权限

- 文件：读取 `miniapp/client/index.html` 并作为页面返回；在 Host 私有 `context.dataDir` 内以原子写入
  方式保存 `<dataDir>/quote-snapshot.json`（最近一次行情快照）；页面把排序与筛选条件存在浏览器
  `localStorage`。
- 网络：仅对外发 HTTPS GET 请求到 `push2.eastmoney.com`（主源）与 `qt.gtimg.cn`、
  `hq.sinajs.cn`（备源）以获取行情；不发送任何凭证，也不需要登录账号。
- 进程：不派生任何子进程。
- Agent 运行：不调用，不会话读取、工具调用与 Connector 调用。
- 麦克风、摄像头、通知：均未使用。
- Host 导航读取：未使用。
- 处理的文件扩展名：无。
- 状态：行情快照存放于 `context.dataDir`，视图偏好存放于浏览器 `localStorage`。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
miniapp/miniapp.json          运行时载荷根目录、Node 入口、页面路由
miniapp/client/index.html     /board 上返回的页面
miniapp/node/server.mjs       Node 入口：start(context) -> { dispose }
miniapp/node/miniapp-api.ts   运行时上下文的类型声明
icon.png                      插件图标
```

## 许可证

[MIT](./LICENSE)
