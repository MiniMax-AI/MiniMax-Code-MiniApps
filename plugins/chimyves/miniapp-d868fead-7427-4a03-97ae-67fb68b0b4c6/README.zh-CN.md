# 世界时钟 / World Clock

世界时钟是 MiniMax Code 的多城市时钟。它默认并排显示北京和纽约，可从内置的 151 个城市（覆盖 114 个 IANA 时区）中增删，最多同时显示 6 个。每个时钟按秒走动，显示当地日期、星期、昼夜阶段、工作时段标签、UTC 偏移，以及相对第一个城市（时差基准）的快慢；纽约会额外显示 EST/EDT，所有城市都按 IANA 规则自动适配夏令时。

界面跟随 MiniMax Code 的语言设置：**默认英文**，当 MiniMax Code 语言设为简体中文时显示**简体中文**；没有宿主 UI 桥接时保持英文。页面还可以弹出为紧凑、无边框、透明的置顶悬浮卡片，按住卡片上除按钮外的任意位置即可拖动窗口。

[English](README.md)

![世界时钟默认英文布局，显示北京与纽约](docs/preview.png)

## 功能

- **多城市**：内置 151 个城市、覆盖 114 个 IANA 时区的目录（北京、上海、香港、东京、新加坡、伦敦、巴黎、柏林、纽约、洛杉矶、圣保罗、开罗、内罗毕、迪拜、悉尼、奥克兰等，含 UTC+5:30、UTC+5:45 等偏移）。在「添加城市 / Add city」弹窗中增删，至少保留 1 个、最多 6 个；弹窗会显示可选城市总数与剩余名额。搜索支持中文名、英文名和 IANA 时区 ID。
- **实时时钟**：时、分、秒、日期和星期；在工具栏切换 24 小时 / 24-hour 与 12 小时 / 12-hour（下午 / AM 等）。
- **时差基准**：列表第一个城市标记为「基准 / Baseline」。其余卡片显示「比北京晚 13 小时 / 13 hours behind Beijing」「比北京早 1 小时 / 1 hour ahead of Beijing」等对照（包含 UTC+5:30 这样的半小时时区）、UTC 偏移（纽约显示 EST/EDT），日期与基准不同时显示「昨天 / Yesterday」「明天 / Tomorrow」标签。
- **昼夜与工作时段**：日间/晚间/夜间（Day/Evening/Night）、工作时段/周末休息/非工作时段（Work hours/Weekend/Off hours），以及 24 小时进度条（高亮周一至周五 09:00–18:00 并标出当前时刻）。
- **双语界面**：所有静态与动态文字都跟随宿主 UI 语言，包括标题、按钮、弹窗、卡片、日期、星期、相对时差、状态标签、播报、错误信息和 ARIA 标签。`en` 显示英文，`zh-Hans` 显示简体中文，其它值或缺失时保持英文。
- **悬浮小窗**：点击「悬浮小窗 / Floating window」进入紧凑、透明、无边框、始终置顶的卡片，头部提供三档固定尺寸：**小 S 320 × 200**、**中 M 380 × 240**（默认）、**大 L 460 × 280**。S / M / L 切换器默认隐藏（`opacity: 0`、`pointer-events: none`），鼠标移入悬浮窗时显示，移出后淡出隐藏；键盘 `:focus-visible` 聚焦时同样显示，隐藏时仍保留占位以避免头部跳动。悬浮时页面将窗口锁定为 `resizable: false`；切换尺寸或拖动时会临时 `resizable: true`，在移动/改尺寸的更新中同时携带固定 `width`/`height` 与 `x`/`y`，随后重新锁定，避免缩放 DPI 下拖动导致窗口逐渐变大。显示 2–3 个城市时行高自动撑满卡片、底部不留白；更多城市在列表内部滚动。按住卡片上除按钮外的任意位置拖动即可移动窗口；完整窗口可拖动标题区域。移动通过 Pointer Events 调用 `window.miniapp.window.update(...)` 实现，不依赖 CSS 的 app-region 拖拽区域。「展开 / Expand」打开 1040 × 696 的完整无边框窗口（不置顶）；「悬浮小窗」再缩回；卡片内的「收回 / Dock」或完整窗口里的「收回面板 / Dock to panel」返回侧边面板。
- **主题**：通过 `window.miniapp.host.ui` 跟随 MiniMax Code 的明暗主题；普通浏览器下退回 `prefers-color-scheme`。
- **设置保存**：所选城市、时间格式与悬浮尺寸（`floatSize`：`"s"`、`"m"` 或 `"l"`，默认 `"m"`）由 Node 服务保存在 `context.dataDir`，页面刷新和运行时重启后仍会保留。

