# SuperFastSearchFile 超级快速检索文件

[English](README.md) | 简体中文

MiniMax Code 内的 Windows 本地文件检索工作台：并行扫描整块硬盘，按通配符模式快速检索，再用
关键词与高级筛选即时缩小范围，可预览文件、移动选中文件（支持撤销）、导出结果，并在确认后把
选中文件删除到 Windows 回收站。

扫描、匹配、预览、移动、撤销、导出与删除到回收站都由单独的原生引擎 `sfsf-daemon.exe` 执行，
本插件包**不包含**该可执行文件。Mini App（页面 + Node 桥接）从你提供的本机路径启动引擎，通过
stdio JSON-RPC 通信，并在宿主分配的监听地址上提供页面。

## 功能

- **并行扫描硬盘**：可同时扫描多块磁盘，每盘一个线程并行遍历；实时显示进度、耗时、平均每项
  耗时、实时速度与峰值速度。
- **通配符检索**：支持 `*` 与 `?`；多个模式用 `;`、`,`、`|` 或空格分隔；含 `/` 或 `\` 的模式
  按相对路径匹配；大小写不敏感。
- **关键词与高级筛选**：关键词框按完整路径匹配（空格分隔为 OR）；高级筛选支持大小区间（MB）、
  修改时间区间、仅含/排除扩展名、路径包含/排除。筛选只在当前结果集上重建视图，不重新扫盘；
  非法值会提示并忽略。
- **虚拟结果列表**：每行显示文件名、大小、修改时间、完整路径与引擎实测的单文件访问耗时；点击
  列头排序；可用复选框、单击、`Ctrl` 多选、`Shift` 范围选、`Ctrl+A` 全选、反选或清空。
- **文件预览**：文本/代码显示前 64 KiB（超限或非 UTF-8 会提示），图片最大 20 MB；其他类型
  提示不支持，可用默认程序打开。列表可选开启图片缩略图。
- **移动与撤销**：移动前弹出确认框，应用内目录选择器，同名自动重命名 / 跳过 / 覆盖三种策略，
  支持进度与取消；最近一次成功移动可撤销（重启后仍可撤销），撤销有自己的冲突策略。
- **删除到回收站**：确认弹窗列出待删文件、总大小与回收站可恢复提示，默认焦点在「取消」；删除
  使用 Windows 回收站（`SHFileOperationW`），不是永久删除。
- **操作历史**：自动记录最近 30 条移动 / 撤销 / 删除（结果计数与日志路径），重启后仍在，可一键
  清空。
- **搜索方案**：最多保存 50 个命名方案，并记录最近 12 次扫描，持久化保存。
- **复制与导出**：复制选中文件的完整路径；把选中项或当前视图导出为 CSV（UTF-8 BOM、中文表头）、
  JSON 或 TXT。
- **右键菜单与键盘**：预览、打开文件、打开所在文件夹、在资源管理器中选中、复制完整路径 /
  文件名 / 选中列表、移动、删除、属性；方向键、`Space`、`Enter`、`Delete`、`Ctrl+C`、`Ctrl+A`。
- **主题**：跟随系统、白天模式、夜晚护眼，外加 5 套低饱和护眼配色（豆沙绿、暖阳米、静海蓝、
  暮云紫、晨雾粉），选择记在 `localStorage`。
- **引擎设置**：在页面里配置、切换、重新探测引擎路径，查看默认安装位置与探测结果。

## 运行要求

- **Windows x64**：仅提供并验证了 Windows x64 的 `sfsf-daemon.exe`（删除到回收站依赖 Win32
  `SHFileOperationW`）。页面与探测逻辑包含 macOS / Linux 分支，但没有提供也未验证对应引擎。
- **MiniMax Code 3.1.2 或更高**（清单声明了 `surface.window`，自 3.1.2 起支持）。已在
  3.1.30.266 测试，见[测试环境](#测试环境)。
- **引擎 `sfsf-daemon.exe`**（引擎版本 v0.1.0，Windows x64，2,189,824 字节，约 2.09 MB）——
  需另行下载，见下节。

## 引擎准备

本插件包不包含引擎。应用不会自动下载或更新引擎，请自行从本项目的 GitHub Releases 下载：

- 发布页：<https://github.com/beijinghulei139/SuperFastSearchFile/releases/latest>
- 资产：`sfsf-daemon.exe`
- SHA-256：`4ccd5febcc3fa4ab94e0830b85ad6ee50957e5bbe052a56cc27c6ac775d8334a`

把可执行文件放在以下任一位置：

1. **默认安装位置（推荐）**：`%LOCALAPPDATA%\SuperFastSearchFile\sfsf-daemon.exe`
2. **环境变量 `SFSF_DAEMON`** 指向该可执行文件。
3. **任意其他路径**：首次打开页面时在「需要连接本机引擎」卡片填写完整路径，之后也可以在引擎
   设置弹窗里修改。

Node 桥接按以下顺序探测并启动第一个存在且握手成功的候选：已保存路径（插件数据目录下的
`engine-config.json`）→ `SFSF_DAEMON` → 默认安装位置 → `PATH` 中的 `sfsf-daemon.exe` /
`sfsf-daemon`。选中的路径会保存到 `engine-config.json`。没有引擎时页面仍可打开并显示连接卡片。

## 安装与打开

1. 在 MiniMax Code 中安装本插件包（插件市场或本地安装），并按上节准备好引擎。
2. 从插件列表打开 **SuperFastSearchFile 全盘文件检索**，或直接对 Agent 说，例如「打开
   SuperFastSearchFile，扫描硬盘上的 *.log 文件」。
3. 在左侧栏勾选磁盘、输入通配符后点击扫描；再用关键词、高级筛选或右键菜单精简结果。界面仅
   提供简体中文。

插件包内已包含构建好的运行文件（`miniapp/` 下的 HTML、CSS、JS 与 Node 入口），安装与运行 Mini
App 无需构建。引擎是同一源码仓库（<https://github.com/beijinghulei139/SuperFastSearchFile>）
中的 Rust 原生程序，构建说明见该仓库 README，使用本插件包不需要自行构建。

## 截图

所有截图均使用为本 README 创建的合成测试数据（`SFSF-DEMO-*` 文件，内容为虚构），不含个人文件。

![主界面：在 G: 盘用通配符 SFSF-DEMO-* 扫描，列出 5 个合成演示文件](docs/screenshots/01-main.png)

*主界面：在 G: 盘用通配符 `SFSF-DEMO-*` 扫描——遍历 18.1 万个文件项 + 1.8 万个目录，命中 5 个
合成演示文件。*

![文件预览：在预览弹窗中显示合成的销售报告文本文件](docs/screenshots/02-preview.png)

*文件预览：文本与代码文件显示前 64 KiB；标题区显示大小、修改时间与完整路径。*

![底栏上方展开的主题菜单，含 8 个主题选项](docs/screenshots/03-themes.png)

*主题菜单：跟随系统、白天模式、夜晚护眼，以及 5 套低饱和护眼配色。*

![删除确认弹窗：3 个合成文件、合计大小、回收站提示，默认焦点在取消](docs/screenshots/04-delete-confirm.png)

*删除确认弹窗：选中数量与合计大小、回收站提示、待删文件列表，默认焦点在「取消」。*

## 测试环境

作者在以下环境测试：

- **MiniMax Code 3.1.30.266**，**Windows 10.0.26300**（x64）：插件包可安装并打开；扫描、关键词
  与高级筛选、文件预览、移动与撤销、删除确认、搜索方案与最近搜索、操作历史、复制 / 导出、右键
  菜单、主题切换与引擎设置均已实际验证，控制台无报错。
- **引擎 v0.1.0**（`sfsf-daemon.exe`，2,189,824 字节）：发布二进制由本仓库 Rust 源码通过
  `build.ps1 -Release` 构建；`cargo test` 全部通过（`sfsf_core` 23 passed / 1 ignored，
  `sfsf-daemon` 8 passed）。
- **页面与主题验收**另外使用本地回环测试服务（加载同一份 `miniapp/` 文件并连接真实引擎进程）
  完成：检查 5 套护眼配色、主题菜单的键盘导航以及刷新后保持选择。
- **速度样例**（作者机器，G: 盘，2026-12-28）：截图中的这次扫描遍历 18.1 万个文件项 + 1.8 万个
  目录耗时 4.7 秒（平均 25.8 微秒/项，实时 3.9 万项/秒，峰值 5.6 万项/秒）；同一块盘较早的热缓存
  测试达到 2.5 秒（18.5 万项，平均 13.5 微秒/项，峰值 13 万项/秒）。关键词与高级筛选只在已有
  结果上重建视图，不重新扫盘。

未验证：

- macOS / Linux 宿主机，以及任何非 Windows 引擎（未提供）。
- 在页面中点击删除确认弹窗的最终「确认删除」按钮（确认弹窗、默认焦点在取消、`Esc` 行为与删除
  API 已由自动化测试与接口探针覆盖；为避免误删测试文件，未做最终点击）。
- 页面里打开外部程序（打开文件 / 在资源管理器中选中）、非 UTF-8 文本提示、超过 20 MB 图片
  提示。
- 简体中文以外的界面语言。

## 数据与访问

本应用会读取整盘元数据，并可能移动、导出、删除文件，因此它触及的全部内容都列在这里。所有处理
都在本机完成。

### 读取的文件

- **扫描的磁盘与目录**：引擎读取你勾选磁盘及遍历目录的目录项与元数据（名称、完整路径、大小、
  修改时间）。默认排除列表跳过 `$recycle.bin`、`system volume information`、`windows`、
  `program files`、`program files (x86)`、`programdata`、`appdata`、`node_modules`、`.git`、
  `.svn`、`target`；可在左侧栏删除其中的项。
- **磁盘与目录列表**：Node 桥接用 `fs.access` 检查 `A:\`–`Z:\` 以列出磁盘，并为目标目录选择器
  与默认导出目录建议列出目录名（按顺序检查 `~/Downloads`、`~/Desktop`、`~`）。
- **文件内容**：仅针对你预览的那个文件——引擎读取文本/代码的前 64 KiB，或最大 20 MB 的图片；
  开启「图片预览显示」时还会读取图片缩略图。任何文件内容都不会离开本机。
- **自身资源与状态**：从插件目录读取 `miniapp/client/index.html`、`app.css`、`app.js` 与
  `icon.png`；从 `context.dataDir` 读取下表中的状态文件。

### 写入到 `context.dataDir` 之外的文件

- **移动**：把选中的文件移动（不是复制）到你选择的目标目录，并按所选策略重命名、跳过或覆盖
  同名文件。目标目录中会生成移动日志
  `_superfastsearchfile_move_log_<YYYYMMDD_HHMMSS>.txt`。
- **撤销**：把最近一次成功移动的文件还原到原目录，并在第一个原目录生成
  `_superfastsearchfile_undo_log_<YYYYMMDD_HHMMSS>.txt`。
- **删除到回收站**：把确认后的选中项通过 `SHFileOperationW` 送入 Windows 回收站；在清空回收站
  之前仍可恢复。
- **导出**：把 `sfsf_export_<scope>_<timestamp>.<ext>`（`.csv`、`.json` 或 `.txt`）写入你选择的
  目录；CSV 为 UTF-8 带 BOM、中文表头。
- 不会把任何文件复制进插件包本身；引擎可执行文件留在你放置的位置。

### `context.dataDir` 中的状态

| 文件 | 内容 |
| --- | --- |
| `engine-config.json` | 已连接引擎的 `daemonPath`，原子写入（临时文件 + 重命名）。 |
| `search-state.json` | 已保存搜索方案（最多 50 个，同名覆盖）与最近 12 次扫描；每项包含扫描选项（通配符、关键词、排除项、筛选、磁盘）。原子写入。 |
| `undo-state.json` | 最近一次移动的撤销计划（文件对、覆盖策略、日志路径），通过 `SFSF_STATE_DIR` 交给引擎；全部撤销后删除。 |
| `operation-history.json` | 最近 30 条移动 / 撤销 / 删除记录（操作、摘要、计数、是否成功、日志路径），通过 `SFSF_STATE_DIR` 交给引擎；清空操作历史后删除。 |

Node 进程启动引擎时把环境变量 `SFSF_STATE_DIR` 设为 `context.dataDir`，因此引擎把
`undo-state.json` 与 `operation-history.json` 写在该目录。

### 启动的进程

- **`sfsf-daemon.exe`**：以**无命令行参数**启动，`cwd` 为可执行文件所在目录，环境变量继承并
  附加 `SFSF_STATE_DIR`，stdin/stdout/stderr 为管道，用于行分隔 JSON-RPC。Mini App 释放时
  停止该进程；握手超时或进程退出会把引擎标记为断开。页面切换到其他引擎路径时会先停止旧进程
  再启动新进程。
- **引擎探测**对上述候选路径使用 `fs.stat`，不启动 shell，也不运行查找命令。
- **打开文件与文件夹（仅在你点击页面右键菜单 / 弹窗时）**：Windows 为 `explorer.exe <target>`
  （打开所在文件夹 / 打开文件）、`explorer.exe /select,<target>`（在资源管理器中选中）；
  macOS 为 `open <target>`、`open -R <target>`；Linux 为 `xdg-open <target>`——参数以数组传递，
  不经过 shell。

### 网络

- **没有任何对外请求。** Node 桥接仅用 `node:http` 监听 `context.listen.host` /
  `context.listen.port`，在该监听上提供页面与 `/api/*` 路由。页面只调用同源路由；脚本与样式
  来自插件包，不使用 CDN、远程字体或第三方资源。引擎通过 stdio 管道通信，不经过网络套接字。
- 没有遥测、统计、更新检查或对任何其他主机的请求。页面只展示引擎路径，不会去取下载链接；下载
  引擎是你在浏览器里手动完成的步骤。

### Agent、会话、工具与设备

- **Agent 回合**：无。未声明 `permissions` 或 `agentAccess`，应用从不调用 `window.miniapp.agent`。
- **读取会话**：无。
- **工具、Connector、MCP**：无。`plugin.json` 的 `apps`、`mcpServers`、`skills` 均为空；
  `miniapp.json` 的 `mcpEndpoints` 为 `[]`。
- **麦克风、摄像头、通知**：无；不使用 `getUserMedia` 与 `new Notification`。
- **当前宿主页面**：不读取；未声明导航权限。
- **文件处理程序**：无；不认领任何文件扩展名。

### 剪贴板与浏览器存储

- **剪贴板**：复制路径或文件名时在你的操作下调用 `navigator.clipboard.writeText`；应用不读取
  剪贴板。
- **`localStorage`** 只存视图与弹窗偏好：`sfsf.theme`、`sfsf.showImagePreview`、
  `sfsf.targetDir`、`sfsf.policy`、`sfsf.undoPolicy`、`sfsf.exportDir`、`sfsf.exportFormat`。
  其中 `sfsf.targetDir` 与 `sfsf.exportDir` 是你选择的目录路径，其他是主题 id 与选项值。浏览器
  存储中不保存文件列表或搜索结果。

### 限制

- **引擎是单独的下载项**，仅支持 Windows x64；没有引擎时插件包无法扫描、移动或删除。
- **破坏性操作**：移动、覆盖与删除回收站会作用于真实文件。移动与删除弹窗都需要确认；覆盖同名
  文件会替换已有文件。确认前请检查选择摘要。
- **撤销只覆盖最近一次成功移动**（持久化在 `undo-state.json`），下一次移动会替换它。删除到
  回收站只能通过 Windows 自己的回收站恢复。
- **移动 / 撤销日志按设计留在目标目录旁**；不需要时请手动删除。
- **每个宿主实例同一时间只启动一个引擎子进程**；Mini App 不可见时宿主可能停止 Node 进程，引擎
  随之停止。
- **界面仅提供简体中文。**

## 第三方组件

本插件包只包含项目自己的代码（MIT，见 `LICENSE`）：纯 HTML、CSS、JavaScript，以及一个仅使用
Node 内置模块（`node:http`、`node:child_process`、`node:fs`、`node:path`、`node:os`）的
Node ESM 入口。不包含 `node_modules`、第三方 JavaScript 库、字体或图片。另行下载的
`sfsf-daemon.exe` 由同一仓库的 Rust 源码构建，采用相同的 MIT 许可证。

## 许可证

[MIT](./LICENSE) © 2026 北京胡磊
