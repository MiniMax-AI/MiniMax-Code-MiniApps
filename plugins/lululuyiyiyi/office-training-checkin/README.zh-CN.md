# 办公摸鱼锻炼（`office-training-checkin`）

上班摸鱼时间也能练的久坐自救打卡。基础 13 项 + 加强组 9 项（圆肩驼背 / 骨盆前倾），全部站姿或坐姿，
不用器械。每个动作都有动画示意、分步做法和跟练播放器（计数或计时）。页面记录今日进度、连续
天数、近 4 周日历、颈椎与腰背感受趋势、45 分钟久坐提醒，并支持导出 CSV。

[English](./README.md)

![浅色主题](./docs/screenshot-light.png)

## 安装

把整个目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，命名为
`office-training-checkin/`（默认是 `~/.minimax/plugins/office-training-checkin/`）。重启
MiniMax Code 后，让 Agent「打开办公摸鱼锻炼」。

## 使用

- 在动作旁边勾「今日已做」，或点「跟练」进入带倒数、计数和提示的跟练。
- 「跟练今日全部」播放全部基础动作（约 13 分钟），每完成一个自动打勾；「跟练本组」只播一组。
- 记录颈椎僵硬和腰背酸胀（1–5）与可选备注，趋势图显示近 14 天。
- 日历显示近 4 周；基础 13 项里完成 8 项即算当日打卡。
- 「久坐提醒」倒计时 45 分钟，到点弹出提示条。
- 「主题」在跟随系统、浅色、深色之间切换。
- 「导出 CSV」下载全部记录；「重置今日」在确认后清除今天的记录。

## 测试环境

- MiniMax Code 3.1.30，macOS 27.2.1（Apple 芯片）。从工作区包发布到本机，在 Mini App 标签页打开。
- 在应用内验证：首屏渲染、勾选一个动作、刷新页面后记录仍在、取消勾选、明暗主题，以及 1280
  像素、侧栏宽度和 375 像素下的布局。
- 在本地无头 Chrome（同一构建）验证：跟练播放器（倒数、计数与计时、跳过、暂停、Esc）、重置
  今日的确认框、刷新后数据仍在，以及 33 项逻辑自检。
- 未验证：CSV 下载是否真正落盘、45 分钟提醒是否到点触发、提示音（测试环境没有音频设备）。

## 数据与权限

- 读取的文件：自身的 `miniapp/client/index.html` 与 `miniapp/client/plan.mjs`。
- 写入的文件：宿主提供的 `context.dataDir` 里的一个 `state.json`。写入是原子的（同目录临时
  文件再改名）。无法解析的记录文件会改名为 `state.corrupt-<时间戳>.json` 保留，不会删除。
- 网络：无。页面只调用自己的 Node 服务（`GET /api/state`、`POST /api/mutate`、
  `GET /api/export.csv`）。
- 进程：无。
- Agent 轮次：无。读取会话：无。调用工具与 Connector：无。
- 麦克风、摄像头、通知：无。久坐提醒是页面内提示条，可选配 Web Audio 提示音。
- 读取宿主导航：无。处理的文件扩展名：无。
- 状态：打卡、感受、备注、偏好（声音、动画、主题）与视图状态（滚动位置、提醒倒计时）都存在
  `context.dataDir` 下的 `state.json`，不使用浏览器存储。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
catalog.json                  仓库 README 表格用的条目
miniapp/miniapp.json          载荷根目录、Node 入口、页面路由
miniapp/client/index.html     /dashboard 页面
miniapp/client/plan.mjs       动作库与姿势引擎，页面与 Node 服务共用
miniapp/node/server.mjs       Node 入口：start(context) -> { dispose }
miniapp/node/domain.mjs       状态校验与原子落盘
docs/screenshot-light.png     浅色主题
docs/screenshot-dark.png      深色主题
icon.png                      插件图标
```

## 许可

[MIT](./LICENSE)
