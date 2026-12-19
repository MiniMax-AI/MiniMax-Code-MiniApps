# 番茄钟 (`pomodoro-timer`)

面向 MiniMax Code 的专注计时器。专注段(默认 25 分钟)与短休息、长休息循环切换,任务清单把当前
正在做的事显示在表盘上,今日专注统计记录你真正投入的时间。全部在本地运行:不需要账号,不联外网,
没有服务端。

[English](./README.md)

## 安装

把本目录(含隐藏的 `.minimax-plugin/`)复制到 MiniMax Code 的插件目录,命名为 `pomodoro-timer/`
(默认是 `~/.minimax/plugins/pomodoro-timer/`;具体位置见根 README 的 Install 一节)。重启
MiniMax Code 后对 Agent 说「打开番茄钟」即可。页面会在 File Panel 中打开,也可以弹出成独立窗口。

## 功能

- **专注 / 短休息 / 长休息**循环。满 4 个专注段进入长休息,表盘下方的小圆点显示当前进度。
- **不会走偏的倒计时**:Node 服务下发的是绝对结束时间,切标签页、休眠,甚至宿主回收运行时,
  剩余时间都不会算错。
- **任务清单**:添加任务、勾选完成、点击文字把它设为表盘上的当前任务、删除、清除已完成。
- **今日专注统计**:完成番茄数、专注分钟数、完成任务数,并带清零按钮。
- **设置**:专注 / 短休息 / 长休息时长、长休息间隔的番茄数、结束后自动开始下一段、结束提示音、
  桌面通知。
- **深浅色主题**,默认跟随系统,也可手动切换。
- **键盘操作**:`Space` 开始与暂停,`R` 重置,`1` / `2` / `3` 切换模式。焦点在按钮上时,
  `Space` 激活的是那个按钮。

## 测试环境

- MiniMax Code 3.1.24,Windows 11(x64)。从本目录安装,通过 Agent 打开,页面正常渲染。
- 客户端验收覆盖:初始渲染与结构;开始、暂停、重置、跳过与模式切换;跑完一整分钟专注段后自动
  进入短休息且统计同步更新;任务的添加、完成、设为当前与删除;空状态;设置弹窗保存新时长;深浅
  两套主题;键盘操作;以及刷新页面后倒计时继续准确。控制台与网络日志干净。
- 未验证:macOS 与 Linux 客户端、弹出窗口的实际尺寸、桌面通知横幅是否真的弹出(权限申请流程
  已走通,但未观察到横幅)。

## 数据与权限

- **文件**:Node 入口只读取自己的 `miniapp/client/` 资源;向宿主注入的 `dataDir` 写一个
  `state.json`,采用「临时文件 + rename」保证写入中断也不会损坏数据。页面把主题选择存在浏览器
  `localStorage`。
- **网络**:无。Mini App 不访问任何外部站点。
- **进程**:不派生任何子进程。
- **Agent 运行**:无。Mini App 不会发起 Agent 运行。
- **读取的会话**:无。
- **调用的工具与连接器**:无。
- **麦克风 / 摄像头**:未使用。
- **通知**:使用,已在 `permissions.device` 中声明 `["notifications"]`。应用会向浏览器申请权限,
  段落结束时弹出系统通知。在插件详情里关掉该开关后应用照常运行,只是不再显示通知。
- **Host 导航读取**:未使用。
- **处理的文件扩展名**:无。
- **状态位置**:计时器、任务与统计存在宿主提供的 `dataDir`;主题选择存在浏览器 `localStorage`。
  不会上传任何内容。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
miniapp/miniapp.json          运行时负载根、Node 入口、页面路由、权限声明
miniapp/client/index.html     /dashboard 上的页面
miniapp/client/app.css        样式与 --mcode-* 主题变量
miniapp/client/app.js         计时、任务清单、设置与 API 调用
miniapp/node/server.mjs       Node 入口:start(context) → { dispose }
icon.png                      插件图标
catalog.json                  用于生成根 README 表格的目录条目
```

## 许可

[MIT](./LICENSE)
