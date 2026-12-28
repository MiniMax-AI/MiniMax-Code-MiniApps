# Skydive 电脑操作（`skydive-cu-miniapp`）

[English](README.md) | 简体中文

一个运行在 macOS 上的 Skydive 浮窗与独立 AI 光标控制台。它可以查看浮窗、原生引擎、系统权限与前台应用是否就绪，启动、收起、展开或重启顶部浮窗（也可用 `⌥⌘S`），让 AI 光标闪现一次，在页面里直接和轻应用自己的 AI 对话（流式回复、停止、新对话、工具授权与问卷卡、在 Host 侧栏打开会话），并把一条指令草稿填入对话输入框供你检查后再发送。界面为中文。

## 功能

- **状态卡**：浮窗状态（已展开 / 已收起 / 未运行）、原生引擎版本与最近一次 AI 光标动作、辅助功能与屏幕录制权限、当前前台应用。
- **小窗控制**：浮窗未运行时启动；收起为顶部小圆球或再次展开；重启浮窗进程；操作结果会显示在页面上并写入最近操作。
- **测试 AI 光标**：在主屏中央闪现一次蓝色 AI 光标和点击涟漪，不会移动你自己的鼠标。
- **和 AI 对话**：在页面里输入消息，按 Enter 发送（Shift+Enter 换行）或用预设标签填入，实时查看 Agent 的流式回复。支持停止当前回合、开始新对话、在 Host 侧栏打开当前会话，以及直接回答 Agent 的工具授权卡与问卷卡：允许一次 / 拒绝、单选或多选加“其他”自由填写、计划审阅 Markdown。会话 ID 与历史记录（最多最近 80 条用户、AI 与工具名条目）保存在 `dataDir/chat.json`；未处理的授权卡与问卷卡是临时界面，不会在刷新后恢复。输入框草稿保存在 `localStorage`。
- **填入主对话**：编辑指令，点击「填入对话输入框」。MiniMax Code 会弹出自己的确认框，确认后只把文字追加到对话草稿，不会发送消息。草稿保存在本地，刷新后恢复。
- **最近操作**：最近 20 条小窗与光标操作的时间、操作和结果。

## 安装

需要 macOS 上 MiniMax Code 3.1.20 或更高版本，以及 Xcode Command Line Tools（首次使用时用 `swiftc` 编译内置的 Swift helper）。

安装方式：把整个目录（包括隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 插件目录下的 `skydive-cu-miniapp/`（默认 `~/.minimax/plugins/skydive-cu-miniapp/`），重启 MiniMax Code，从轻应用入口打开「Skydive 电脑操作」，或让 Agent 打开它。不需要同时安装 `skydive-cu` 插件：本包会自行编译并复用同一份缓存 helper。AI 对话会在轻应用自己的隐藏会话中，使用当前打开本轻应用的对话所用 Agent（与模型）；不在对话中打开时使用主 Agent。

## Tested environment

- MiniMax Code 3.1.30，macOS 27.2.1（arm64），Swift 6.4.4。通过 Host 的 `miniapp publish` 流程发布，在侧边面板打开，并在内置 Browser（549 × 754 视口）中验收。
- 已验证：首屏（状态卡、浮窗、helper v2.2.2、两项权限均已授权、前台应用、页面版本 v2.3.0）；「和 AI 对话」卡片空状态；对话草稿刷新后保留；预设标签填入输入框；真实 Agent 回合流式回复「你好」（运行中停止按钮可见且可用、发送与新对话禁用，对话写入 `dataDir/chat.json`）；同一会话的后续提问记住了上一轮回复；刷新后恢复历史记录；Markdown 回复渲染为标题、列表与行内代码，原始 `<img onerror>` 文本被转义为纯文本（页面未创建 `img` 或 `script` 元素，没有弹窗或控制台错误）；长回复流式输出时点击「停止」（保留部分文本并显示「已停止」注记与「已停止。」反馈）；真实 `ask_user` 单选题卡渲染、空提交的必填校验、单选与“其他”输入互斥、提交后显示回答摘要「你更喜欢哪一个？：甲」且 Agent 继续回复「甲」；连续两次问卷（单选「红」，随后多选「苹果」加“其他”文字「橙子」，摘要「水果？：苹果、橙子」）与最终 Agent 回复；「在侧栏打开」显示「已在侧栏打开对话。」且 Host 侧栏出现会话标签页；问卷后刷新保留了 15 条持久记录并移除了临时问卷卡；「填入对话输入框」的 Host 确认框取消路径（页面显示「已取消，没有填入任何内容。」）；「新对话」清空对话、显示「已开始新对话。」、写入空 `chat.json` 且刷新后保持空状态。
- 服务端冒烟测试（`node` 以临时 `dataDir` 启动本包入口）：`GET /api/chat` 空状态；`POST /api/chat` 清洗角色、状态与工具名，截断到 20,000 字符并只保留最新 80 条；畸形 JSON、非对象请求体与超大请求体返回 400；新启动的服务器实例能读回已保存数据；`/console`、`/api/capsule` 与 404 行为不变。
- 检查期间没有 warn/error 级控制台消息，也没有失败、4xx 或 5xx 请求。
- 未验证：工具授权卡的「允许一次」/「拒绝」按钮在真实 Host `permission.requested` 事件下的行为（测试会话里的工具调用都无需弹窗即被放行，因此只审阅了卡片渲染代码与 `agent.reply` 调用路径，未实机走通）；问卷失效与 `result_unknown` 恢复路径；确认填入对话框并检查文字进入草稿（只验证了取消路径）；在空 helper 缓存下首次用 `swiftc` 编译（本机缓存中已有伴随插件编译好的 helper）；暗色主题渲染；比 549 px 侧边面板更宽的窗口；Intel Mac 或其他 macOS 版本。

