# 《遥感数字图像处理》期末冲刺台（`rs-exam-sprint`）

一门《遥感数字图像处理》期末复习的一体化页面。四类材料放在同一个页面上，不用在笔记、题目、
课件之间来回翻：

- **22 道复习题**，每题一张答题卡：答题结构、完整答案、易错点、PPT 出处页码与考点标签
- **7 章课件精读笔记**，含公式、完整算例与勘误
- **考试范围总表**：题型与分值、七章精力分配、简答背诵清单、五套计算模板、两套论述框架、
  必背名词解释、勘误与易错点、易混概念辨析、考前三天行动清单
- **两份速查表**：核心数字与公式速查表，以及各章思考题自测清单

顶栏一个搜索框，全站检索。每道题可以标记「已掌握」，进度会保留，重开还在。

这个页面是为一门课、一个学生写的，只包含学生自己整理的复习材料：不含课件原文、不含课堂
录音、不含任何成绩或名单数据。

## 安装

把整个目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，命名为
`rs-exam-sprint/`（默认是 `~/.minimax/plugins/rs-exam-sprint/`，具体路径见仓库根 README 的
Install 一节）。重启 MiniMax Code 后，让 Agent "打开遥感数字图像处理 · 期末冲刺台"。

## 测试环境

- MiniMax Code 3.1.29，Windows 11（10.0.26300）。完整版（本发布版去掉课件原文视图）从工作区
  包发布、经 Agent 打开，各视图均在 Browser 中操作验证。
- 发布版另外单独验证：把这份副本用本地静态服务器提供，在 Browser 中逐项走查——总览与四个
  统计卡片；22 道题的章节、题型、分值、PPT 出处与考点标签；展开答题卡看到答题结构、完整答案
  与易错点；标记「已掌握」后进度计数变为 1 / 22；章节筛选、题型筛选与「只看未掌握」筛选；
  7 章课件笔记；速查表；全站搜索返回 10 处分组结果且摘要里没有残留的 Markdown 噪声；浅色与
  深色主题。控制台无报错、无警告。
- 未覆盖：其他操作系统、更旧的 MiniMax Code 版本、手机或平板视口，以及同内容的单文件离线副本。

## 数据与权限

- 文件：只读取自身 `miniapp/client/` 载荷。向 `context.dataDir` 写入 `progress.json`
  （先写临时文件再改名的原子写）。
- 网络：无。Node 入口只在 Host 的回环地址上提供页面与一个很小的 JSON 接口，不发起任何外部请求。
- 进程：无。
- Agent 运行、读取会话、调用的工具与 Connector：无。
- 麦克风、摄像头、通知：无。
- 读取 Host 导航：无。
- 状态：已掌握题目的进度，存在 `context.dataDir/progress.json`，并镜像到页面的 `localStorage`；
  页面另外把当前视图、当前章节、展开的答题卡和主题存在 `localStorage`。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
catalog.json                  仓库目录条目
README.md                     英文说明
README.zh-CN.md               本文件
LICENSE                       MIT
miniapp/miniapp.json          载荷根目录、Node 入口、页面路由
miniapp/client/index.html     /dashboard 上的页面
miniapp/client/styles.css     主题变量、布局、组件样式
miniapp/client/app.js         渲染、搜索、筛选、进度、主题
miniapp/client/content.json   复习内容
miniapp/node/server.mjs       Node 入口：start(context) -> { dispose }
miniapp/node/miniapp-api.ts   运行时上下文的类型声明
icon.png                      插件图标
```

## 许可

[MIT](./LICENSE)