## 安装与打开

1. 将本目录（包含隐藏的 `.minimax-plugin/` 目录）复制到 MiniMax Code 的本地插件目录，例如 `~/.minimax/plugins/miniapp-d868fead-7427-4a03-97ae-67fb68b0b4c6/`。
2. 重启 MiniMax Code，在「插件」中启用 **World Clock / 世界时钟**，从插件列表打开，或让 Agent「打开世界时钟 / open World Clock」。
3. 点击 **添加城市 / Add city**：弹窗顶部「已添加城市 / Selected cities」中的标签可用 × 移除（第一个带「基准 / Baseline」标记）；下方列表可搜索并点「添加 / Add」。
4. 点击 **悬浮小窗 / Floating window** 进入紧凑悬浮窗口，并在头部选择 **S / M / L**；「展开 / Expand」打开完整窗口，「收回 / Dock」返回侧边面板。

## 实测环境

- MiniMax Code 3.1.26.245，Windows 11（OS 版本 10.0.26300，x64）；使用内置 Browser 验收，并用无头 Chromium 测试脚本验证默认英文与实时语言切换路径。
- **最低客户端版本：MiniMax Code 3.1.20。** manifest 声明了 `"engines": { "mcode": ">=3.1.20" }`，因为页面使用了 `window.miniapp`（`host.ui` 与 `window`）；`surface.window` 自 3.1.2 起可用。
- 通过宿主 `publish` 发布，`inspect` 显示运行时 `running`，`open` 返回 `opened: true`。
- **实际宿主（宿主语言为 zh-Hans）**：
  - 页面全部以简体中文显示：标题「世界时钟 · 多时区实时对照」、主标题「世界时钟」、按钮「悬浮小窗 / 添加城市 / 收回面板」、「时间格式 24 小时 / 12 小时」；卡片显示「北京 / Beijing, China」「纽约 / New York, USA」「2026年12月16日 · 星期三」「日间 · 工作时段」「夜间 · 非工作时段」「基准城市」「比北京晚 13 小时」、`UTC+8` 与 `EST · UTC-5`；说明栏与页脚均为中文。
  - 弹窗显示「管理城市」「已添加 2 / 6 个城市」「基准」「搜索城市、国家或时区」「添加」，移除按钮的无障碍名称为「移除 北京」「移除 纽约」。搜索并添加伦敦后出现第三张卡片（伦敦 / London, UK、UTC+0、比北京晚 8 小时），播报「已添加 伦敦」；移除后恢复两张卡片并播报「已移除 伦敦」。
  - 切到 12 小时制后显示「2:32:00 下午」「1:32:00 上午」，刷新后保留；切回 24 小时制后刷新仍保留，最终恢复默认的北京 + 纽约、24 小时制，639 px 宽侧边面板下卡片单列堆叠，页面宽 624 px，无横向溢出。
