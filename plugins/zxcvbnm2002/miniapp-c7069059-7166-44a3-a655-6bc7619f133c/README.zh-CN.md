# iPhone 界面（`miniapp-c7069059-7166-44a3-a655-6bc7619f133c`）

[English](README.md) | 简体中文

iPhone 界面是一个以侧边栏切换设备的屏幕查看器：在侧边栏选择连接到 Mac 的 iPhone 模拟器或真机，主区域就会在手机外框中显示该设备当前的屏幕，并自动刷新。未启动的 iPhone 模拟器也会列在侧边栏里，点击启动后会自动切换到它并显示画面。

界面为中文。它需要 macOS 以及 Xcode 命令行工具（带 `simctl` 和 `devicectl` 的 `xcrun`，以及 `sips`）；其他系统上页面会说明不支持，而不是列出设备。

## 功能

- **侧边栏设备选择**：把设备分为真机、已启动的模拟器和未启动的模拟器三组。当前选中的设备会被标记，每一行显示机型、iOS 或运行时版本、连接方式和状态。只列出 iPhone 模拟器，不列出 iPad。
- **实时设备画面**：按需截取所选设备的屏幕，并按截图的宽高比放入手机外框。底部状态栏显示最近更新时间、设备分辨率和截屏耗时。
- **刷新控制**：可以暂停或恢复自动刷新，选择 0.5 秒、1 秒、2 秒或 5 秒的截屏间隔，或手动点击刷新。页面隐藏时会停止自动刷新，重新可见后继续。
- **从侧边栏启动模拟器**：未启动的 iPhone 模拟器带有「启动」按钮，启动完成后会自动成为当前设备并显示画面。
- **自动回退**：当前设备被关闭或消失时，页面会自动切换到另一台可用设备。
- **持久化**：所选设备、自动刷新开关和刷新间隔由 Node 服务保存，页面重载或 Mini App 重启后恢复。
- **主题**：通过 `window.miniapp.host.ui` 跟随 MiniMax Code 的浅色或深色外观。

## 环境要求

- macOS，并安装 Xcode 或 Xcode 命令行工具，使 `/usr/bin/xcrun` 可以运行 `simctl` 和 `devicectl`，且存在 `/usr/bin/sips`。
- 使用真机时：用数据线连接 iPhone，解锁并信任这台电脑。
- MiniMax Code 3.1.20 或更高版本。本包声明 `engines.mcode` 为 `>=3.1.20`，因为页面通过 `window.miniapp.host.ui` 读取主题，清单中使用了 `surface.window`。

## 安装

1. 把整个插件目录（包括隐藏的 `.minimax-plugin/` 文件夹和 `miniapp/`）复制到 `<dataDir>/plugins/miniapp-c7069059-7166-44a3-a655-6bc7619f133c/`，默认即 `~/.minimax/plugins/`。不要带 `plugins/zxcvbnm2002/` 这层作者目录。
2. 重启 MiniMax Code，在插件页确认「iPhone 界面」已出现并启用。
3. 对 Agent 说「打开 iPhone 界面」，或使用示例指令「打开 iPhone 界面，查看已连接的模拟器或真机」打开。

## 使用

- 在左侧「真机」或「模拟器 · 已启动」中选择要查看的设备。
- 在「模拟器 · 未启动」中点击「启动」来启动模拟器；首帧可能需要几秒钟，等模拟器启动完成即可。
- 用「自动刷新」暂停或恢复刷新，用「间隔」调整两次截屏之间的等待时间，用「刷新画面」立即重新截屏。
- 截屏失败时手机外框内会显示原因和「重试」按钮；开启自动刷新时至少 3 秒后会自动重试。

## 测试环境

- MiniMax Code 3.1.27，macOS 27.2.1（Apple Silicon），已安装 Xcode 命令行工具。
- 真机：通过 USB 连接的 iPhone 16 Pro（iOS 27.3），截取并显示其 1206 × 2622 屏幕。
- 模拟器：运行时 iOS 27.2 的 iPhone 16 Pro、iPhone 17e、iPhone 17、iPhone 18 Pro、iPhone 18 Pro Max 和 iPhone Air 均被列出；其中 iPhone 16 Pro 和 iPhone 17e 实际启动并查看过。
- 已验收：在侧边栏于真机和已启动模拟器之间切换；从侧边栏启动未启动的模拟器并自动切换过去；暂停和恢复自动刷新（暂停期间没有截屏请求）；把间隔改为 2 秒（5 秒内发出 2 次截屏请求）；重载页面后保留所选设备和设置；关闭正在查看的模拟器后自动回退到真机；浅色和深色主题。控制台无报错，接口请求返回 200（只有主动取消的截屏请求显示为 `net::ERR_ABORTED`）。
- 未验证：截屏失败提示和没有可用设备时的空状态未在真实页面中触发（接口错误返回已单独检查）；选中真机时拔掉数据线；macOS 以外的系统。

## 数据与访问

- **声明的权限**：无。本包没有声明任何 `permissions` 项：不运行 Agent 回合、不读取对话、不调用工具或 Connector、不使用麦克风、摄像头或系统通知，也不读取 Host 导航。`window.miniapp.host.ui.subscribe` 只用于读取主题，不需要授权。
- **状态**：Node 服务在 Host 提供的 `context.dataDir` 中写入 `state.json`（所选设备标识、自动刷新开关、截屏间隔），写入时先写临时文件再重命名。截屏过程中的 PNG 和 JPEG 临时文件写在 `<dataDir>/tmp/` 下，每次截屏后删除，下次启动时也会清理残留。页面只在 `localStorage` 中保存侧边栏滚动位置。
- **读取的文件**：本包自己的 `miniapp/client/index.html`、`styles.css` 和 `app.js`；`<dataDir>/tmp/` 下的临时截图文件。
- **网络**：不访问任何外部主机。页面只通过 Host 鉴权的本地回环地址与自己的 Node 服务通信。
- **启动的进程**（参数以数组传递，不经过 shell，均设置超时；设备标识来自枚举出的设备列表）：
  - `/usr/bin/xcrun simctl list devices --json`
  - `/usr/bin/xcrun simctl boot <simulator-udid>`（仅在用户点击「启动」时）
  - `/usr/bin/xcrun simctl io <simulator-udid> screenshot <png>`
  - `/usr/bin/xcrun devicectl list devices --omit-deprecated-fields-in-json --json-output -`
  - `/usr/bin/xcrun devicectl device capture screenshot --device <device-udid> --destination <png>`
  - `/usr/bin/sips -s format jpeg -s formatOptions 82 -Z 1400 <png> --out <jpg>`
- **Agent 回合、对话、工具、Connector**：均无。
- **文件处理程序**：无。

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
miniapp/node/server.mjs       Node 服务：设备发现、截屏与状态保存
```

## 许可证

[MIT](./LICENSE)
