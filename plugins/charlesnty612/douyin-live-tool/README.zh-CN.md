# 抖音直播控制台（`douyin-live-tool`）

[English](README.md) | 简体中文

装在 MiniMax Code 里的抖音电商直播间中控台助手。扫码授权后，它代替你在抖音直播中控台上操作：
商品讲解弹窗、定时发言、评论监听与 AI 回复、商品批量上车、一键发红包。

任务**只在 Mini App 运行期间**执行。宿主停止进程或回收页面，任务即停，且不会自行恢复。

## 功能

| 入口 | 作用 |
| --- | --- |
| 打开中控台 | 在受控的浏览器窗口里打开抖音直播中控台 |
| 商品讲解弹窗 | 按设定的间隔与轮换顺序，把选中的商品讲解弹出来 |
| 自动发言 | 按间隔轮播预设话术，支持变体与随机间隔 |
| 自动上车 | 批量把选中的商品加入或移出讲解位 |
| AI 回复 | 读取直播评论，命中关键词后请宿主内置模型生成回复；可自动发送，也可留给你确认 |
| 一键发红包 | 按金额、份数与时长档位投放红包 |
| 开播自动启停 | 盯住开播状态，开播或下播时自动启停上述任务 |

支持两种身份，且登录态互不共用：达人（巨量百应 buyin）与抖店商家（fxg）。同一时间只运行其中一个。

## 运行要求

- **仅支持 Windows**。浏览器查找只覆盖 Windows 的安装路径，其他平台在授权与连接处即被拒绝。
- 本机需装有 Google Chrome 或 Microsoft Edge（工具以持久化 profile 驱动真实浏览器，不内置浏览器）。
- MiniMax Code 3.1.20 或更高（`engines.mcode`）。
- 无需构建，也不要 `npm install`。第三方运行时代码已内置在
  `miniapp/node/vendor/playwright-core`；删掉该目录，包将无法启动。

## 安装与打开

1. 在 MiniMax Code 的插件面板里，把完整的 `douyin-live-tool` 目录作为本地 Plugin 安装，并保留隐藏的
   `.minimax-plugin/` 文件夹。目录根目录即完整包，不要把导入指向子目录。
2. 从 Mini App 入口打开「抖音直播工具」，或让 Agent 打开。插件 ID 为 `douyin-live-tool`，页面路由为 `/dashboard`。

上游开发仓库：https://github.com/charlesnty612/douyin-live-tool

首次运行可能需要几分钟下载约 12 MB 的内置浏览器驱动。

## 首次使用

1. 选择身份（达人 / 抖店），同一时间只能用一个。
2. 点「授权」，会打开一个浏览器窗口停在抖音登录页，用抖音 App 扫码。
3. 登录完成后中控台在该窗口打开；回到 Mini App 页面按需开启任务，每项任务都有自己的开关与间隔。
4. 需要换身份时，先停止任务并断开连接。

## 测试环境

- MiniMax Code **3.1.21** 与 **3.1.20**，Windows 11（build 26200，x64）；Node.js 24.22.0 作为执行
  `miniapp/node/server.mjs` 的运行时。
- 同机安装的 Chrome 与 Edge，每个身份各自一个持久化 profile。
- 在该版本下已验证：
  - 从本地目录发布包，并从插件面板加载；
  - `/dashboard` 页面渲染全部七个入口，以及通过 SSE 推送的状态快照；
  - 授权步骤为两种身份分别打开正确的中控台地址，且两种身份的浏览器 profile 相互独立；
  - 各面板配置保存后，刷新页面仍能恢复；
  - 定时任务与开播监听的启动、停止；
  - 本地 HTTP 边界：仅回环地址、同源、JSON 请求体、自定义请求头、1 MB 请求体上限。

## 数据与访问

### 文件

所有持久数据都在宿主交给 Node 入口的插件数据目录（`context.dataDir`）里，该目录的位置由宿主掌管。

| 路径 | 内容 | 何时写 |
| --- | --- | --- |
| `state.json` | 所选身份、账号列表、AI 回复配置（模型、提示词、触发与排除关键词、限频）、任务与开播监听状态 | 每次变更即写，原子写（同目录临时文件 + fsync + rename）并串行化；文件读不动时改名为 `state.json.corrupt-<时间戳>` 备份后重建，不静默覆盖 |
| `browser-profiles/<名称>__<哈希>/` | 某「身份 + 账号」的 Chromium profile：cookie、登录态、localStorage、缓存 | 会话打开期间由浏览器写入 |

