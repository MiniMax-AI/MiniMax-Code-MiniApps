# 《工程测量学A》期末冲刺台（`survey-exam-review`）

一门《工程测量学A》期末复习的一体化页面。四类材料放在同一个页面上，不用在笔记、题目、
课件之间来回翻：

- **26 道复习题**，每题一张答题要点卡，标明所属章节
- **14 章课件精读笔记**，含公式、限差表与案例数据
- **考试范围总表**：哪些章考、哪些不考，三张必会画图，计算题与论述题专项
- **速查表**：核心数字、常用公式与各章思考题清单——考前最后十分钟扫这一页

顶栏一个搜索框，全站检索。每道题可以标记「已掌握」，进度会保留，重开还在。

这个页面是为一门课、一个学生写的，只包含学生自己整理的复习材料：不含课件原文、不含
课堂录音、不含任何成绩或名单数据。

## 安装

把整个目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，命名为
`survey-exam-review/`（默认是 `~/.minimax/plugins/survey-exam-review/`，具体路径见仓库根
README 的 Install 一节）。重启 MiniMax Code 后，让 Agent "打开工程测量学A · 期末冲刺台"。

## 测试环境

- MiniMax Code 3.1.29，Windows 11（10.0.26300）。从工作区包发布，经 Agent 打开，页面正常
  渲染。
- 验收覆盖：总览、复习题、课件笔记、速查表四个视图；题目筛选与页内筛选；展开答题卡；
  标记「已掌握」并看到进度计数变化；刷新后进度仍在；全站搜索返回分组结果并能跳转到对应
  题目或章节；浅色与深色主题。
- 未覆盖：其他操作系统、更旧的 MiniMax Code 版本、手机或平板视口，以及同内容的单文件
  离线副本。

## 数据与权限

- 文件：只读取自身 `miniapp/client/` 载荷。向 `context.dataDir` 写入 `progress.json`
  （先写临时文件再改名的原子写）。
- 网络：无。Node 入口只在 Host 的回环地址上提供页面与一个很小的 JSON 接口，不发起任何
  外部请求。
- 进程：无。
- Agent 运行、读取会话、调用的工具与 Connector：无。
- 麦克风、摄像头、通知：无。
- 读取 Host 导航：无。
- 状态：已掌握题目的进度，存在 `context.dataDir/progress.json`，并镜像到页面的
  `localStorage`；页面另外把当前视图、当前章节、展开的答题卡和主题存在 `localStorage`。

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
