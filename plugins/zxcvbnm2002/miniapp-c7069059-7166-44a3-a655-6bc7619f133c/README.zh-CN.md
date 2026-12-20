# iPhone 界面（`miniapp-c7069059-7166-44a3-a655-6bc7619f133c`）

[English](README.md) | 简体中文

iPhone 界面在 macOS 的手机外框中显示 iPhone 模拟器或通过 USB 连接的真机。它支持优先使用 USB 实时视频并自动回退截图，提供缩放与布局控制，并可通过 iPhone Use 插件进行真机触控。界面为中文。

## 功能

- **侧边栏设备选择**：把设备分为真机、已启动的模拟器和未启动的模拟器三组。每一行显示机型、系统或运行时版本、连接方式和状态；只列出 iPhone 模拟器，过滤 iPad。未启动的模拟器可以直接从侧边栏启动。
- **USB 实时视频**：选中通过 USB 连接的真机时，Node 服务会启动本地 AVFoundation/CoreMediaIO 小工具，通过带鉴权的本地连接传输 MJPEG 画面。首个视频帧会与设备截图比对方向和内容后才进入实时投屏；状态栏显示实时来源、测得帧率、页面处理延迟和分辨率。
- **自动截图回退**：模拟器、无线设备以及不可用或源不匹配的 USB 视频会使用按需截图（simctl/devicectl 与 sips JPEG 转换）。USB 视频连续数秒没有新帧会被判定为停帧并回退到截图刷新；回退后点击刷新画面可以重新尝试 USB 实时视频。
- **刷新控制**：侧边栏提供「实时投屏」开关、「截图回退」等待间隔（0.5、1、2、5 秒）和「刷新画面」按钮。暂停会停止自动请求；暂停时手动刷新只截取一帧并保持暂停。修改截图间隔不会重连正在运行的实时视频。页面隐藏时停止自动刷新，重新可见后继续。
- **画面控制**：缩小、适应窗口、放大、全屏、可收起快捷工具栏，以及纯屏幕模式；页面未就绪时控制按钮隐藏或禁用。
- **真机控制**：对选中的真机点击「开启控制」会向 iPhone Use MCP 服务确认就绪，并支持点击、拖拽/滑动、工具栏方向滑动、返回和主屏幕操作。「控制中」会立即退出并撤销控制凭证，即使手势仍在执行；页面隐藏或关闭也会撤销。同一时刻只执行一个手势，不会自动重试。
- **持久化**：所选设备、自动刷新开关和截图间隔由 Node 服务保存，页面重载或 Mini App 重启后恢复。侧边栏滚动位置保存在页面 localStorage。

## 环境要求

- macOS 并安装 Xcode 或 Xcode 命令行工具，使 `/usr/bin/xcrun` 可运行 `simctl` 和 `devicectl`，并存在 `/usr/bin/sips` 与 `/usr/bin/swiftc`。
- 使用 USB 真机时：使用数据线连接、解锁并信任电脑。实时 USB 视频采集还需要 Host 进程拥有 macOS 视频（摄像头）采集权限。
- 使用真机触控时：需要安装官方 Phone Use 插件（`iphone_use` MCP 服务）、已为本 Mini App 启用授权，并且 iPhone Use 服务正在运行且绑定到所选设备。在 macOS 上可能需要用户自行完成 Xcode Apple 账户签名配置；本 Mini App 不会索取凭证。
- MiniMax Code 3.1.20 或更高版本；本包声明 `engines.mcode` 为 `>=3.1.20`。

## 安装

1. 把整个插件目录（包括隐藏的 `.minimax-plugin/` 文件夹和 `miniapp/`）复制到 `<dataDir>/plugins/miniapp-c7069059-7166-44a3-a655-6bc7619f133c/`，默认即 `~/.minimax/plugins/`。不要带 `plugins/zxcvbnm2002/` 作者目录。
2. 重启 MiniMax Code，在插件页确认「iPhone 界面」出现并启用；如果需要真机控制，同时启用 Phone Use 并允许本 Mini App 调用。
3. 对 Agent 说「打开 iPhone 界面」，或使用示例指令「打开 iPhone 界面，查看已连接的模拟器或真机」。

## 使用

- 在左侧「真机」或「模拟器 · 已启动」中选择设备；在「模拟器 · 未启动」中点击「启动」启动模拟器。
- 用「设备与显示」中的「实时投屏」开关暂停或恢复自动更新，用「截图回退」选择截图间隔，用「刷新画面」立即刷新（或从回退模式重试 USB 实时视频）。
- 需要控制真机时，选择真机并等待画面，点击「开启控制」，然后在手机画面上点击/拖动，或使用工具栏的返回、主屏幕、滑动按钮；点击「控制中」退出。手势和控制状态变化期间页面保持实时投屏。
- 截屏失败时手机外框内会显示原因和「重试」按钮。