- **默认英文与实时切换（使用宿主 UI 桥接的无头 Chromium 测试）**：
  - 宿主语言为 `en` 时，整个页面以英文渲染：World Clock、Floating window、Add city、Time format、24-hour / 12-hour、Beijing / China、New York / USA、Dec 16, 2026、Wednesday、Day · Work hours、Night · Off hours、Baseline、13 hours behind Beijing、EST · UTC-5，以及英文说明栏和页脚；主页面中没有中文字符。
  - 英文弹窗中搜索并添加 London 后显示「3 of 6 cities added」「London / UK」「8 hours behind Beijing」与播报「Added London」；移除后显示「2 of 6 cities added」与「Removed London」。
  - 用 `zh-Hans` 调用同一个宿主 UI 订阅回调，页面、卡片和弹窗立即重绘为中文；再用 `en` 调用恢复英文。未记录到未捕获错误。README 预览图即在此默认英文状态下截取。
  - 合成 Pointer Events 把模拟的悬浮窗口从 (200,100) 拖动到 (260,140)（位移 +60/+40）；从「展开」按钮开始拖动不会改变窗口坐标。
- **实际宿主中的悬浮尺寸、拖动与收回/悬浮（zh-Hans，Windows 125% 缩放）**：
  - 点击「悬浮小窗」进入 380 × 240 的中号悬浮窗（`resizable: false`、`frame: false`、`transparent: true`、`alwaysOnTop: true`）；头部 S / M / L 按钮切换为 320 × 200、460 × 280 再回到 380 × 240，各档均锁定 `resizable: false`，并通过 `PUT /dashboard/api/preferences` 持久化 `floatSize: "m"`。
  - 在 125% 缩放下，锁定后只传 `{x, y}` 仍会让窗口每次更新增长约 1 px；每次拖动同时携带 `{x, y, width, height, resizable: true}` 则保持稳定。用 Browser 鼠标在卡片上连续拖动 4 次后窗口稳定在 381 × 241（380 × 240 请求在 125% 下的 1 px 取整差），不再继续增长，每次拖动结束自动重新锁定 `resizable: false`。
  - S / M / L 切换器初始为 `opacity: 0` 且 `pointer-events: none`；鼠标移入悬浮窗后显示（`opacity: 1`），点击 S 切换到 321 × 201（320 × 200 请求），鼠标移出窗口后再次隐藏并恢复 `pointer-events: none`（即使 S 按钮仍保有 DOM 焦点）；再次移入重新显示，点击 M 恢复锁定后的 381 × 241 状态；控制台无警告或错误。
  - 「展开」把窗口调整为 1040 × 696（`resizable: true`、`alwaysOnTop: false`）；「悬浮小窗」回到 380 × 240 并置顶锁定；「收回」进入 `mode: "inline"`；再从侧边面板点击「悬浮小窗」时页面随 `modeChangeReloadsPage: true` 重载并重建 380 × 240 锁定悬浮窗，不显示错误条（切换期间遇到 `BUSY` 的锁定请求会静默重试）。
  - 2–3 个城市时行高撑满卡片、底部间距 0 px；6 个城市时在 S/M/L 各档均在列表内部滚动（例如 M：可视高 174、滚动高 340），窗口保持预设尺寸；移除测试城市后恢复默认两城市视图。
- **诊断**：所检查的页面加载中，控制台无警告或错误，无失败、4xx 或 5xx 请求。
- **城市目录扩充（151 个城市 / 114 个时区，实际宿主 zh-Hans）**：全部 151 条目录与 114 个不同 IANA 时区均用 Node 的 `Intl` 校验通过；`/dashboard/api/bootstrap` 返回 151 条目录，默认仍为北京 + 纽约。弹窗显示「共 151 个城市可选 · 还可选择 4 个」，可添加列表 149 条（首条上海，末条莫尔兹比港）。搜索并添加檀香山（Honolulu，UTC-10）后出现第三张卡片，时间 21:05:56、时差「比北京晚 18 小时」、日期标签「相对北京：昨天」；移除后恢复两张卡片，汇总恢复为「还可选择 4 个」。搜索加德满都 / Kathmandu（UTC+5:45）、上海和莫尔兹比港均返回预期行。控制台与网络检查保持干净。
- **语言/拖动更新之前在同一包上的检查**：6 个城市上限（上限提示出现、所有添加按钮禁用）、减少到 1 个城市（最后一个 × 禁用并带保留提示、单卡片 520 px 宽居中）、恢复为 2 个城市、跨页面刷新持久化，以及同一 `dataDir` 跨 Node 进程重启的持久化。时区计算：用 Node 的 `Intl` 核对了冬令时（EST，UTC−5，相差 13 小时）、夏令时（EDT，UTC−4，相差 12 小时）、2026 年两次切换时刻（2026-03-08 07:00 UTC 与 2026-11-01 06:30 UTC）。
- **未验证**：
  - 真实 bootstrap 失败时的错误/重试界面。
  - 在真实桌面上用实体鼠标于内置 Browser 之外拖动（已通过真实宿主窗口上的 Browser 指针事件验证移动）。
  - macOS 与 Linux。