- 每个身份与账号一个独立 profile 目录，目录名由可读前缀加账号 id 的哈希组成，两个账号不可能共用登录态。
- 页面上的「清除登录数据」只删当前身份、当前账号的 profile 目录，删完会回读确认目录已不存在；该操作不可恢复。
- 读取：包内 `miniapp/` 下的自身文件，以及 `state.json`。查找浏览器可执行文件时检查这些固定路径：
  `%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe`、
  `%LOCALAPPDATA%\Microsoft\Edge\Application\msedge.exe`，以及 `C:\Program Files` 与
  `C:\Program Files (x86)` 下对应的位置。
- 不读取：工作区文件、宿主文件、用户会话内容、系统凭据库。

### 进程

Node 入口启动本机已安装的浏览器，参数以数组传入：

```
<chrome.exe 或 msedge.exe> --no-sandbox --disable-blink-features=AutomationControlled
```

并带上 `browser-profiles/` 下按账号独立的持久化 `--user-data-dir` 与 1280x800 视口。
不经过 shell，也不会把用户输入拼进命令行。除此之外不启动任何进程。

### 网络

Mini App 只接触下列域名，且都是它驱动的页面在访问：

| 域 | 用途 |
| --- | --- |
| `buyin.jinritemai.com` | 达人（巨量百应）登录页、直播中控台 |
| `fxg.jinritemai.com` | 抖店商家登录页、直播中控台 |
| `compass.jinritemai.com` | 电商罗盘大屏，评论监听的数据来源 |

- Node 进程自身不发起任何外部请求：它驱动浏览器，读取这些页面已有的 DOM 与响应。商品与上车动作走中控台页面自身的相对路径接口，在页面上下文内发起。
- 没有遥测、没有更新检查、没有统计上报，也不使用任何第三方 API Key。包内不含 API key、AppSecret、OAuth token 或 cookie。
- 被打开的抖音页面会像在任何浏览器里一样，从抖音自己的域名加载脚本与资源。

### 登录方式

是扫码登录：工具在可见的浏览器窗口里打开抖音登录页，由你用抖音 App 扫码。登录态留在磁盘上的浏览器 profile 中。
Node 进程从不读取 cookie、token 或口令；页面用它自己的 `fetch(..., { credentials: 'include' })` 与中控台通信。

### 宿主 Agent 轮次

应用声明 `agentAccess: ["session.run"]`，只用于 AI 回复：

- `context.agent.models()` 读取当前 MiniMax Code 订阅可用的模型列表，供页面选择；不涉及外部模型供应商，也不需要 API Key。
- `context.agent.run()` 每条 AI 回复运行一次。提示词包含观众评论内容与昵称，以及你设置的指令文本与关键词。**不希望评论内容发送给该模型，就不要开启 AI 回复。**
- 若在插件详情里关掉该权限，AI 回复会以 `NOT_PERMITTED` 失败并在页面提示，其余功能照常工作。

未使用：不列出也不读取你的会话（未声明 `session.read`）；不调用任何 MCP 或 Connector 工具（未声明 `toolAccess`）。

### 其他权限

不使用麦克风、摄像头、系统通知，也不读取你正停留在宿主的哪个页面。页面完全没有调用 `window.mcode`，
只通过宿主分配的回环端口与自己的 Node 入口通信。

## 已知限制

- **「未确认」不等于已发送。** 抖音没有可证实的发送成功信号，工具只采信一个：发送后输入框被清空。
  其他结果一律显示为**待人工核查**，既不显示已发送，也不重试——重试可能重复对外发言。
- 该判定需要真机标定。若真实中控台清空输入框晚于 2.5 秒或根本不清空，消息会频繁落到「待人工核查」。
  这是刻意选的保守行为。
- 红包投放、商品上车、AI 自动发送都会对直播间产生真实可见的影响，未在生产账号上做过端到端验收。
- 同一时间只运行一个身份；两种身份各自独立的浏览器分区，不共用登录态。

## 致谢

本 Mini App 由 MiniMax Code 的 MiniMax-M4 模型协助开发。

## 许可

MIT，见 `LICENSE`。内置的 `playwright-core` 保留其自身的 Apache-2.0 许可，位于
`miniapp/node/vendor/playwright-core/LICENSE`。
