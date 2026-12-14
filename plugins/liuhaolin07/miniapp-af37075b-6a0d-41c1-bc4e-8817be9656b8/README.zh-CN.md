# 工作群（`miniapp-af37075b-6a0d-41c1-bc4e-8817be9656b8`）

[English](./README.md) | 简体中文

MiniMax Code 里的聊天式工作群。你和多个 Agent 在同一个群里：@ 需要的成员，每个成员用自己的会话回复，成员可以在回复里 @ 其他成员接力。Agent 的工具审批和提问都以卡片形式出现在群里，不需要切到别的聊天。

## 安装

把整个目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，目录名为
`miniapp-af37075b-6a0d-41c1-bc4e-8817be9656b8/`（默认 `~/.minimax/plugins/`，根 README 的安装一节说明了该目录的位置）。重启 MiniMax Code，然后让 Agent「打开工作群」。

## 使用

- 群内预置四位成员，分别绑定你已配置的 Agent：协调者（默认 Agent）、调研（Explore）、执行（Worker）、评审（Verifier）。可以随时添加、编辑或删除成员；成员可以绑定真实 Agent，也可以是带职责指令的自定义角色。
- 用 `@名称`（或输入框上方的胶囊）点名成员，被点名的成员回复；不点名时由协调者回复。成员在回复里 @ 其他成员时，被点名的成员会排在其后发言，最多接力 3 层、每条消息最多 6 次运行。
- 成员需要调用工具时，群里会出现审批卡，显示工具名、原因和参数；你选择「允许一次」或「拒绝」之前不会执行。成员向你提问时会出现问卷卡，提交后自动续跑。
- 每个成员保持自己的会话，会记得之前做过什么。「重置会话」让它从新会话开始，「在会话中查看」把该成员的会话在聊天侧栏打开。
- 「停止」取消某个成员正在进行的回合，「全部停止」取消所有排队和进行中的回合，「清空对话」删除聊天记录并重置所有会话。
- 成员、消息、审批和问题由 Node 服务持久化，重启或页面被回收后群会恢复；因重启中断的审批卡会显示为已失效，不会一直挂着。

## 测试环境

- MiniMax Code 3.1.19，Windows 11（x64）。从工作区包安装，通过 Agent 打开。客户端验收覆盖：初始视图与空状态、成员面板、添加成员 → 刷新后仍在 → 带确认框删除、发送消息 → 真实 Agent 回合完成并渲染、清空对话。控制台无错误，网络无失败请求。
- 未在真实回合中触发：工具审批卡、问卷卡、停止按钮、在侧栏打开成员会话。这些路径在模拟 Agent 运行时下验证过，点名接力、会话延续、成员校验和重启恢复也在其中。
- 本包有意使用旧的 `agentAccess` 与 `window.mcode.miniapp` 写法，以便在 3.1.20 之前的客户端上也能加载。声明了 `agentAccess` 与 `agentConcurrency`，最低客户端为 MiniMax Code 3.1.2。

## 数据与权限

- 文件：只读取自身的 `miniapp/client/*` 资源；在宿主提供的 `context.dataDir` 中写入一个 JSON 状态文件 `group-state.json`。
- 网络：除宿主分配的本地回环端口外不访问其他地址。
- 进程：不启动子进程。
- Agent 回合：会。`agentAccess: ["session.run"]` 让成员以该 Agent 的完整能力（文件、Shell、Skills、MCP）运行回合，同时最多 4 个。Node 发起的回合在本 Mini App 自己的 Agent 目录中工作；从某个聊天里打开的页面发起的回合使用该聊天的项目目录。
- 读取的会话：不读取你的任何自有会话，只使用本 Mini App 自己创建的会话。
- 调用的工具与连接器：不直接调用。Agent 可能调用自己的工具；每个 `permission.requested` 都会显示在页面上，只有你做出选择后才会以 `allowOnce` 或 `deny` 回应。
- 麦克风、摄像头、通知：不使用。
- 读取宿主导航：不使用。
- 处理的文件扩展名：无。
- 状态：成员、消息、审批和问卷存放在 `context.dataDir`；未发送的草稿和滚动位置存放在页面的 `sessionStorage`。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
miniapp/miniapp.json          载荷根目录、Node 入口、页面路由、agentAccess
miniapp/client/index.html     /group 页面
miniapp/client/styles.css     页面样式
miniapp/client/app.js         页面逻辑：轮询、渲染、卡片、成员表单
miniapp/node/server.mjs       Node 入口：start(context) → { dispose }
miniapp/node/miniapp-api.ts   运行时上下文的类型声明，运行时不会加载
icon.png                      插件图标
```

## 许可

[MIT](./LICENSE)
