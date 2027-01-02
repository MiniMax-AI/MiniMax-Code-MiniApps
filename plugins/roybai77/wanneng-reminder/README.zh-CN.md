# 万能提醒

> [English](README.md) · 中文

在本机运行的日期与习惯提醒工具：管理四类提醒——证件（身份证、护照、驾照……）、常规事项（年检、续保、会员到期……）、健康打卡（喝水、久坐、跑步……）和倒计时（冲着一个截止日反复提醒）。每条提醒按你自定义的时间点和频率触发；到期日撞上周末或法定节假日时，按你设定的避让规则提前或顺延；到点由后台发送器通过飞书群机器人推送。

界面中英双语：默认英文，右上角有 **中文 / EN** 切换，选择会被记住（本地 + 设置项 `uiLang`）。

提醒里可以存照片（例如证件正反面，本地加密存储），也可以挂一张表格（xlsx / csv / json），表格会按备注里写的 `[列名]` 和 `{算式}` 取值计算。

数据全部保存在你自己的机器上。

## 安装与打开

1. 在 MiniMax Code 插件市场点击「创建」→ 「轻应用」→ 「从 Git 仓库导入」。
2. 填入包地址（若仓库里有多个包，填具体插件目录的链接）：
   `https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/tree/main/plugins/roybai77/wanneng-reminder`
3. 点「预览」核对包名、版本和来源目录，确认无误后点「导入」，再确认插件已启用。
4. 在对话框里说「打开万能提醒」，或在插件列表里点开。

也可以手动安装：把整个插件目录（含隐藏的 `.minimax-plugin/`）复制到 `~/.minimax/plugins/wanneng-reminder/`，重启 MiniMax Code。

> 本机已安装的版本插件 ID 可能与社区仓库中的不同；两者功能一致，互不影响。

## 主要功能

- **四类提醒**：证件类（身份证、护照、驾照……）、常规事项（年检、续保、会员到期……）、健康打卡（喝水、久坐、跑步……，带节奏与配额）、倒计时（到期前 N 天开始提醒，到期当天询问是否完成）。
- **多时间点提醒**：每条提醒可以设多条规则，各自指定提前天数和发送时刻。
- **周末与节假日避让**：到期日落在周末或法定节假日时，可提前或顺延到最近的工作日；证件还可以保持星期几不变（「提前到同星期」「顺延到同星期」）。
- **周末按天自定义**：设置页可勾选一周里哪几天算周末（默认周六、周日；至少要保留 1 个工作日）。周末避让与工作日判定都按它走。
- **节假日配置库**：内置四个地区预设——中国大陆、中国香港、中国台湾、新加坡（各含 2026 / 2027 年，来源为当地官方公告：gov.cn / gov.hk / dgpa.gov.tw / mom.gov.sg）。套用预设后，节假日名称可由用户自定义、可自由增删条目；每年有一个「国家/地区」字段，用来区分该年适用哪套避让规则。欢迎社区通过 PR 向 `miniapp/node/holiday-presets.json` 追加更多国家/地区。
- **周期提醒**：按月或按年循环，每期自动取表格里的下一行数据。
- **照片存档**：提醒可存证件正反面等照片，本地加密。
- **数据表格**：可挂 xlsx / csv / json，备注里用 `[列名]` 引用字段、用 `{算式}` 计算（支持加减乘除、四舍五入、向上取整、向下取整）。
- **飞书推送**：到期时由后台发送器推送到飞书群机器人。
- **批量创建模板**：填一份表格模板，让 Agent 一次性批量建好提醒（见下方「批量创建模板」）。

## 配置飞书推送

1. 在飞书群里添加「群机器人」，复制 Webhook 地址。
2. 打开万能提醒的「设置」，填入 Webhook 地址；若机器人开启了签名校验，一并填入密钥。
3. 点「测试发送」验证。

Webhook 地址和密钥使用本机主密钥加密后保存，不会出现在日志里，也不会通过 Mini App 页面明文回显。

## 后台发送器（仅 Windows）

推送依赖 Windows 计划任务：安装后系统会创建一个名为 `万能提醒-后台发送器` 的用户级任务，每 10 分钟以及每次登录时运行一次发送器。

在 macOS / Linux 上 Mini App 本身可用，但**后台推送不可用**（安装计划任务会提示「仅支持 Windows 计划任务」），只能手动在界面里触发发送。

## 通过对话操作（MCP）

万能提醒向 Agent 暴露 22 个 MCP 工具：

- **提醒**：`list_reminders`、`get_reminder`、`create_reminder`、`update_reminder`、`create_reminders_batch`、`archive_reminder`
- **备注与数据表格**：`preview_note`、`set_reminder_data_file`、`set_reminder_data_source`
- **照片**：`list_reminder_photos`、`get_reminder_photo`、`attach_reminder_photo`
- **取件、打卡与完成**：`list_due_reminders`、`ack_delivery`、`check_in`、`complete_reminder`、`get_health_progress`、`list_incomplete`
- **节假日**：`get_holidays`、`import_holidays`
- **连接与界面打开**：`get_ui_launch_info`、`set_remote_connection`

在对话里可以直接问「我最近有什么要到期」「帮我记一下护照的到期日和提前提醒时间」，Agent 会调用这些工具完成。

