# 多 Agent 群聊室（`agent-roundtable`）

把几个 Agent 请进同一个房间：它们轮流发言、在共享任务板上分工、互相挑毛病，主持人负责裁决，
并在目标真正达成时收口。界面为中文，Agent 会用你目标所用的语言回答。

[English](README.md)

## 能做什么

- **四个内置角色。** 主持人（主持讨论、裁决分歧、宣布收敛）、规划者（把目标拆成子任务并分配）、
  执行者（真正动手做事）、审查者（找漏洞、缺项和站不住脚的说法）。每个角色会优先绑定本机已装的
  Agent（`explore`、`worker`、`verifier`），没有就回落到你的默认 Agent。
- **可以加入自己的 Agent。** 左栏会列出本机所有已装 Agent，随时可以把其中任何一个拉进房间。
- **自由协商，不是固定流水线。** 没有预设剧本。每一次发言，Agent 都能看到目标、到目前为止的讨论记录、
  当前任务板，以及分配给自己的待办。
- **共享任务板。** Agent 用 `assign` 提出的分工会变成带编号的任务（`T1`、`T2`……）并标注负责人；
  Agent 用 `finished` 标记已完成的条目，主持人 `done` 后整块任务板收口。
- **权限始终在你手里。** Agent 想读写文件、执行命令或调用工具时，房间里会弹出授权卡片，由你选择
  「允许一次」或「拒绝」——插件不会替你做决定。
- **房间会被保存。** 每个房间都以 JSON 落盘，重开应用后依然在。
- **停止是真的停。** 「停止」会中止正在跑的那一回合；超时的那一回合同样会在宿主里被中止，会话被释放，
  下一回合从干净状态开始，不会因为会话还占着而失败。

## 一轮协商怎么跑

1. 写下目标，点「开始协商」。
2. 房间最多跑 **2 轮**；每轮各角色按顺序发言，主持人最后发言；一次运行最多 **10 次发言**。
3. 每个参与者的回复是一个小 JSON：

   ```json
   {
     "say": "发言：结论、进展或要指出的问题",
     "assign": [{ "to": "参与者名字", "task": "要对方做的事" }],
     "finished": ["T1"],
     "progress": 0.6,
     "needs": ["需要谁补充什么"],
     "done": true
   }
   ```

   `done` 只有主持人能写，其他角色不输出这个字段。
4. 主持人把 `"done"` 设为 `true` → 房间状态变为**已收敛**，结论被存档并显示在任务板上方。
5. 如果轮次先耗尽，主持人会被要求给出最终总结；如果这次调用也失败或超时，房间会回落到主持人的
   最后一次发言，保证房间不会以空白收场。

单次发言有 90 秒超时兜底。超时后这一回合会在宿主里被真正中止：会话被释放，挂起的授权请求一并结束，
下一回合从空闲会话开始，不会踩到「会话忙」的坑；没答复过的授权卡片会变成「已超时失效」，而不是一个点了没反应的按钮。
「停止」同样会中止正在进行的回合，迟到的回复也不会再改动或落盘已停止的房间。

## 安装

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，命名为
`agent-roundtable/`（默认 `~/.minimax/plugins/agent-roundtable/`；根 README 的 Install 一节会说明该
目录位置）。重启 MiniMax Code，然后对 Agent 说「打开多 Agent 群聊室」。

## Tested environment

- MiniMax Code 3.1.29，Windows 11（10.0.26200，64 位）。本包已发布到 Host 运行时并在应用内打开。
- 客户端验收覆盖：新建房间与切换房间、目标输入框、成员列表与 Agent 选择器、重开应用后房间仍在、
  任务板按 `T` 编号渲染并显示负责人。
- 完整跑通一次 2 轮收敛：规划者把目标拆成三个方向，执行者产出 6 条候选，审查者逐字指出站不住脚的
  措辞，主持人定下调性与字数上限并收口，最终给出 3 条终稿与推荐；房间状态为 `converged`、
  `progress` 为 1，结论正常显示。
- 授权路径也做了验证：在一次 Agent 试图写文件的运行中出现两张授权卡片，各自绑定自己的请求，两个都
  选择「拒绝」，相关回合在超时后被跳过，房间没有崩。
- 失败路径同样验证过：轮次用尽后的强制总结能产出结论；模型临时不可用时重试一次，之后回落到主持人最后
  一次发言。
- 验收期间页面控制台无报错，也没有失败的请求。
- 未验证项：macOS 与 Linux 客户端、低于 3.1.20 的客户端，以及确实需要写文件或联网查资料的目标——
  这类目标需要你先手动放行一次授权。

## Data & access

- 文件：Node 入口启动时只读取本包自带的 `miniapp/client/index.html`。房间状态按房间写成
  `context.dataDir` 下的 JSON 文件（先写临时文件再改名，保证原子性），也只回读这些文件；除本包和
  自己的数据目录外不读任何文件。
- 网络：本包不发起任何对外请求。Node 服务只监听 Host 分配的回环地址（`context.listen`），页面不加载
  任何外部资源——标记、样式、脚本和图标都在包内。
- 进程：无，不会启动任何子进程。
- Agent 回合：有。每个参与者一个 Agent 会话（主持人用你的默认 Agent，其余角色在已安装时用
  `explore`、`worker`、`verifier`），每个回合是一次 `context.agent.run` 调用——一次运行最多 10 次
  发言，外加一次强制总结调用。本包声明 `permissions.agent: ["run"]`，因此这些会话带有你自己的
  Agent 工具集（文件、Shell、MCP），它们的行为属于你的 Agent，而不是本包。
- 读取的会话：无。本包未声明 `permissions.session`，读不到你的对话；它只创建自己的 Agent 会话，
  并保存自己房间的讨论记录副本。
- 调用的工具与连接器：本包自身不调用——没有声明 `permissions.tool` 或 `permissions.connector`。它
  启动的 Agent 可能调用自己的工具；每一个 `permission.requested` 事件都会在房间里展示给你，你的
  决定会原样回传，所以任何动作都只在你「允许一次」之后才会执行。
- 麦克风、摄像头与通知：均未使用。
- 读取 Host 导航：未使用。
- 处理的文件扩展名：仅 `.json`——本包写在 `context.dataDir` 里的房间状态。
- 状态位置：讨论记录、任务板、成员与结论保存在 `context.dataDir/<room-id>.json`，该位置由 Host 所有，
  请视为不透明。页面本身只在浏览器 `localStorage` 的 `agent-roundtable.theme` 下保存主题偏好。
- 权限声明：`miniapp/miniapp.json` 声明 `permissions.agent: ["run"]` 与
  `"engines": { "mcode": ">=3.1.20" }`，因为它会启动 Agent 会话并使用当前的权限模型。

## 文件说明

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
catalog.json                  供仓库 README 表格使用的目录条目
miniapp/miniapp.json          载荷根目录、Node 入口、页面路由、权限
miniapp/client/index.html     /dashboard 页面
miniapp/client/client-api.ts  页面 API 的类型声明，运行时不会加载
miniapp/node/server.mjs       Node 入口：start(context) → { dispose }
miniapp/node/miniapp-api.ts   运行时上下文的类型声明
icon.png                      插件图标
LICENSE                       MIT
```

## License

[MIT](./LICENSE)