## Data & access

- **`context.dataDir` 内的状态**：
  - `actions.json`：最近 20 条小窗与光标操作记录（`ts`、`action`、`label`、`ok`、`detail`），每次操作完成后原子写入。
  - `chat.json`：AI 对话记录——`{ sessionId, messages }`。`sessionId` 是轻应用自己的会话 ID（只保留安全字符，最多 128 字符）。`messages` 最多保留最近 80 条，每条为 `{ role: "user" | "assistant", text, status? }`（文本截断到 20,000 字符；assistant 状态为 `done`、`error`、`aborted` 或 `interrupted`）或 `{ role: "tools", names }`（最多 20 个工具名，每个 80 字符）。授权卡与问卷卡不保存。写入采用临时文件加改名的方式原子完成。
- **`dataDir` 之外的共享缓存**（`~/Library/Caches/mcode-skydive-cu/`）：本包与伴随的 `skydive-cu` 插件共用同一缓存目录，以便共用一份 helper 二进制和一个浮窗。该路径由应用自定义，并非 MiniMax Code Host API。
  - `cu-<hash>`：编译后的原生 helper（首次使用时执行 `swiftc -O <内置 cu.swift> -o <tmp>`，随后 chmod 755 并重命名）。
  - `octopus-sprite.webp`：从 `miniapp/node/assets/` 复制，用作浮窗图案。
  - `servers/<pid>`：Node 进程运行期间创建的空租约文件，退出时删除，使浮窗在轻应用运行期间保持存活。
  - 读取 `chat.pid`、`agent-cursor.json` 与 `agent-target.json`；测试 AI 光标时写入 `agent-cursor.json`。helper 会写入 `chat.pid`、`chat.state`、`chat.expand` / `chat.collapse` 标志，并在退出时删除自己的 PID 文件。这些文件只包含进程与光标坐标/类型/时间戳数据。
- **浏览器存储**：`localStorage` 键 `skydive-cu.draft`（「填入主对话」未发送的文本）与 `skydive-cu.chat.draft`（AI 对话未发送的文本）；各自输入框为空时移除对应键。
- **进程**：首次使用时运行 `swiftc -O` 编译内置 Swift 源码；运行 `cu-<hash>` 的 `doctor` 与 `chat --status` / `chat --expand` / `chat --close`；启动分离的 `cu-<hash> chat --daemon` 浮窗进程，最后一个租约文件消失约 3 秒后退出。参数均以数组传递，不经过 shell，也不会把用户输入放进命令行。
- **原生 helper 范围**：本轻应用只调用上述 `doctor` 与 `chat` 命令。内置 Swift 源码还包含供伴随命令行工具使用的截图、输入与语音命令；本轻应用从不调用它们，也不会请求麦克风、相机或通知权限。
- **网络**：无。Node 进程不发起任何外部请求；页面只调用同源的 `/console`、`/api/state`、`/api/capsule`、`/api/cursor-test` 与 `/api/chat` 路由。
- **Agent 访问**：清单声明 `permissions.agent: ["run"]`。页面通过 `window.miniapp.agent` 的 `run`、`answer`、`reply`、`cancel`、`open` 在轻应用自己的隐藏会话中运行回合，这些回合拥有该 Agent 的完整能力（文件、shell、Skills 以及 `skydive-cu` 等 MCP 服务器）；消息文本像普通对话回合一样经 Host 发送给 Agent 与模型。页面自行渲染授权卡与问卷卡，并可通过「在侧栏打开」在 Host 侧栏显示会话标签页。它不读取或列出用户对话，不调用 `session.*`，不直接调用工具或 Connector，也未使用 Host 导航。在隐藏会话中 Agent 不能控制其他轻应用，`@` 提及也不会冷启动其他应用。`window.miniapp.host.composer.append` 使用 Host 自带的确认框把文字追加到当前对话草稿；本页面不通过它发送消息。

## 文件

```text
.minimax-plugin/plugin.json      插件清单
package.json                     轻应用声明
miniapp/miniapp.json             payload 根、Node 入口、页面路由、权限与 engines 约束
miniapp/client/index.html        `/console` 提供的控制台页面
miniapp/node/server.mjs          Node 入口：HTTP 路由、原生 helper 桥接、操作记录、对话存储
miniapp/node/native/cu.swift     浮窗与 AI 光标的内置 Swift 源码
miniapp/node/assets/octopus-sprite.webp  浮窗章鱼图案
icon.png                         插件图标
README.md / README.zh-CN.md      说明文档
catalog.json                     双语目录元数据
LICENSE                          MIT 许可证
```

## License

[MIT](./LICENSE)