`get_reminder_photo` 能取到提醒里保存的照片原图，但原图只会回到调用它的那条对话里。聊天软件通道（飞书等）只能发文字，发不出图片。

## 批量创建模板

批量录入可以用 3 个中文模板和 3 个英文模板，放在插件的 `miniapp/templates/` 目录下（为保持插件包可移植，文件名只用字母数字点横线）：

| 类型 | 中文模板 | 英文模板 |
| --- | --- | --- |
| 证件 / 常规 | `Add-Reminder-Template-zh-CN.xlsx` | `Add-Reminder-Template.xlsx` |
| 健康打卡 | `Add-Health-Reminder-Template-zh-CN.xlsx` | `Add-Health-Reminder-Template.xlsx` |
| 倒计时 | `Add-Countdown-Reminder-Template-zh-CN.xlsx` | `Add-Countdown-Reminder-Template.xlsx` |

同样的 6 个工作簿也保留在项目 `doc/` 目录（原文件名：`新增提醒模板.xlsx`、`新增健康提醒模板.xlsx`、`新增倒计时提醒模板.xlsx`、`Add Reminder Template.xlsx`、`Add Health Reminder Template.xlsx`、`Add Countdown Reminder Template.xlsx`）。

按你要建的提醒类型选对应的表，填好回传给 Agent，它会按块读出内容并调用 `create_reminders_batch` 批量建好。用中文还是英文模板跟界面语言设置（`uiLang`）走：英文界面用英文模板，中文界面用中文模板。

## 隐私提示

照片原图会直接显示在对话里。用完请及时删除该对话——手机端和电脑端的对话都算；如果已经把图下载到手机里，下载的那张也一并删掉。

## Tested environment

- MiniMax Code 3.1.30 on Windows 11
- Node.js v24.13.1
- 客户端页面（Client）在 MiniMax Code 侧边栏与独立窗口中打开并操作过：新增/编辑提醒、设置避让与周期规则、上传与删除照片、挂载数据表格、保存飞书 Webhook、测试发送、MCP 工具读写提醒与读取照片。
- 后台发送器在 Windows 计划任务下实际触发并成功推送过飞书卡片。

## Data & access

**文件读写的路径**

- 主密钥：`%LOCALAPPDATA%\万能提醒\master.key`（Windows）；其它平台为 `~/.wanneng-tixing/万能提醒/master.key`。
- 设置文件：`settings.json`（飞书 Webhook、`uiLang`、周末日等）与云端连接信息 `remote.json` 和主密钥放在同一个本机目录（Windows 为 `%LOCALAPPDATA%\万能提醒\`，其它平台为 `~/.wanneng-tixing/万能提醒/`），随密钥留在本机、不进同步盘。数据目录里遗留的旧 `settings.json` 会在启动时自动迁移到这里。
- 数据根配置：`%LOCALAPPDATA%\万能提醒\data-root.txt`。该文件存在且非空时，数据根目录取其中写的路径（可指向网盘等自定义位置）。
- 数据根目录（默认 Windows 为 `文档\万能提醒`，其它平台为 `~/万能提醒`）下：`data/` 目录放五个 JSON 数据文件 `reminders.json`、`holidays.json`、`deliveries.json`、`checkins.json`、`completions.json`；`data/photos/`（加密照片）；`data/files/`（与提醒关联的数据表格）；`tools/`（发送器脚本副本与计划任务启动脚本）；`backups/`（JSON 数据文件的自动备份）。
- 随插件发布、只读：`miniapp/node/holiday-presets.json`（节假日配置库）。

**写在 `context.dataDir` 之外**：是。持久状态刻意存放在上述路径，而不是 Mini App 的 `context.dataDir`——因为计划任务要在 Mini App 运行时之外独立找到同一份数据，而 `context.dataDir` 的位置不透明且可能变化。所有 JSON 数据文件均以「写临时文件再 rename」的方式原子落盘；备份写入 `backups/` 下的时间戳目录。

**网络主机**：`open.feishu.cn`（飞书群机器人 Webhook，仅 https）。未配置 Webhook 时不发起任何对外请求。

**派生进程**：`schtasks.exe`（创建 / 查询 / 删除计划任务）、`wscript.exe` 与 `powershell.exe`（隐藏窗口启动发送器）、`node.exe`（独立发送器脚本）、`where.exe`（查找 Node 运行时）。

**Agent 轮次**：不运行 Agent 轮次，不声明 `permissions.agent`。

**读取的会话**：不读取，不声明 `permissions.session`。

**调用的工具**：不通过 `context.tool` 调用其他工具，不声明 `permissions.tool`。本 Mini App 自身通过 `mcpEndpoints` 向 Agent 暴露上列 22 个 MCP 工具。

**麦克风 / 摄像头**：不使用。

**系统通知**：不使用。

**Host 导航读取**：不读取。

**处理的文件扩展名**：表格 `.xlsx`、`.csv`、`.json`；照片 `.jpg`、`.png`、`.webp`、`.gif`、`.bmp`。

**状态存放位置**：见上「文件读写的路径」。照片以主密钥加密后存放在 `data/photos/` 下；飞书 Webhook 地址与密钥加密后存放在 `settings.json` 中。

## License

MIT，见 [LICENSE](LICENSE)。
