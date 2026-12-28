# Skydive 电脑操作（`skydive-cu-miniapp`）

[English](README.md) | 简体中文

一个运行在 macOS 上的 Skydive 浮窗与独立 AI 光标控制台。它可以查看浮窗、原生引擎、系统权限与前台应用是否就绪，启动、收起、展开或重启顶部浮窗（也可用 `⌥⌘S`），让 AI 光标闪现一次，并把一条指令草稿填入对话输入框供你检查后再发送。界面为中文。

## 功能

- **状态卡**：浮窗状态（已展开 / 已收起 / 未运行）、原生引擎版本与最近一次 AI 光标动作、辅助功能与屏幕录制权限、当前前台应用。
- **小窗控制**：浮窗未运行时启动；收起为顶部小圆球或再次展开；重启浮窗进程；操作结果会显示在页面上并写入最近操作。
- **测试 AI 光标**：在主屏中央闪现一次蓝色 AI 光标和点击涟漪，不会移动你自己的鼠标。
- **让 AI 操作**：编辑指令（预设标签可一键填入），点击「填入对话输入框」。MiniMax Code 会弹出自己的确认框，确认后只把文字追加到对话草稿，不会发送消息。草稿保存在本地，刷新后恢复。
- **最近操作**：最近 20 条小窗与光标操作的时间、操作和结果。

## 安装

需要 macOS 上 MiniMax Code 3.1.20 或更高版本，以及 Xcode Command Line Tools（首次使用时用 `swiftc` 编译内置的 Swift helper）。

安装方式：把整个目录（包括隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 插件目录下的 `skydive-cu-miniapp/`（默认 `~/.minimax/plugins/skydive-cu-miniapp/`），重启 MiniMax Code，从轻应用入口打开「Skydive 电脑操作」，或让 Agent 打开它。不需要同时安装 `skydive-cu` 插件：本包会自行编译并复用同一份缓存 helper。

## Tested environment

- MiniMax Code 3.1.30，macOS 27.2.1（arm64），Swift 6.4.4。通过 Host 的 `miniapp publish` 流程发布，在右侧面板打开，并在内置 Browser 中验收。
- 已验证：首屏与状态卡（浮窗、helper v2.2.2、两项权限均已授权、前台应用）；启动浮窗、收起、再展开（已展开 → 已收起 → 已展开，最近操作同步更新）；在 `(735, 478)` 测试 AI 光标；草稿刷新后保留并被清空；点击「填入对话输入框」打开 Host 确认框后取消（页面显示已取消文案）。
- 检查期间没有 warn/error 级控制台消息，也没有失败、4xx 或 5xx 请求。
- 未验证：确认填入对话框并检查文字进入草稿（只验证了取消路径）；在空 helper 缓存下首次用 `swiftc` 编译（本机缓存中已有伴随插件编译好的 helper）；暗色主题渲染；Intel Mac 或其他 macOS 版本。

## Data & access

- **`context.dataDir` 内的状态**：`actions.json`，保存最近 20 条操作记录（`ts`、`action`、`label`、`ok`、`detail`），每次操作完成后原子写入。
- **`dataDir` 之外的共享缓存**（`~/Library/Caches/mcode-skydive-cu/`）：本包与伴随的 `skydive-cu` 插件共用同一缓存目录，以便共用一份 helper 二进制和一个浮窗。该路径由应用自定义，并非 MiniMax Code Host API。
  - `cu-<hash>`：编译后的原生 helper（首次使用时执行 `swiftc -O <内置 cu.swift> -o <tmp>`，随后 chmod 755 并重命名）。
  - `octopus-sprite.webp`：从 `miniapp/node/assets/` 复制，用作浮窗图案。
  - `servers/<pid>`：Node 进程运行期间创建的空租约文件，退出时删除，使浮窗在轻应用运行期间保持存活。
  - 读取 `chat.pid`、`agent-cursor.json` 与 `agent-target.json`；测试 AI 光标时写入 `agent-cursor.json`。helper 会写入 `chat.pid`、`chat.state`、`chat.expand` / `chat.collapse` 标志，并在退出时删除自己的 PID 文件。这些文件只包含进程与光标坐标/类型/时间戳数据。
- **浏览器存储**：`localStorage` 键 `skydive-cu.draft` 保存未发送的指令文本；输入框为空时移除。
- **进程**：首次使用时运行 `swiftc -O` 编译内置 Swift 源码；运行 `cu-<hash>` 的 `doctor` 与 `chat --status` / `chat --expand` / `chat --close`；启动分离的 `cu-<hash> chat --daemon` 浮窗进程，最后一个租约文件消失约 3 秒后退出。参数均以数组传递，不经过 shell，也不会把用户输入放进命令行。
- **原生 helper 范围**：本轻应用只调用上述 `doctor` 与 `chat` 命令。内置 Swift 源码还包含供伴随命令行工具使用的截图、输入与语音命令；本轻应用从不调用它们，也不会请求麦克风、相机或通知权限。
- **网络**：无。Node 进程与页面不发起任何外部请求；页面只调用同源的 `/api/state`、`/api/capsule`、`/api/cursor-test` 与 `/console`。
- **Agent 回合、会话、工具、Connector**：无。`window.miniapp.host.composer.append` 使用 Host 自带的确认框把文字追加到当前对话草稿；页面不读取对话，也不发送消息。未声明或使用 Host 导航读取权限。

## 文件

```text
.minimax-plugin/plugin.json      插件清单
package.json                     轻应用声明
miniapp/miniapp.json             payload 根、Node 入口、页面路由、engines 约束
miniapp/client/index.html        `/console` 提供的控制台页面
miniapp/node/server.mjs          Node 入口：HTTP 路由、原生 helper 桥接、操作记录
miniapp/node/native/cu.swift     浮窗与 AI 光标的内置 Swift 源码
miniapp/node/assets/octopus-sprite.webp  浮窗章鱼图案
icon.png                         插件图标
README.md / README.zh-CN.md      说明文档
catalog.json                     双语目录元数据
LICENSE                          MIT 许可证
```

## License

[MIT](./LICENSE)