## 数据与访问

- **读取的文件**：Node 服务读取自带的 `miniapp/client/index.html`，并导入 `miniapp/node/catalog.mjs`；启动时若存在则读取 `<context.dataDir>/preferences.json`。页面本身没有文件系统访问权限。不读取包目录和 `context.dataDir` 之外的任何文件。
- **写入的文件**：只写 `<context.dataDir>/preferences.json`，采用原子写入（同目录临时文件后改名覆盖）。内容为有序城市 ID（1–6 个）、`format`（`"24"` 或 `"12"`）与 `floatSize`（`"s"`、`"m"` 或 `"l"`，默认 `"m"`）。文件缺失时使用默认的北京 + 纽约、24 小时制、中号尺寸；文件无效或损坏时回退默认值（旧文件缺少 `floatSize` 时按 `"m"` 读取），只记录 `miniapp.preferences.fallback` 事件，不记录内容。
- **网络主机**：无外部主机。页面只请求自身的同源接口 `GET /dashboard/api/bootstrap` 与 `PUT /dashboard/api/preferences`（宿主分配的环回端口，经过宿主环回鉴权）。时区换算使用设备时钟与 Chromium 内置的 IANA 数据，不发网络请求。
- **子进程**：无。
- **Agent 运行 / 读取对话 / 调用工具或 Connector / 麦克风、摄像头、通知 / 文件扩展名 / 宿主导航**：均未使用。
- **宿主页面 API**：`window.miniapp.host.ui.subscribe`（跟随宿主明暗主题和语言：`en` → 英文，`zh-Hans` → 简体中文，其它值或缺失 → 英文）；`window.miniapp.window`（`getState`、`update`、`onDidChangeState`，用于切换、调整尺寸、通过 `x`/`y` 移动、锁定/解锁 `resizable` 以及收回自身窗口）。这些 API 无需声明 `permissions`，本包也没有声明任何可选权限开关。
- **状态**：仅 `<context.dataDir>/preferences.json`。不使用 Cookie、`localStorage`、`sessionStorage` 或 IndexedDB。Node 服务会校验每次 PUT：城市 ID 来自目录且不重复、1–6 个、格式为 `"24"` 或 `"12"`、`floatSize` 为 `"s"`/`"m"`/`"l"`（缺失按 `"m"`）、请求体上限 16 KiB；非法输入返回 400。
- **提供的路由**：`/dashboard`（页面，GET/HEAD）、`/dashboard/api/bootstrap`（GET）、`/dashboard/api/preferences`（GET/PUT）。其它路径返回 JSON 404，不支持的方法返回 405 与 `Allow`。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
miniapp/miniapp.json          负载目录、Node 入口、页面路由、窗口声明
miniapp/client/index.html     页面、样式与客户端脚本，由 /dashboard 提供
miniapp/node/server.mjs       Node 入口：HTTP 服务、校验与原子持久化
miniapp/node/catalog.mjs      151 个城市的目录与上限
catalog.json                  社区目录元数据
docs/preview.png              预览截图（默认英文）
README.md / README.zh-CN.md   英文与中文说明
LICENSE                       MIT
```

## 许可

MIT，见 [LICENSE](LICENSE)。
