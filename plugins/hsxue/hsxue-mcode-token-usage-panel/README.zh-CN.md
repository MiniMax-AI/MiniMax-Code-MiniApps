# Token 用量统计 / Token Usage Panel

[English](README.md) | 简体中文

按时间和会话浏览你自己这台机器上 MiniMax Code 的 token 用量，并按模型与 Agent 拆分。页面只读取
MiniMax Code 本机已经在维护的运行时用量账本，从不写入。

作者：[Hsxue](https://github.com/Hsxue) · 版本：`1.0.0`

界面为中文。

*本目录未附截图：页面会显示你自己的会话标题，真实截屏会带出个人信息。*

## 能看到什么

- **概览** —— 总 token、模型调用次数、会话数，以及来自提示词缓存的 token 占比。
- **用量趋势** —— 输入、输出、缓存读取、缓存写入四项的堆叠柱状图。横轴按天；所选范围不超过
  48 小时时自动改为按小时。可切换到单项指标，也可展开数据表看精确数值。
- **会话表** —— 每一个记录过调用的会话，含标题、Agent、类型、状态、归档标记、调用次数与 token
  拆分。任意列可排序，可按标题或会话 ID 搜索，可翻页。
- **会话详情** —— 点任意一行弹出对话框，显示该会话自己的小时级分布、模型与 Agent 构成，以及最耗
  token 的 20 个轮次。
- **构成** —— 所选范围内每个模型、每个 Agent 各自占用的比例。

筛选条件包括时间范围（今日、近 7 天、近 30 天、全部、自定义日期区间）、模型、Agent，以及四个
统计口径开关：是否包含子 Agent 任务会话、是否把子任务的调用并入父会话、是否包含已归档会话、
是否包含应用隐藏的会话。

隐藏会话的口径作用于整个页面，不只是会话表：汇总数字、模型与 Agent 下拉列表、页脚计数都会排除
隐藏会话。会话详情接口同样拒绝隐藏会话，未打开该开关时不会返回它的标题。

页面全程只读，也不轮询。只有在按「刷新数据」、窗口重新获得焦点、或改动筛选条件时才会重新读取。
筛选、排序、选中的会话与主题会记在浏览器里，下次打开还在。

## 安装与使用

把整个目录复制到 MiniMax Code 数据目录下的 `plugins` 文件夹。该目录默认为用户主目录下的
`.minimax`，即：

| 系统 | 目标路径 |
| --- | --- |
| macOS | `/Users/<username>/.minimax/plugins/hsxue-mcode-token-usage-panel` |
| Windows | `C:\Users\<username>\.minimax\plugins\hsxue-mcode-token-usage-panel` |
| Linux | `/home/<username>/.minimax/plugins/hsxue-mcode-token-usage-panel` |

`.minimax` 是隐藏文件夹：Windows 资源管理器里勾选「显示隐藏的项目」，macOS 上按
`Cmd + Shift + .`。若 MiniMax Code 使用了自定义数据目录，请放到该目录下的 `plugins` 里。

不要漏掉隐藏的 `.minimax-plugin` 目录，否则插件无法被识别。重启 MiniMax Code，确认插件已启用，
然后打开「Token 用量统计 / Token Usage Panel」，或在对话里让 Agent 打开它。

不需要 API Key、不需要联网，也不需要安装任何依赖。

## 测试环境

- MiniMax Code 3.1.24，macOS 27.2.1（arm64），Node.js 26.5.0。
- 本包声明了 `surface.window`，需要 MiniMax Code 3.1.2 或更高版本。
- 客户端验收覆盖：初始视图与地标结构、浅色与深色主题、空状态、排序、搜索、分页、趋势数据表
  展开，以及会话弹窗（点击打开，Esc / 关闭按钮 / 点击遮罩层关闭，焦点进入弹窗并归还给触发行，
  Tab 停留在弹窗内，弹窗打开时背景页面不滚动）。
- 业务读取是针对真实运行时账本、通过运行中的 Node 进程完成的：所有请求均返回 `200` 与真实数据，
  浏览器控制台无报错，没有失败的请求。
- 未验证：Windows 与 Linux、通过 Marketplace 安装，以及 3.1.2 之前版本的 MiniMax Code。

## 数据与访问

- **读取的文件。** 只有一个：运行时状态数据库，路径为
  `<dataDir>/v2/sqlite/runtime-state.sqlite`，默认即 `~/.minimax/v2/sqlite/runtime-state.sqlite`。
  以**只读**方式打开（`node:sqlite` 的 `readOnly: true`），服务只发出 `select` 语句。读取两张表：
  - `local_runtime_token_usage` —— 每次模型调用一行：会话 id、Agent 名、模型、轮次 id、时间戳，
    以及输入 / 输出 / 推理 / 缓存读取 / 缓存写入的 token 数。
  - `local_runtime_sessions` —— 会话元信息：标题、Agent、类型、状态、归档与隐藏标记、父会话、
    创建时间。
- **如何定位文件。** Node 入口依次在 `MCODE_DATA_DIR`、`MINIMAX_DATA_DIR`、`MINIMAX_HOME` 环境
  变量指向的目录下，再在 `~/.minimax`、最后在 `~/.mcode` 下查找
  `v2/sqlite/runtime-state.sqlite`，取第一个存在的。
- **这依赖未公开的布局。** 读取宿主文件没有受支持的 API。上面的路径、表名与列名都是 MiniMax Code
  桌面端的实现细节，可能在没有通知的情况下改变。新版本可能移动数据库、重命名表或改变列，届时
  本包可能显示为空或报错，而不是用量。这不会破坏宿主，但数字的准确性完全取决于它所依赖的布局。
  读不到数据源时，页面会在自己的错误提示里说明这一点。
- **写入的文件。** 无。服务不会写入数据库，也不会写入磁盘上的任何文件。
- **状态存放位置。** 本面板不保存自己的持久状态，不使用 `context.dataDir`。唯一被持久化的是视图
  偏好——筛选、排序、选中的会话、主题——存在浏览器的 `localStorage`，键名为
  `mcode-token-usage.view.v1`。
- **网络主机。** 无。Node 入口不发起任何对外请求；页面只与宿主分配给本 Mini App 的回环端口通信。
- **启动的子进程。** 无。
- **Agent 轮次。** 无。面板不会运行 Agent。
- **读取的会话。** 无。它读取用量行与会话标题，从不读取会话正文。它显示的会话标题就是桌面端
  本来就存着的那一条。
- **调用的工具与 Connector。** 无。
- **麦克风、摄像头、通知。** 不使用。
- **宿主导航读取。** 不使用。
- **处理的文件扩展名。** 无。
- **声明的权限。** 无。`miniapp/miniapp.json` 未声明任何 `permissions` 授权，代码也没有调用任何
  受权限管控的 API。

## 许可证

MIT —— 见 [LICENSE](LICENSE)。
