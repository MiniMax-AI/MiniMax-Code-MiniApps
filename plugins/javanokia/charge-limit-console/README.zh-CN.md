# 充电上限控制台（Charge Limit Console）

一个 Mini App：查看并修改 Intel Mac 的**固件级充电上限**，并开关**只用外接电源**模式（让电池不参与供电）。

页面做的每一次修改都**不需要管理员密码**——一个 root `launchd` 任务每 8 秒重读两个很小的设置文件并施加，
所以 Mini App 只会写入一个数字和一个布尔值。

界面为中文。

![充电上限控制台页面](docs/screenshot.png)

## 显示内容

- 固件充电上限（SMC 键 `BCLM`）与 macOS 电池菜单里显示的值
- 电池电量、充电状态、实时电池电流
- 系统功耗 / 适配器能力，以及剩余余量
- 充电上限预设按钮与滑块（50–100 任意整数）
- 「只用外接电源」开关
- 守护进程状态、轮询间隔、电池循环次数与满充容量
- 最近的应用记录

## 能改什么

| 控件 | 效果 |
| --- | --- |
| 上限滑块 / 预设 | 写入目标百分比，由守护进程施加到 `BCLM` |
| 只用外接电源开关 | 同时开关 AC 与 Battery 两个域的 `pmset` 低功耗模式 |

页面只能提交两个业务字段：一个整数百分比、一个布尔值。Node 侧校验后映射到两个固定的设置文件，
**不存在任何让页面指定程序、参数或路径的接口**。

## 安装

Mini App 需要 Mac 上有一个小助手。

1. 从上游构建 `smc` 工具（GPL-2.0，本仓库不分发该二进制）：

   ```bash
   ./install/build-smc.sh
   ```

2. 安装守护进程：

   ```bash
   sudo ./install/charge-limit-setup 77
   ```

   或者双击 `./install/install.command`——它会先构建 `smc`，把文件暂存到临时目录，再向你要密码。

`install.command` 特意先暂存到 `/tmp`：macOS 的 TCC 会阻止 root 进程读取 `~/Documents` 等受保护目录。

之后安装本 Mini App 包并打开**充电上限控制台**。

> 仅适用于 Intel Mac。这里用的 `BCLM` SMC 键是 Intel 固件的充电上限；Apple Silicon 用的是另一套键。

## 测试环境

- MiniMax Code 3.1.21（build 3.1.21.234），macOS 15.8.3（Darwin 24.6.0），Intel x86_64
- Client 验收覆盖：初始视图与结构、浅色与深色两套主题的视觉基线、加载与错误状态、
  一次有代表性的写操作交互、运行时诊断
- 通过页面把上限从 77 改到 76 再改回 77，并开关了一次「只用外接电源」；
  每次改动都用 `BCLM` 与 `pmset -g custom` 回读确认
- 未验证：Apple Silicon 上的表现、未装助手的 Mac 上的表现、macOS 大版本升级后的表现

## 数据与权限

| 访问 | 明细 |
| --- | --- |
| 读取文件 | `/Library/Application Support/charge-limit/target`、`.../ac-only`、`/Library/Logs/charge-limit.log` |
| 写入文件 | `/Library/Application Support/charge-limit/target`、`.../ac-only`——只写一个整数和一个布尔值 |
| 启动进程 | `/usr/local/bin/smc`、`/usr/bin/pmset`、`/usr/sbin/ioreg`、`/bin/launchctl`——固定参数数组，不经 shell |
| 网络地址 | 无。页面只由 Host 分配的 loopback 端口提供 |
| Agent 运行 | 无 |
| 读取会话 | 无 |
| 调用工具 | 无 |
| 麦克风 / 摄像头 / 通知 | 无 |
| Host 导航读取 | 无 |
| 处理的文件扩展名 | 无 |
| 状态存放 | `/Library/Application Support/charge-limit/`，在 Mini App 自己的 `dataDir` 之外。Mini App 自身不存状态：这两个设置文件是唯一事实来源，与命令行工具和守护进程共用 |

不使用也不索取任何凭据、令牌或私有地址。

### 设置文件是怎么写的

两个设置文件位于 root 拥有的目录 `/Library/Application Support/charge-limit/` 下，权限是
`root:staff 664`。`staff` 组成员可以改**内容**，但不能删除或替换文件——这是有意为之：
如果目录可写，任何 `staff` 成员都能把文件换成符号链接，而读取它的 root 守护进程会跟随该链接。

正因为目录对普通用户不可写，无法在其中创建临时文件，也就无法采用「写临时文件再 rename」的原子写。
Node 服务改用 `r+` 打开（不截断）、在偏移 0 处写入，因此进程中途退出也不会把文件写成空文件。
新值比旧值长时，并发读取方可能看到 `10` 这样的残缺值；守护进程对每次取值都做范围校验，
非法值一律跳过并保留上一轮的设置，不会写入错误的上限。上一轮的取值也可从
`/Library/Logs/charge-limit.log` 查回。

写入是串行的：页面同一时刻只发一个请求，Node 服务也一次只处理一个写入。
没有批量修改，因此不做备份；守护进程日志里保留着最近一次生效的取值。

### 依赖未公开的布局

这些路径是绝对路径，**不属于**任何公开的 Host 或 Mini App API。它们由本包里的 `install/`
脚本创建；如果要换位置，必须同时改脚本和 `miniapp/node/status.mjs`。本 app 依赖这一未公开布局。

## 许可

MIT，见 [LICENSE](LICENSE)。

`smc` 工具**不包含**在本仓库中。它来自
[yunzhu-li/apple-silicon-charge-control](https://github.com/yunzhu-li/apple-silicon-charge-control)，
遵循 GNU General Public License v2.0，由用户自行构建并安装。

English: see [README.md](README.md).
