# 周计划（`weekly-planner`）

运行在 MiniMax Code 里的本地周计划工具。手动录入任务、日期和优先级，按天查看安排，勾选完成，
随时看到本周完成率。所有数据都存在你自己的电脑上，不会上传到任何地方。

![周计划：本周进度面板与当天的任务列表](docs/preview.png)

[English](./README.md)

## 安装

把整个目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，命名为
`weekly-planner/`（默认是 `~/.minimax/plugins/weekly-planner/`，具体位置见仓库根 README 的
安装章节）。重启 MiniMax Code 后，让 Agent 打开「周计划」即可。

## 能做什么

- **录入任务**：填写标题、日期、优先级（高 / 中 / 低）和可选备注。
- **按天查看**：周一到周日各一个标签并显示当天任务数，可翻到上一周、下一周，或回到本周。
- **整周查看**：一周七天分组展示，每组标出当天完成情况。
- **标记完成**：勾选复选框，当天计数、本周总数和完成率立即更新。
- **编辑与删除**：任意任务都能编辑或删除，删除前会二次确认。
- **本周进度**：本周任务数、已完成数、完成率进度条和每日完成分布，常驻在页面上方。

## 测试环境

- MiniMax Code 3.1.19，Windows 11（26H2，build 26300）。以本地 Mini App 包安装，通过 Agent
  打开，页面正常渲染。
- 客户端验收覆盖：新建任务、编辑任务、勾选完成、按完成状态筛选、按天与整周视图切换、翻周、
  删除任务，并确认刷新页面后任务仍在；同时检查了浅色与深色两套主题。Node 服务也单独验证过：
  空标题、不存在的日期、非法优先级都会被拒绝，试图越出客户端目录的请求返回 404，重启后计划
  数据能读回。
- 未验证：两个窗口同时编辑同一份计划。落盘是整份文件替换，后写入的一方覆盖先写入的一方，
  不会按任务逐条合并。

## 数据与权限

- 文件：只读取自身的 `miniapp/client/*`。只写入一个文件 `tasks.json`，位于宿主提供的运行时
  数据目录（`context.dataDir`），该目录由 MiniMax Code 管理，位置对外不透明。写入是原子的
  （先写临时文件再重命名），中途被打断不会留下写坏的文件。若文件内容无法解析，会保留成备份
  并在页面上提示，而不是悄悄丢弃。
- 网络：不访问任何外部服务。页面只与自己的 Node 服务通信，走的是宿主分配的回环端口。
- 进程：不派生任何子进程。
- Agent 对话轮次：不运行。读取会话：不读取。调用工具：不调用。
- 麦克风、摄像头、通知：均未使用。读取宿主导航状态：未使用。
- 状态：任务清单存放在宿主数据目录的 `tasks.json` 里。页面只在浏览器 localStorage 中保存视图
  偏好（当前选中日期、视图模式、完成状态筛选），并在页面隐藏时写入。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
miniapp/miniapp.json          负载根目录、Node 入口、页面路由
miniapp/client/index.html     /plan 上提供的页面
miniapp/client/styles.css     样式，含浅色与深色主题
miniapp/client/app.js         页面逻辑：渲染、弹窗、接口调用
miniapp/node/server.mjs       Node 入口：start(context) → { dispose }
miniapp/node/miniapp-api.ts   运行时上下文的类型声明
icon.png                      插件图标
docs/preview.png              预览截图（合成数据）
```

## 许可

[MIT](./LICENSE)