## 测试环境

- MiniMax Code 3.1.27，macOS 27.2.1（Apple Silicon），已安装 Xcode 命令行工具。
- 真机：通过 USB 连接的 iPhone 16 Pro（iOS 27.3），显示 1206 × 2622 屏幕。
- 模拟器：列出并启动过 iOS 27.2 的 iPhone 模拟器；iPad 被过滤。
- 页面验收：设备切换、启动模拟器、浅色/深色主题、暂停自动刷新（暂停期间没有截屏或视频请求）、暂停时手动刷新仅产生一次截图请求、恢复 USB 实时视频、缩放与适应窗口/全屏控制。
- 实时视频与控制验收：USB AVFoundation 实时投屏约 34～57 FPS，页面处理延迟约 16～67 ms；真机上滑和主屏幕操作期间保持同一实时流，没有回退截图；退出控制后按钮立即恢复且实时画面继续更新。离线回归覆盖了暂停切机、单次手动刷新、5 秒间隔帧率统计、局部滑动与快捷全宽滑动、瞬时坏帧容忍、执行中撤销控制，以及约 3.5 秒后结束停帧流的模拟测试。
- 未验证：macOS 以外的系统；同时连接多台 USB 真机（存在多个来源时服务会拒绝采集）；数小时长时间稳定性；直播流期间物理拔线；其他 iOS 版本；模拟器或无线设备的触控。

## 数据与访问

- **声明的权限**：`permissions.tool: ["call"]`。Node 服务仅在用户启用并使用真机控制时调用 `iphone_use` MCP 服务的工具：`pua_setup`（状态）、`pua_ready`、`pua_tap`、`pua_swipe`、`pua_observe`（返回按钮的节点树）和 `pua_press_button`（主屏幕）。不运行 Agent 回合、不读取对话、不调用 Connector、不使用麦克风或系统通知、不读取 Host 导航。`window.miniapp.host.ui.subscribe` 只用于读取主题。
- **状态**：Node 服务在 Host 提供的 `context.dataDir` 中写入 `state.json`（所选设备标识、自动刷新开关、截图间隔），写入时使用临时文件再重命名。截屏过程中的 PNG/JPEG 临时文件和编译出的 USB 采集辅助程序位于 `<dataDir>/tmp/`，会在相应流程结束后删除，辅助程序在停止时删除。页面只在 `localStorage` 中保存侧边栏滚动位置。控制凭证仅保存在内存中，不持久化。
- **读取的文件**：本包自己的 `miniapp/client/*` 和 Node 文件（`server.mjs`、`usb-stream.mjs`、`usb-capture.swift`）；`<dataDir>/tmp/` 下的临时采集文件。
- **网络**：不访问任何外部主机。页面只通过 Host 鉴权的本地回环地址与自己的 Node 服务通信。
- **启动的进程**（参数以数组传递，不经过 shell；设备标识来自枚举结果或当前 Host 设备绑定）：
  - `/usr/bin/xcrun simctl list devices --json`
  - `/usr/bin/xcrun simctl boot <simulator-udid>`（仅在点击「启动」时）
  - `/usr/bin/xcrun simctl io <simulator-udid> screenshot <png>`
  - `/usr/bin/xcrun devicectl list devices --omit-deprecated-fields-in-json --json-output -`
  - `/usr/bin/xcrun devicectl device capture screenshot --device <device-udid> --destination <png>`
  - `/usr/bin/sips -s format jpeg -s formatOptions 82 -Z 1400 <png> --out <jpg>`
  - `/usr/bin/swiftc -O -framework AVFoundation -framework CoreMediaIO -framework CoreVideo -framework CoreImage -framework ImageIO -o <helper> usb-capture.swift`（首次使用 USB 视频时）
  - `<helper> <device-udid> <device-name>`（用于经过匹配的 USB iPhone 屏幕源，收到 SIGTERM 后退出）
- **Agent 回合、对话、Connector**：无。**iPhone Use 工具**：仅在使用真机控制时见上方权限说明。**文件处理程序**：无。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
catalog.json                  仓库目录元数据（运行时不使用）
README.md                     英文说明
README.zh-CN.md               本文件
LICENSE                       MIT 许可证
icon.png                      插件图标
miniapp/miniapp.json          运行时负载根目录、Node 入口、页面路由与窗口
miniapp/client/index.html     /dashboard 页面
miniapp/client/styles.css     页面样式
miniapp/client/app.js         页面逻辑
miniapp/node/server.mjs       Node 服务：设备发现、采集、状态保存与控制
miniapp/node/usb-stream.mjs   USB 视频采集进程与帧流管理
miniapp/node/usb-capture.swift 原生 AVFoundation/CoreMediaIO 屏幕采集辅助程序
```

## 许可证

[MIT](./LICENSE)
