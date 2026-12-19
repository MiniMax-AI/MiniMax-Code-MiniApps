# 柯基桌宠（`corgi-pet`）

一只像素风柯基，以透明小窗常驻桌面，它的作用是**提醒你按时吃饭、喝水、休息和活动**：
到了吃饭、喝水、午睡、玩球的时刻，它会在头顶弹出气泡，叫你一起。时间和频率都可以自己设置
（默认：每天 11:58 吃饭一次、持续 1 分钟，每隔半小时喝水一次、持续 10 秒，13:00–13:30 午睡，
每隔 45 分钟玩一次球、持续 1 分钟）。其余时间它安静待着，同时会跟随 MiniMax Code 的任务状态
做出反应：任务在跑时坐下，任务完成时回头看，有任务等你回答时进入等待姿势。

吃饭时它会一直低着头，每隔 15 秒才抬一次头。

图集是为本包原创绘制的像素素材，无项圈、无尾巴。

![柯基桌宠](screenshot.png)

## 安装

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，并命名为
`corgi-pet/`（默认是 `~/.minimax/plugins/corgi-pet/`；仓库根 README 的 Install 一节说明了该目录
的位置）。重启 MiniMax Code，然后让 Agent 打开「柯基桌宠」。

无需任何配置。吃饭、喝水、午睡、玩球的时间和频率都可以在应用自己的设置面板里改，
也可以把桌宠从侧边栏弹出成独立的置顶小窗。

## 测试环境

- MiniMax Code 3.1.24，Windows 11（x64，内部版本 10.0.26300）。从本目录本地发布，通过 Agent
  打开，并弹出为独立的透明置顶窗口；桌宠正常渲染，任务面板能显示正在运行的会话。
- 已验证：每个作息时段都会切换到对应动作（吃饭、喝水、午睡、玩球）；作息与外观设置在重载后
  仍然保留并恢复为设定值；侧边栏与桌面浮窗两种模式切换正常；页面控制台没有报错和警告。
- 未验证：macOS、从社区插件目录安装，以及导入第三方图集。

## 数据与权限

- 文件：只读取本包内的文件（`miniapp/client`，含内置的 `pets/corgi-pet` 图集）。在
  `context.dataDir` 内写入 `preferences.json`、`pets/<id>/` 以及临时使用的 `.staging/` 目录。
  不读取任何宿主文件，也不读取本包与自身数据目录之外的任何文件。
- 网络：无。唯一的服务器是宿主为该轻应用启动的回环 HTTP 服务。
- 进程：不创建任何子进程。
- Agent 回合：不运行任何 Agent 回合，也未声明 `agent` 权限。
- 读取的会话：通过 `permissions.session: ["read"]` 使用 `session.list()`、`session.get(id)` 与
  `session.observe({ all: true })`，只取会话标题、状态和最终回复文本用于展示任务提醒；
  不会写入、回答或继续任何会话。
- 工具与连接器：不调用任何工具，未声明任何连接器。
- 麦克风与摄像头：不使用。
- 通知：不使用。提醒是绘制在轻应用窗口内部的应用内卡片。
- 宿主导航：不读取，不关心当前处于哪个宿主页面。
- 文件扩展名：不处理，未声明 `fileHandlers`。
- 状态位置：外观与作息设置存于轻应用源下的 `window.localStorage`（键
  `minimax-pet.schedule.v1`）；服务端偏好存于 `context.dataDir/preferences.json`。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  轻应用声明
miniapp/miniapp.json          运行时目录、Node 入口、窗口形态与权限声明
miniapp/client/               页面、精灵播放器、作息引擎、内置图集
miniapp/node/                 Node 入口：start(context) -> { dispose }
catalog.json                  仓库目录条目
icon.png                      插件图标
NOTICE.md                     来源与署名
```

## 许可

[MIT](./LICENSE)
