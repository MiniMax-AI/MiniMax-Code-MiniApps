# Focus Stopwatch

给 MiniMax Code 用的计时工作块。按下开始，专注做一个时间块（默认 25 分钟），到点之后应用会把这段时间
追加到你指定的表格、写一行任务说明，并关闭 MiniMax Code，让下一件事拿到注意力。

适合用表格记录工作、却常常在长会话里走神的人。

## 功能

- **Start block** 启动计时。默认 25 分钟，也可选 15、45、50 分钟。
- **时间块结束时**，一次 Agent 回合会打开你设置的表格，读出表头并追加一行：
  `Date | Area | Project | Segment | Time (Minutes)`。如果你的表格用的是
  `Date | Task | Minutes | Source`，就按那种写法写入。日期沿用表格原有的写法，Area 与 Project
  沿用已有行的拼写。
- **Segment** 是一行简短的任务说明，取自你开始时间块时写下的备注。
- **Close MiniMax Code** 在写完表格之后才执行，前提是你保留了那个开关。它通过结束应用自身的
  进程来关闭，因此不会有关闭确认框挡在那里。
- **Today** 显示今天已经记了多少分钟与你设定的预算，方便随时看到超支。
- **Stop and log** 提前结束：已用的分钟会被记下，但不会关闭应用。

## 安装与使用

1. 把这个插件目录复制到 MiniMax Code 的插件目录，或从插件管理器安装。
2. 打开 **Focus Stopwatch**。
3. 填写 **Area**、**Project**、**What are you working on?**，以及需要记录时的
   **Spreadsheet to log into** 链接，点击 **Save settings**。
4. 按下 **Start block**。时间块结束后表格会被写入，应用随即关闭。

设置与历史记录存放在 Mini App 自己的数据目录中，重新打开页面不会丢失。

## 测试环境

- MiniMax Code 3.1.30，macOS 26.5.2（Darwin 25.5.0），Apple 芯片。
- 清单声明了 `permissions.agent`，因此需要 MiniMax Code 3.1.20 或更高版本。
- 写表格与关闭应用都做过真实现场验证：一个五分钟时间块把行写进 Google 表格并逐格读回，关闭
  也确实结束了 MiniMax Code 自身的进程。Pull Request 里写明了哪些已验证、哪些没有。

## 数据与权限

- **读取的文件**：插件目录与 Mini App 数据目录之外的文件一概不读。运行时只读取自己的页面，
  以及自己的 `state.json` 与 `config.json`。
- **写入的文件**：Mini App 数据目录中的 `state.json` 与 `config.json`，磁盘上不写其他内容。
- **网络主机**：你在设置里填的表格地址，由 Agent 回合用浏览器打开；应用自身不访问任何主机。
- **启动的进程**：macOS 上是一个分离运行的 `/bin/sh`，用 `lsappinfo` 读出应用自身的进程号并
  结束该进程；Windows 上是 `taskkill`，同样分离运行，且只在保留关闭开关时才会启动。
- **Agent 回合**：配置了表格且时间块结束时一次，另加按下 **Check the spreadsheet** 时一次。
  结束回合负责写表格；回合回报之后，由应用自己关闭 MiniMax Code，前提是开关打开。
- **读取的对话**：没有。回合运行在 Mini App 自己的会话里，不读你的聊天。
- **调用的工具与连接器**：应用不调用。Agent 回合使用宿主浏览器打开你配置的表格。
- **麦克风、摄像头、通知**：都不使用。
- **宿主导航读取**：不使用。
- **处理的文件扩展名**：无。
- **状态存放位置**：Mini App 数据目录中的 `state.json` 与 `config.json`。
