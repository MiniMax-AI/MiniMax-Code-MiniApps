# 穿搭教练（`outfit-coach`）

[English](./README.md)

按你的身高体重给成套穿搭的 Mini App：按场合切换，每件单品带搜索关键词和购买入口，还能让 AI 按需定制一套。

## 它做什么

- 六个场合（通勤、约会、周末、运动、旅行、正式），每个场合两套完整搭配。每件单品写明品类、建议版型与材质、搜索关键词和预算区间。
- 每件单品有三个购买入口（京东、小红书、淘宝），点开是搜索结果页；另有「复制关键词」，可以粘贴到任何购物 App。点购买入口时也会同时复制关键词。
- 身材档案（身高、体重、单件预算上限、体型特点），超出预算的单品会被标出。体型特点会追加版型规则并写进 AI 提示词，不改变预览图。
- 「AI 定制」：按档案、当前场合和补充需求跑一次 Agent 回合，方案流式显示在页面里，可以继续调整、取消或保存。
- 「我的清单」：保存的搭配和 AI 方案，存在本机。

它不读取价格和库存。价格、库存、尺码以打开的平台为准。搭配预览图是 AI 生成的虚拟模特上身示意，不是商品图，模特也不是真实人物。

## 安装

把整个目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，目录名为 `outfit-coach/`（默认是 `~/.minimax/plugins/outfit-coach/`，根 README 的 Install 一节有说明）。重启 MiniMax Code，然后让 Agent「打开穿搭教练」。

需要 MiniMax Code 3.1.20 或更高版本。

## Tested environment

- MiniMax Code 3.1.24，Windows 11（内部版本 10.0.26300）。从工作区包安装，通过 Agent 打开。
- 在应用内置 Browser 里实际跑过：初始视图与布局、切换六个场合、加入清单后刷新页面、改预算上限（超预算单品被标出）、复制关键词、一次 AI 生成并保存、一次继续调整并取消，以及控制台和网络日志（无报错、无失败请求）。十二张模特预览图全部加载。体型特点选过、保存过，刷新后仍然生效。
- 未验证：暗色主题的实际渲染（两套主题变量都写了，只看过亮色）、「在对话中查看」按钮、页面内的工具授权卡片与提问卡片、从页面点开京东 / 小红书 / 淘宝链接。

## Data & access

- 文件：只读自己的 `miniapp/client/*` 和 `miniapp/node/server.mjs`。在 Host 提供的 `context.dataDir` 里写一个 JSON 文件 `state.json`（身材档案、已保存搭配、已保存 AI 方案），原子写入。
- 网络：应用本身不发请求。购买入口是普通链接，指向 `search.jd.com`、`www.xiaohongshu.com`、`s.taobao.com`，点击后在浏览器打开。
- 进程：无。
- Agent 回合：`permissions.agent: ["run"]`。每点一次「生成一套」或「在上一套上调整」跑一个回合，走 `window.miniapp.agent.run`。页面流式显示回复，遇到 `permission.requested` 在页面内让用户决定，Agent 提问时提供 `agent.open`。
- 读取对话：无。没有声明 `permissions.session`。
- 调用的工具与 Connector：无。
- 麦克风、摄像头、通知：不使用。
- Host 导航读取：不使用。页面通过 `host.ui.subscribe` 跟随 Host 主题。
- 剪贴板：点购买入口或「复制关键词」时写入搜索关键词。
- 状态：`context.dataDir/state.json`，以及页面 `localStorage` 里的当前场合。
- 最低客户端：MiniMax Code 3.1.20（`permissions`、`window.miniapp`）。

## 许可

[MIT](./LICENSE)
