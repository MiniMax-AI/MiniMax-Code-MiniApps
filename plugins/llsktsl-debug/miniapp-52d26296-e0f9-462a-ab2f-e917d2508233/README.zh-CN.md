# 每日新闻简报（`miniapp-52d26296-e0f9-462a-ab2f-e917d2508233`）

[English](README.md) | 简体中文

给 MiniMax Code 用的每日简报页：汇总境外与独立媒体的报道，排除中国大陆官方媒体，并附上来自中文维基百科的
「历史上的今天」「每日人物」和「每日一图」。页面每小时自动刷新，并标出你上次查看之后新增的条目。

## 页面内容

- **今日要闻** —— 六个新闻源的标题：BBC 中文、德国之声、法广 RFI、中央社、纽约时报中文网，以及 Google 新闻聚合。
  中国大陆官方媒体发布的条目会被剔除（依据中央与地方官方媒体名单、其域名、`XX日报` 形式和所有 `.gov.cn` 域名），
  重复条目合并，其余按时间排序。状态栏显示被过滤的条数，展开后可以看到被屏蔽的媒体名单。
- **历史上的今天** —— 中文维基百科当天日期页上的事件与节日。
- **每日人物** —— 特色条目，加上当天出生和当天逝世的人物，各带一段简介和缩略图，按年份从近到远排列。
- **每日一图** —— 维基百科当天的特色图片。

页面还支持关键词搜索、按来源筛选、主题切换（跟随系统 / 浅色 / 深色）、键盘切换标签页，以及把新条目标为已读。

## 安装

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，目录名为
`miniapp-52d26296-e0f9-462a-ab2f-e917d2508233/`（默认是 `~/.minimax/plugins/`，根 README 的安装一节说明了该目录的位置）。
重启 MiniMax Code，然后让 Agent「打开每日新闻简报」。

## 使用

页面打开后停在「今日要闻」。上次查看之后新增的条目会带「新」标记，顶部横幅显示新增数量，点「标为已读」即可清除。
页面每小时刷新一次，日期变化或本地数据过期时也会刷新；倒计时显示下次刷新时间，点「刷新」立即抓取。
某个新闻源失败时，页面会提示，其余内容照常显示。

## Tested environment

- MiniMax Code 3.1.23，Windows 10.0.26300 x64。从本目录安装，通过 Agent 打开，并在侧边栏中核对：四个标签页、
  关键词搜索、来源筛选、空状态、浅色与深色主题、键盘切换标签页、手动刷新、新条目横幅、刷新后已读状态仍在、重新打开后视图状态恢复。
- 需要 MiniMax Code 3.1.20 或更高版本，因为清单声明了 `engines.mcode`。
- 未测试：macOS，以及 3.1.23 以外的 MiniMax Code 版本。

## Data & access

- 文件：只读取自身的 `miniapp/` 载荷。向插件的 `context.dataDir` 写入 `briefing-state.json`（最近一次快照与已读状态），采用原子替换。除此之外不写任何文件。
- 浏览器存储：`localStorage` 保存视图偏好（当前标签页、筛选条件、搜索词、主题）。
- 网络：只发 GET 请求，目标为 `feeds.bbci.co.uk`、`rss.dw.com`、`www.rfi.fr`、`feeds.feedburner.com`、`cn.nytimes.com`、`news.google.com` 和 `zh.wikipedia.org`；页面从 `upload.wikimedia.org` 加载缩略图和每日一图。不需要账号或凭据，也不会向别处发送数据。
- 进程：无。
- Agent 轮次、会话与工具：无。本 Mini App 未声明任何 `permissions`。
- 麦克风、摄像头与通知：均不使用，新条目只在页面内提示。
- 打开的文件扩展名：无。不读取你当前所在的 MiniMax Code 页面，只读取宿主主题。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
miniapp/miniapp.json          载荷根目录、Node 入口、页面路由、窗口尺寸
miniapp/client/index.html     /briefing 路由提供的页面
miniapp/client/app.js         标签页、搜索、筛选、刷新计时、已读状态
miniapp/client/styles.css     布局与浅色、深色主题
miniapp/node/server.mjs       Node 入口：start(context) -> { dispose }、路由、每小时刷新
miniapp/node/news.mjs          RSS 解析、官媒过滤、去重、排序
miniapp/node/sources.mjs      六个新闻源与屏蔽名单
miniapp/node/wiki.mjs         中文维基百科：日期页、特色 feed、人物
miniapp/node/store.mjs        快照持久化到 context.dataDir
miniapp/node/http.mjs         带超时与重试的抓取小工具
miniapp/node/miniapp-api.ts   运行时上下文的类型声明；运行时不加载
icon.png                      插件图标
```

## 许可

[MIT](./LICENSE)
