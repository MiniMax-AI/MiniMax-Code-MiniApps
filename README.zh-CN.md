# MiniMax Code MiniApps

[English](README.md) | 简体中文

**MiniMax Code 桌面端 MiniApp 官方社区仓库**。发现实用工具、有趣的小应用，也可以在这些作品的基础上制作自己的 MiniApp。

[产品理念](#追求-human-in-the-loop迈向-agent-os) · [架构](#架构) · [浏览作品](#miniapps) · [开始使用](#开始使用) · [贡献作品](CONTRIBUTING.zh-CN.md) · [反馈问题](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/issues)

## 关于本仓库

本仓库面向开源社区开放：任何开发者都可以通过 Pull Request 贡献自己的 MiniApp 插件。MiniApp 是以 MiniMax Plugin 形式承载的交互式应用。本仓库收录开发者贡献的完整插件包，每个作品都包含独立使用所需的文件、源码和说明。

作品按作者存放在 `plugins/<github-username>/<plugin-id>/` 下。你可以下载后手动安装到 MiniMax Code，也可以参考源码开发自己的作品。

## 追求 Human in the Loop，迈向 Agent OS

我们相信，Agent 正在演进为下一代操作系统（OS）。在这一范式转移下，插件不再只是简单的功能扩展，插件即软件，插件即 App（MiniApp）。

与此同时，各行各业的真实生产力依然扎根于高度专业化的工作环境中。单纯的“对话式交互（Chat UI）”无法替代专业工具的精准控制与复杂视图。未来的专业工作流，不应是让用户离开工作台去迁就 AI，而是让专业工作环境与 AI 深度共生——将 AI 内化为像水电、计算、存储一样可随时调用的底层原子能力。通过构建生长在 Agent OS 之上的专业级 MiniApps，我们致力于连接垂直领域的专业交互界面与底层的 AI 原生算力，重塑各行各业的工作方式。

**MiniApp 的产品立场：让人始终参与协作与决策（Human-in-the-Loop）。**

我们尊重每一个行业、每一种职业，也尊重每个人长期积累的专业能力。AI 应该成为你最聪明的执行者，放大你的能力，而不是替你假装拥有专业能力。MiniApp 想做的，就是把从打磨到交付这一被切碎的过程重新接起来。

所以，我们希望通过 MiniApp，为每个行业提供一个属于自己的**专业 IDE 框架**——一个既能让 AI 在其中工作，也能让人随时审核、修改、确认的地方。

**在这里，用户可以：**

- **接入能力：** 稳定接入并使用各类开源 MCP 和第一方插件，将数据与操作接入自己的专业工作流。
- **构建界面：** 构建自己的工作界面，让每个行业拥有真正适合自己的工作台。
- **随时协作：** 让 Agent 成为随时可用、值得信赖的工作助手。当然，你也可以让它做任何有意思的事情！

在我们设想的工作方式里，律师不会把 AI 写的诉状直接提交给法院；分析师不会直接依据 AI 生成的观点作出投资决策；运营人员也不会把 AI 生成的活动方案原封不动地上线。

但他们会让 AI 帮自己研究背景、整理材料、完成初稿、完善表达、发现遗漏，然后回到自己的专业工作台中，**审阅、修改、确认，再让 AI 继续推进。**

## 架构

MiniApp 本质上是运行在 MiniMax Code 桌面宿主中的完整 MiniMax Plugin，由四层协同工作：

- **宿主桥接与权限控制：** 宿主统一管理 Electron 页面承载、按需启停的 Node 进程生命周期、本地回环鉴权、凭证隔离与分组 `permissions` 逐项开关，并向 Agent 提供同包声明的 `skills`、子代理 `agents`、`hooks` 与 `mcpServers`。
- **展示层（Chromium 多形态页面）：** 使用 HTML、CSS 和 JavaScript 渲染在对话侧边栏（`surface.path`）、独立/置顶桌面窗口（`surface.window`）或文件扩展名关联视图（`fileHandlers`）中。宿主凭证不进入页面；页面在授权范围内通过 `window.miniapp`（`agent.*`、`session.*`、`tool.request`、`host.*`、`files.subscribe`、`speech.transcribe`）与宿主双向协作。
- **应用层（Node.js 运行时）：** `start(context)` 注册本地回环 `node:http` 路由并在监听就绪后返回；请求处理函数负责领域逻辑与 `context.dataDir` 私有目录持久化，按需调用 `context.agent` / `context.session` 调度回合或监听会话，并可向宿主 MCP 客户端暴露受管理的 `mcpEndpoints`。
- **已安装 MCP、连接器与本地/外部接入：** Node 请求处理函数可通过 `context.tool`（受用户全局权限规则与授权弹窗约束）调用已安装的 MCP 与连接器工具，或通过 `context.connector` 调用安装时授予的指定连接器（均无需接触原始密钥）；同时可按需自管本地文件读写、`child_process` 子进程与外部 HTTPS 请求。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture/miniapp-technical-architecture-dark.png">
  <img alt="MiniApp 技术架构图：MiniMax Code 桌面宿主、多形态展示层、Node.js 应用运行时、同包插件扩展能力、宿主桥接与权限控制、Agent 与宿主会话、已安装 MCP 与连接器网关，以及本机环境与外部服务" src="docs/architecture/miniapp-technical-architecture.png">
</picture>

## MiniApps

<!-- miniapps-showcase:start -->
**共收录 107 款 MiniApp** — [官方与精选](#官方与精选) · [Agent 协作与工作流](#agent-协作与工作流)（17） · [开发、Git 与终端运维](#开发git-与终端运维)（17） · [影像、3D 与创作工坊](#影像3d-与创作工坊)（16） · [写作、办公与业务运营](#写作办公与业务运营)（23） · [模型、Token 用量与配置](#模型token-用量与配置)（13） · [桌面陪伴、学习与生活娱乐](#桌面陪伴学习与生活娱乐)（21）

### 官方与精选

<table width="100%">
<tr>
<td width="50%" valign="top"><a href="plugins/minimax-ai/minimax-bot/"><img src="plugins/minimax-ai/minimax-bot/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/minimax-ai/minimax-bot/"><strong>MiniMax Bot</strong></a> · <sub><a href="https://github.com/MiniMax-AI">MiniMax-AI</a></sub><br>【官方插件】把 MiniMax Code 变成常驻的 Bot 团队：总管 Bot 帮你组建团队…</td>
<td width="50%" valign="top"><a href="plugins/minimax-ai/minimax-pet/README.zh-CN.md"><img src="plugins/minimax-ai/minimax-pet/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/minimax-ai/minimax-pet/README.zh-CN.md"><strong>MiniMax Pet</strong></a> · <sub><a href="https://github.com/MiniMax-AI">MiniMax</a></sub><br>桌面会话、叠放任务提醒、MiniMax 订阅额度、Windows 交付物预览和新版潮音动画</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/hanzijie/self-drive-route-planner/README.zh-CN.md"><img src="plugins/hanzijie/self-drive-route-planner/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/hanzijie/self-drive-route-planner/README.zh-CN.md"><strong>自驾规划</strong></a> · <sub><a href="https://github.com/HanZijie">HanZijie</a></sub><br>【官方插件】规划自驾路线、地点搜索、候选算路与小红书 3:4 行程图；支持演示模式</td>
<td width="50%" valign="top"><a href="plugins/hanzijie/cq-viewer/README.zh-CN.md"><img src="plugins/hanzijie/cq-viewer/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/hanzijie/cq-viewer/README.zh-CN.md"><strong>CadQuery Viewer</strong></a> · <sub><a href="https://github.com/HanZijie">HanZijie</a> · <a href="https://github.com/flowful-ai">flowful-ai</a></sub><br>在对话里打开时列出对话所在文件夹里的 STL / STEP（保留装配零件名称、颜色和真实边线），按住哪里就绕哪里旋转…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/klarkxy/cutline/"><img src="plugins/klarkxy/cutline/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/klarkxy/cutline/"><strong>Cutline</strong></a> · <sub><a href="https://github.com/klarkxy">klarkxy</a></sub><br>浏览器里的视频剪辑台：时间线剪切、字幕、动效、调色与导出，聊天里一句话就能剪片</td>
<td width="50%" valign="top"><a href="plugins/antianqi/ai-node-canvas/README.zh-CN.md"><img src="plugins/antianqi/ai-node-canvas/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/antianqi/ai-node-canvas/README.zh-CN.md"><strong>AI 节点画布</strong></a> · <sub><a href="https://github.com/antianqi">antianqi</a></sub><br>MiniMax Code 里的无限画布节点图：把文本、图片、视频、音频的生成接成一张图，结果顺着连线往下传…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/klarkxy/editor/README.zh-CN.md"><img src="plugins/klarkxy/editor/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/klarkxy/editor/README.zh-CN.md"><strong>Editor 协同编辑器</strong></a> · <sub><a href="https://github.com/klarkxy">klarkxy</a></sub><br>停在对话侧边的 Notion 风格 Markdown 编辑器：每次发送前自动同步最新改稿增量与光标位置…</td>
<td width="50%" valign="top"><a href="plugins/yujiachen-y/repo-xray/README.zh-CN.md"><img src="plugins/yujiachen-y/repo-xray/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/yujiachen-y/repo-xray/README.zh-CN.md"><strong>仓库透视</strong></a> · <sub><a href="https://github.com/yujiachen-y">yujiachen-y</a></sub><br>从 Git 历史看懂一个代码仓库：可逐层下钻的代码地图、热点与 Bug 磁铁、高风险文件、负责人与知识流失…</td>
</tr>
</table>

### Agent 协作与工作流

<table width="100%">
<tr>
<td width="50%" valign="top"><a href="plugins/huixin615/agent-flow/README.zh-CN.md"><img src="plugins/huixin615/agent-flow/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/huixin615/agent-flow/README.zh-CN.md"><strong>Agent 协作透视</strong></a> · <sub><a href="https://github.com/Huixin615">Huixin615</a></sub><br>手动导入插件 Hook 记录，查看原生 task 调用与子 Agent 运行区间；有明确 ID 时关联父子任务。</td>
<td width="50%" valign="top"><a href="plugins/antianqi/an-bot-team/"><img src="plugins/antianqi/an-bot-team/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/antianqi/an-bot-team/"><strong>An-bot-team 团队</strong></a> · <sub><a href="https://github.com/antianqi">antianqi</a></sub><br>现在的 bot 像一个人轮流带着几个面具跟你聊天；An-bot-team 给你一支真正各有能力、各有性格的团队…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/antianqi/bunny-ball/README.zh-CN.md"><img src="plugins/antianqi/bunny-ball/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/antianqi/bunny-ball/README.zh-CN.md"><strong>Bunny 悬浮球</strong></a> · <sub><a href="https://github.com/antianqi">antianqi</a></sub><br>Bunny 的拓展形态，通往它的唯一入口，随时随地都能打开：桌面上常驻的兔子头像悬浮球，可拖拽吸边…</td>
<td width="50%" valign="top"><a href="plugins/andre-1998/bunny-space-station/README.zh-CN.md"><img src="plugins/andre-1998/bunny-space-station/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/andre-1998/bunny-space-station/README.zh-CN.md"><strong>Bunny 空间站</strong></a> · <sub><a href="https://github.com/Andre-1998">Andre-1998</a></sub><br>本地任务与会话记录的只读指挥台：四个状态口径、凭印象就能搜的检索、交付物就地预览与定位</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/jude5201/cursor-session-migration/README.zh-CN.md"><img src="plugins/jude5201/cursor-session-migration/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/jude5201/cursor-session-migration/README.zh-CN.md"><strong>Cursor 会话迁移</strong></a> · <sub><a href="https://github.com/Jude5201">Jude5201</a></sub><br>扫描本机 Cursor 的 Agent 会话，勾选并确认后迁入 MiniMax Code，迁完可在任务列表里打开并继续看原文</td>
<td width="50%" valign="top"><a href="plugins/danielwalnut/deepseek-chat-migration/README_ZH.md"><img src="plugins/danielwalnut/deepseek-chat-migration/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/danielwalnut/deepseek-chat-migration/README_ZH.md"><strong>DeepSeek 会话迁移</strong></a> · <sub><a href="https://github.com/DanielWalnut">DanielWalnut</a></sub><br>在本机预览 DeepSeek 网页版官方导出包，恢复分支和附件，并用自带的导入脚本把选中对话导入成 MiniMax Code 原生会话</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/charlesnty612/miniapp-market/README.zh-CN.md"><img src="plugins/charlesnty612/miniapp-market/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/charlesnty612/miniapp-market/README.zh-CN.md"><strong>MiniApp 市场</strong></a> · <sub><a href="https://github.com/charlesnty612">charlesnty612</a> · dazhi</sub><br>浏览社区轻应用，查看权限声明，支持在 macOS 和 Windows 上安装、更新、卸载和回滚轻应用。</td>
<td width="50%" valign="top"><a href="plugins/minimax-ai/minimax-bot/"><img src="plugins/minimax-ai/minimax-bot/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/minimax-ai/minimax-bot/"><strong>MiniMax Bot</strong></a> · <sub><a href="https://github.com/MiniMax-AI">MiniMax-AI</a></sub><br>【官方插件】把 MiniMax Code 变成常驻的 Bot 团队：总管 Bot 帮你组建团队…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/openviking/mini-studio/"><img src="plugins/openviking/mini-studio/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/openviking/mini-studio/"><strong>OpenViking Mini Studio</strong></a> · <sub>OpenViking</sub><br>只读浏览和搜索 OpenViking 上下文、预览内容，并把选中的 URI 或内容加入对话</td>
<td width="50%" valign="top"><a href="plugins/avatasia/mmc-trajectory/README.zh-CN.md"><img src="plugins/avatasia/mmc-trajectory/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/avatasia/mmc-trajectory/README.zh-CN.md"><strong>会话轨迹</strong></a> · <sub><a href="https://github.com/avatasia">avatasia</a></sub><br>按轮次浏览一段会话的模型轨迹：消息流、思考过程、工具调用与结果、token 用量与每轮耗时</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/stevenjj33/workflow-console/README.zh-CN.md"><img src="plugins/stevenjj33/workflow-console/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/stevenjj33/workflow-console/README.zh-CN.md"><strong>动态工作流控制台</strong></a> · <sub><a href="https://github.com/stevenjj33">stevenjj33</a></sub><br>在一个页面里运行并盯住 MiniMax Code 动态工作流：实时状态、按阶段与依赖画出的流程图、节点输出、审核与控制、模板与报告导出</td>
<td width="50%" valign="top"><a href="plugins/amszuidas/momo-collab/README.zh-CN.md"><img src="plugins/amszuidas/momo-collab/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/amszuidas/momo-collab/README.zh-CN.md"><strong>协作 · MoMo</strong></a> · <sub><a href="https://github.com/amszuidas">amszuidas</a></sub><br>项目管家 MoMo：把随手的想法、截图和链接攒成想法，写清后变成任务，派 Agent 会话带着完整背景去执行…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/lyh2008726/agent-roundtable/README.zh-CN.md"><img src="plugins/lyh2008726/agent-roundtable/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/lyh2008726/agent-roundtable/README.zh-CN.md"><strong>多 Agent 群聊室</strong></a> · <sub><a href="https://github.com/lyh2008726">lyh2008726</a></sub><br>把多个 Agent 拉进同一个房间：轮流发言、在共享任务板上分工，主持人判定目标是否收敛。</td>
<td width="50%" valign="top"><a href="plugins/liuhaolin07/miniapp-af37075b-6a0d-41c1-bc4e-8817be9656b8/README.zh-CN.md"><img src="plugins/liuhaolin07/miniapp-af37075b-6a0d-41c1-bc4e-8817be9656b8/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/liuhaolin07/miniapp-af37075b-6a0d-41c1-bc4e-8817be9656b8/README.zh-CN.md"><strong>工作群</strong></a> · <sub><a href="https://github.com/liuhaolin07">liuhaolin07</a></sub><br>聊天式工作群：多个 MiniMax Code Agent 在同一个群里回复、互相 @ 接力，工具审批和提问以卡片形式在页面里完成</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/apageoflove/skill-inspector/README.zh-CN.md"><img src="plugins/apageoflove/skill-inspector/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/apageoflove/skill-inspector/README.zh-CN.md"><strong>技能检查器</strong></a> · <sub><a href="https://github.com/apageoflove">apageoflove</a></sub><br>装 Skill 或插件前，先看看里面写了哪些命令、域名和包外路径。</td>
<td width="50%" valign="top"><a href="plugins/skypata/prompt-enhancer/"><img src="plugins/skypata/prompt-enhancer/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/skypata/prompt-enhancer/"><strong>提示词增强器</strong></a> · <sub><a href="https://github.com/skypata">skypata</a></sub><br>把一句话改写成可以直接交给编码助手的完整提示词，模型清单与推理等级取自 MiniMax Code 自己的配置，改写走你已登录的账号</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/zhuyankarl/submission-workbench/README.zh-CN.md"><img src="plugins/zhuyankarl/submission-workbench/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/zhuyankarl/submission-workbench/README.zh-CN.md"><strong>插件上架材料工作台</strong></a> · <sub><a href="https://github.com/zhuyankarl">zhuyankarl</a></sub><br>填写插件清单与上架信息，逐项核对必填字段与内容一致性，生成可审核的上架材料包并标出缺失项…</td>
<td width="50%" valign="top"></td>
</tr>
</table>

### 开发、Git 与终端运维

<table width="100%">
<tr>
<td width="50%" valign="top"><a href="plugins/leorand-dev/airterm/README.zh-CN.md"><img src="plugins/leorand-dev/airterm/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/leorand-dev/airterm/README.zh-CN.md"><strong>AirTerm</strong></a> · <sub><a href="https://github.com/Leorand-dev">Leorand-dev</a></sub><br>在一个列表里管理 SSH、RDP 与 VNC 主机，直接在 MiniMax Code 内连接：完整终端…</td>
<td width="50%" valign="top"><a href="plugins/ryze-t/fiora-audit/README.zh-CN.md"><img src="plugins/ryze-t/fiora-audit/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/ryze-t/fiora-audit/README.zh-CN.md"><strong>Fiora 代码审计</strong></a> · <sub><a href="https://github.com/Ryze-T">Ryze-T</a></sub><br>对本机代码仓库做证据优先的静态安全审计，支持可追溯的 AI 复核。</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/microbiosis/git-tree/README.zh-CN.md"><img src="plugins/microbiosis/git-tree/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/microbiosis/git-tree/README.zh-CN.md"><strong>Git 提交树</strong></a> · <sub><a href="https://github.com/Microbiosis">Microbiosis</a></sub><br>查看本机 Git 仓库的提交历史：泳道提交图、分支/标签、提交详情与文件改动统计，支持筛选偏好持久化与可选自动刷新</td>
<td width="50%" valign="top"><a href="plugins/start3208/github-star-shelf/README.zh-CN.md"><img src="plugins/start3208/github-star-shelf/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/start3208/github-star-shelf/README.zh-CN.md"><strong>GitHub 收藏夹</strong></a> · <sub><a href="https://github.com/start3208">start3208</a></sub><br>把 GitHub Star 分进收藏夹，按名称、README 和备注搜索…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/zxcvbnm2002/miniapp-c7069059-7166-44a3-a655-6bc7619f133c/README.zh-CN.md"><img src="plugins/zxcvbnm2002/miniapp-c7069059-7166-44a3-a655-6bc7619f133c/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/zxcvbnm2002/miniapp-c7069059-7166-44a3-a655-6bc7619f133c/README.zh-CN.md"><strong>iPhone 界面</strong></a> · <sub><a href="https://github.com/zxcvbnm2002">zxcvbnm2002</a></sub><br>在 macOS 上查看已连接的 iPhone 或模拟器画面，USB 真机优先实时视频并自动回退截图…</td>
<td width="50%" valign="top"><a href="plugins/boldandigital/mailgun-dashboard/"><img src="plugins/boldandigital/mailgun-dashboard/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/boldandigital/mailgun-dashboard/"><strong>Mailgun 数据面板</strong></a> · <sub><a href="https://github.com/boldandigital">boldandigital</a></sub><br>查看 Mailgun 发信域名的投递统计、DNS 健康状态和近期事件。</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/microbiosis/mcp-oauth-console/README.zh-CN.md"><img src="plugins/microbiosis/mcp-oauth-console/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/microbiosis/mcp-oauth-console/README.zh-CN.md"><strong>MCP OAuth 令牌台</strong></a> · <sub><a href="https://github.com/Microbiosis">Microbiosis</a></sub><br>给需要 OAuth 的 MCP 服务器完成登录：设备码或授权码 + PKCE 流程…</td>
<td width="50%" valign="top"><a href="plugins/beijinghulei139/ssh-terminal/README.zh-CN.md"><img src="plugins/beijinghulei139/ssh-terminal/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/beijinghulei139/ssh-terminal/README.zh-CN.md"><strong>Minimax SSH</strong></a> · <sub><a href="https://github.com/beijinghulei139">beijinghulei139</a></sub><br>在 MiniMax Code 内管理 SSH 服务器并打开交互式终端：本地加密保存密码、地址默认掩码可点开…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/beijinghulei139/minimax-ide-tree/README.zh-CN.md"><img src="plugins/beijinghulei139/minimax-ide-tree/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/beijinghulei139/minimax-ide-tree/README.zh-CN.md"><strong>MiniMax-ide-tree</strong></a> · <sub><a href="https://github.com/beijinghulei139">beijinghulei139</a></sub><br>面向 MiniMax Code 的轻量代码工作台：项目目录树、语法高亮查看、全局搜索、符号大纲与 import 跳转、图片…</td>
<td width="50%" valign="top"><a href="plugins/ssugarr/postman-lite/README.zh-CN.md"><img src="plugins/ssugarr/postman-lite/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/ssugarr/postman-lite/README.zh-CN.md"><strong>Postman Lite</strong></a> · <sub><a href="https://github.com/ssugarr">ssugarr</a></sub><br>轻量的本地 API 请求工具：构建请求、通过本地代理转发（绕过浏览器 CORS 限制）、查看响应，集合以纯 JSON 保存</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/weixingyu-wxy/rust-fit-judge/README.zh-CN.md"><img src="plugins/weixingyu-wxy/rust-fit-judge/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/weixingyu-wxy/rust-fit-judge/README.zh-CN.md"><strong>Rust 适用性判定器</strong></a> · <sub><a href="https://github.com/weixingyu-wxy">weixingyu-wxy</a></sub><br>判断一个项目该不该用 Rust 写，给出理由、风险、下一步与替代方案。</td>
<td width="50%" valign="top"><a href="plugins/lonelyguy-se1/site-qa/"><img src="plugins/lonelyguy-se1/site-qa/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/lonelyguy-se1/site-qa/"><strong>Site QA</strong></a> · <sub><a href="https://github.com/LonelyGuy-SE1">LonelyGuySE1</a></sub><br>检查本地 HTML/robots/sitemap 的 SEO / 无障碍问题…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/zrl4142142/mcode-plugin-vscode/README.zh-CN.md"><img src="plugins/zrl4142142/mcode-plugin-vscode/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/zrl4142142/mcode-plugin-vscode/README.zh-CN.md"><strong>VS Code Web 编辑器</strong></a> · <sub><a href="https://github.com/ZRL4142142">ZRL4142142</a></sub><br>在对话侧边栏打开完整的 VS Code 网页版编辑器：直接打开当前会话的项目目录，扩展、终端和 Git 都能用…</td>
<td width="50%" valign="top"><a href="plugins/yujiachen-y/repo-xray/README.zh-CN.md"><img src="plugins/yujiachen-y/repo-xray/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/yujiachen-y/repo-xray/README.zh-CN.md"><strong>仓库透视</strong></a> · <sub><a href="https://github.com/yujiachen-y">yujiachen-y</a></sub><br>从 Git 历史看懂一个代码仓库：可逐层下钻的代码地图、热点与 Bug 磁铁、高风险文件、负责人与知识流失…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/jzlikewei/kurumi-monitor/README.zh-CN.md"><img src="plugins/jzlikewei/kurumi-monitor/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/jzlikewei/kurumi-monitor/README.zh-CN.md"><strong>本机大盘</strong></a> · <sub><a href="https://github.com/jzlikewei">jzlikewei</a></sub><br>把本机当成行情终端来看：CPU、GPU、温度、内存、磁盘、网络与每个运行中的进程都是一只个股，实时 K 线、均线、自选行情…</td>
<td width="50%" valign="top"><a href="plugins/zch0227/disk-insight/README.zh-CN.md"><img src="plugins/zch0227/disk-insight/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/zch0227/disk-insight/README.zh-CN.md"><strong>磁盘透视</strong></a> · <sub><a href="https://github.com/zch0227">zch0227</a></sub><br>查看 macOS 和 Windows 的磁盘空间去向：旭日图空间地图，按三档风险分类的垃圾文件，大文件和重复文件…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/shiyaling666/miniapp-3b61ffe8-758a-4326-8e4b-aa65681a3753/README.zh-CN.md"><img src="plugins/shiyaling666/miniapp-3b61ffe8-758a-4326-8e4b-aa65681a3753/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/shiyaling666/miniapp-3b61ffe8-758a-4326-8e4b-aa65681a3753/README.zh-CN.md"><strong>脑图秒成</strong></a> · <sub><a href="https://github.com/shiyaling666">shiyaling666</a></sub><br>指向一个源码目录，生成职责思维脑图、跨文件调用链与新手阅读路线，并可写入老师视角的教学注释。</td>
<td width="50%" valign="top"></td>
</tr>
</table>

### 影像、3D 与创作工坊

<table width="100%">
<tr>
<td width="50%" valign="top"><a href="plugins/antianqi/ai-node-canvas/README.zh-CN.md"><img src="plugins/antianqi/ai-node-canvas/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/antianqi/ai-node-canvas/README.zh-CN.md"><strong>AI 节点画布</strong></a> · <sub><a href="https://github.com/antianqi">antianqi</a></sub><br>MiniMax Code 里的无限画布节点图：把文本、图片、视频、音频的生成接成一张图，结果顺着连线往下传…</td>
<td width="50%" valign="top"><a href="plugins/zch0227/anatomy-gallery/README.zh-CN.md"><img src="plugins/zch0227/anatomy-gallery/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/zch0227/anatomy-gallery/README.zh-CN.md"><strong>Anatomy 画廊</strong></a> · <sub><a href="https://github.com/zch0227">zch0227</a></sub><br>集中展示 anatomy 技能做出的交互式等距图解：按自建展区挂墙，全屏查看明暗两版，保留全部历史版本…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/sixtysevenlf/mcode-blender-miniapp/"><img src="plugins/sixtysevenlf/mcode-blender-miniapp/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/sixtysevenlf/mcode-blender-miniapp/"><strong>Blender 直连</strong></a> · <sub><a href="https://github.com/sixtysevenlf">sixtysevenlf</a></sub><br>通过 6 个 Agent 工具驱动真实 Blender 会话与后台无头作业，随包附带 R54 建模技能。</td>
<td width="50%" valign="top"><a href="plugins/mixasko/boldy-lighting-laboratory/"><img src="plugins/mixasko/boldy-lighting-laboratory/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/mixasko/boldy-lighting-laboratory/"><strong>Boldy 光照实验室</strong></a> · <sub><a href="https://github.com/Mixasko">Mixasko</a></sub><br>基于 3D 人台的 Three.js 物理光照参考：13 个示意性光照预设，可调主光、环境光/补光、曝光、相机…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/hanzijie/cq-viewer/README.zh-CN.md"><img src="plugins/hanzijie/cq-viewer/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/hanzijie/cq-viewer/README.zh-CN.md"><strong>CadQuery Viewer</strong></a> · <sub><a href="https://github.com/HanZijie">HanZijie</a> · <a href="https://github.com/flowful-ai">flowful-ai</a></sub><br>在对话里打开时列出对话所在文件夹里的 STL / STEP（保留装配零件名称、颜色和真实边线），按住哪里就绕哪里旋转…</td>
<td width="50%" valign="top"><a href="plugins/klarkxy/cutline/"><img src="plugins/klarkxy/cutline/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/klarkxy/cutline/"><strong>Cutline</strong></a> · <sub><a href="https://github.com/klarkxy">klarkxy</a></sub><br>浏览器里的视频剪辑台：时间线剪切、字幕、动效、调色与导出，聊天里一句话就能剪片</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/liddalidd/h3-image-executor/README.zh-CN.md"><img src="plugins/liddalidd/h3-image-executor/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/liddalidd/h3-image-executor/README.zh-CN.md"><strong>H3-Image-Executor</strong></a> · <sub><a href="https://github.com/liddalidd">liddalidd</a></sub><br>把一句话需求跑成经过校验的 4K 图片：规划分镜、检索参考图、生成、看图评审、色偏校正、有限次修正，最后交付图片和验收报告…</td>
<td width="50%" valign="top"><a href="plugins/webguhui/minimax-photo/"><img src="plugins/webguhui/minimax-photo/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/webguhui/minimax-photo/"><strong>MiniMax Photo</strong></a> · <sub><a href="https://github.com/WebGuHui">WebGuHui</a></sub><br>图层图片编辑、应用内 AI 助手、本地恢复与程序化编辑工具</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/webguhui/minimax-video/"><img src="plugins/webguhui/minimax-video/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/webguhui/minimax-video/"><strong>MiniMax Video</strong></a> · <sub><a href="https://github.com/WebGuHui">WebGuHui</a></sub><br>本地视频剪辑、字幕、宿主 Agent 助手、可预览的时间线修改与 MP4/MP3 导出</td>
<td width="50%" valign="top"><a href="plugins/chenbx-cn/mj-prompt-studio/README.zh-CN.md"><img src="plugins/chenbx-cn/mj-prompt-studio/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/chenbx-cn/mj-prompt-studio/README.zh-CN.md"><strong>MJ 宇宙校园 提示词工坊</strong></a> · <sub><a href="https://github.com/chenbx-cn">chenbx-cn</a></sub><br>为「MJ 宇宙校园」风格 AI 短剧拼装可直接复制的出图提示词，锁定风格尾缀、负向提示词、图生视频动作提示词与配音建议一并附上。</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/cristinamadureira353-svg/openfilm/"><img src="plugins/cristinamadureira353-svg/openfilm/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/cristinamadureira353-svg/openfilm/"><strong>OpenFilm</strong></a> · <sub><a href="https://github.com/cristinamadureira353-svg">最爱双皮奶</a></sub><br>把 OpenFilm 装进 MiniMax Code：桌面版界面（Studio 编辑器 + 聊天栏 + 本地 agent）…</td>
<td width="50%" valign="top"><a href="plugins/lyh2008726/ui-motion-library/README.zh-CN.md"><img src="plugins/lyh2008726/ui-motion-library/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/lyh2008726/ui-motion-library/README.zh-CN.md"><strong>UI 动效模式库</strong></a> · <sub><a href="https://github.com/lyh2008726">lyh2008726</a></sub><br>32 个可运行的 UI 交互与动效模式，带可复制代码与全局缓动曲线编辑器。</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/truckerjjjj-hash/xiaochai-studio/README.zh-CN.md"><img src="plugins/truckerjjjj-hash/xiaochai-studio/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/truckerjjjj-hash/xiaochai-studio/README.zh-CN.md"><strong>小柴生图</strong></a> · <sub><a href="https://github.com/truckerjjjj-hash">truckerjjjj-hash</a></sub><br>用小柴生图 API 生成图片和视频：实时模型与价格、参考图改图、异步视频任务、本地记录与下载。</td>
<td width="50%" valign="top"><a href="plugins/juzicj/gz-pazhou-city/README.zh-CN.md"><img src="plugins/juzicj/gz-pazhou-city/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/juzicj/gz-pazhou-city/README.zh-CN.md"><strong>广州琶洲—广州塔 3D 场景</strong></a> · <sub><a href="https://github.com/juzicj">juzicj</a></sub><br>按公开地图数据生成的广州琶洲—广州塔一带第三人称 3D 场景：沿着真实街道走动，从琶洲大桥过珠江，看着车流、路灯…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/andre-1998/express-media/README.zh-CN.md"><img src="plugins/andre-1998/express-media/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/andre-1998/express-media/README.zh-CN.md"><strong>急件 · 视频投递</strong></a> · <sub><a href="https://github.com/Andre-1998">Andre-1998</a></sub><br>把视频压到各平台能收的体积，并如实告诉你发不发得出去；内置上限表标明每个数字的来源</td>
<td width="50%" valign="top"><a href="plugins/eijdmslpk/douyin-extractor/README.zh-CN.md"><img src="plugins/eijdmslpk/douyin-extractor/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/eijdmslpk/douyin-extractor/README.zh-CN.md"><strong>抖音原视频提取</strong></a> · <sub><a href="https://github.com/eijdmslpk">eijdmslpk</a></sub><br>粘贴抖音作品链接或分享文案，自动识别作品类型：视频作品下载最高画质的无水印原视频，图文作品取回全部无水印原图与实况动态段…</td>
</tr>
</table>

### 写作、办公与业务运营

<table width="100%">
<tr>
<td width="50%" valign="top"><a href="plugins/scopweb/designcraft-books/"><img src="plugins/scopweb/designcraft-books/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/scopweb/designcraft-books/"><strong>DesignCraft 书籍</strong></a> · <sub><a href="https://github.com/scopweb">scopweb</a></sub><br>通过 DesignCraft CLI 管理书籍，并把整本书导出为一个 PDF。</td>
<td width="50%" valign="top"><a href="plugins/ryze-t/docx-studio/README.zh-CN.md"><img src="plugins/ryze-t/docx-studio/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/ryze-t/docx-studio/README.zh-CN.md"><strong>Docx Studio</strong></a> · <sub><a href="https://github.com/Ryze-T">Ryze-T</a></sub><br>本地 Word 编辑器：用类 Word 工具栏阅读和编辑 .docx，让 AI 助手通过对话或针对选中文字修改文档，并在版本时间线中回退。</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/klarkxy/editor/README.zh-CN.md"><img src="plugins/klarkxy/editor/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/klarkxy/editor/README.zh-CN.md"><strong>Editor 协同编辑器</strong></a> · <sub><a href="https://github.com/klarkxy">klarkxy</a></sub><br>停在对话侧边的 Notion 风格 Markdown 编辑器：每次发送前自动同步最新改稿增量与光标位置…</td>
<td width="50%" valign="top"><a href="plugins/unclemoc/factscribe/README.zh-CN.md"><img src="plugins/unclemoc/factscribe/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/unclemoc/factscribe/README.zh-CN.md"><strong>FactScribe 论文工作台</strong></a> · <sub><a href="https://github.com/UncleMoc">UncleMoc (BGISMALL)</a></sub><br>写论文的本地工作台：打开你的稿盘，看检查报告、事实账与知识库，助手给的改动先成提议单，你在页面上点采纳才落盘。</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/charlesnty612/live-stream-recorder/README.zh-CN.md"><img src="plugins/charlesnty612/live-stream-recorder/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/charlesnty612/live-stream-recorder/README.zh-CN.md"><strong>Live Stream Recorder</strong></a> · <sub><a href="https://github.com/charlesnty612">charlesnty612</a></sub><br>多平台直播录制、弹幕分析与高能切片原生工作台；录制引擎在你同意后按需下载</td>
<td width="50%" valign="top"><a href="plugins/snowsky-10/snowcat-qq-console-mcode/README.zh-CN.md"><img src="plugins/snowsky-10/snowcat-qq-console-mcode/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/snowsky-10/snowcat-qq-console-mcode/README.zh-CN.md"><strong>SnowCat QQ 控制台</strong></a> · <sub><a href="https://github.com/Snowsky-10">Snowsky</a></sub><br>管理 SnowCat 便携 QQ 服务及其 OneBot/MCP 端点：启停、扫码登录与账号、联系人与允许/禁止名单、AI 自动回复设置。</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/topmindspace/super-kanban/README.zh-CN.md"><img src="plugins/topmindspace/super-kanban/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/topmindspace/super-kanban/README.zh-CN.md"><strong>Super Kanban · 个人工作台</strong></a> · <sub><a href="https://github.com/topmindspace">topmindspace</a></sub><br>把对话里的待办变成任务卡，跟进进展，核对交付。可选 AI 提炼</td>
<td width="50%" valign="top"><a href="plugins/jared73/cangshu-zhitou/README.zh-CN.md"><img src="plugins/jared73/cangshu-zhitou/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/jared73/cangshu-zhitou/README.zh-CN.md"><strong>仓鼠智投</strong></a> · <sub><a href="https://github.com/jared73">jared73</a></sub><br>轻量行情看板：自选、A 股/美股指数与榜单、暗盘合约、美基、个股与 ETF 搜索、分时与 MA/MACD K 线、资讯…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/levavav/task-board/README.zh-CN.md"><img src="plugins/levavav/task-board/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/levavav/task-board/README.zh-CN.md"><strong>任务看板</strong></a> · <sub><a href="https://github.com/Levavav">Lev</a></sub><br>支持搜索、状态与优先级筛选、排序和完整增删改查的任务列表，数据保存在本地磁盘…</td>
<td width="50%" valign="top"><a href="plugins/fangbb-coder/miniapp-7ed729e1-1d05-4910-8b5e-7085dda1b556/README.zh-CN.md"><img src="plugins/fangbb-coder/miniapp-7ed729e1-1d05-4910-8b5e-7085dda1b556/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/fangbb-coder/miniapp-7ed729e1-1d05-4910-8b5e-7085dda1b556/README.zh-CN.md"><strong>供应商尽调评估</strong></a> · <sub><a href="https://github.com/fangbb-coder">fangbb-coder</a></sub><br>录入候选供应商与合作场景，汇总工商、经营、司法与舆情风险要点，按统一固定口径给出风险等级和结构化合作建议…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/xiaobinger/wechat-mp-article-studio/README.zh-CN.md"><img src="plugins/xiaobinger/wechat-mp-article-studio/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/xiaobinger/wechat-mp-article-studio/README.zh-CN.md"><strong>公众号图文工作台</strong></a> · <sub><a href="https://github.com/xiaobinger">xiaobinger</a></sub><br>输入主题、正文、封面与插图需求，选一个视觉风格，产出封面与插图方案、与上一篇的查重结论、带版本和发布状态的草稿箱…</td>
<td width="50%" valign="top"><a href="plugins/moonlightclarity/analysis-workbench/"><img src="plugins/moonlightclarity/analysis-workbench/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/moonlightclarity/analysis-workbench/"><strong>分析工作台</strong></a> · <sub><a href="https://github.com/MoonlightClarity">MoonlightClarity</a></sub><br>和 Agent 一起解决难题：用证据检验每种解释，按页引用资料，用 581 种方法检验结论，并找出遗漏</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/alanhean/weekly-planner/README.zh-CN.md"><img src="plugins/alanhean/weekly-planner/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/alanhean/weekly-planner/README.zh-CN.md"><strong>周计划</strong></a> · <sub><a href="https://github.com/Alanhean">Alanhean</a></sub><br>本地周计划：手动录入任务、日期与优先级，按天查看安排，勾选完成并跟踪本周完成率</td>
<td width="50%" valign="top"><a href="plugins/charlesnty612/kuaishou-live-tool/README.zh-CN.md"><img src="plugins/charlesnty612/kuaishou-live-tool/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/charlesnty612/kuaishou-live-tool/README.zh-CN.md"><strong>快手直播助手</strong></a> · <sub><a href="https://github.com/charlesnty612">charlesnty612</a></sub><br>快手直播卖家的桌面式中控面板：账号授权、选品、自动添加商品与自动更换商品、跟播助手与本地运行日志</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/apageoflove/cleanshare/README.zh-CN.md"><img src="plugins/apageoflove/cleanshare/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/apageoflove/cleanshare/README.zh-CN.md"><strong>截图与日志脱敏</strong></a> · <sub><a href="https://github.com/apageoflove">apageoflove</a></sub><br>发截图和日志前，先遮住邮箱、路径和疑似密钥。截图在本机自动识别中英文，也能按行打码或手动画马赛克。确认过的脱敏副本可以从本机历史找回。</td>
<td width="50%" valign="top"><a href="plugins/charlesnty612/douyin-live-tool/README.zh-CN.md"><img src="plugins/charlesnty612/douyin-live-tool/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/charlesnty612/douyin-live-tool/README.zh-CN.md"><strong>抖音直播控制台</strong></a> · <sub><a href="https://github.com/charlesnty612">charlesnty612</a></sub><br>抖音直播中控台助手：扫码授权后自动商品讲解弹窗、定时发言、评论监听与 AI 回复、商品批量上车、一键发红包，开播下播自动启停…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/9720cc/chendi/README.zh-CN.md"><img src="plugins/9720cc/chendi/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/9720cc/chendi/README.zh-CN.md"><strong>沉底</strong></a> · <sub><a href="https://github.com/9720cc">9720cc</a></sub><br>把一团浆糊的想法追问到只剩一句，再把棘手的对话先练一遍。语音进，文字出。</td>
<td width="50%" valign="top"><a href="plugins/sylvanxiao2/zugecang-find-warehouse/README.zh-CN.md"><img src="plugins/sylvanxiao2/zugecang-find-warehouse/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/sylvanxiao2/zugecang-find-warehouse/README.zh-CN.md"><strong>租个仓 · 找仓</strong></a> · <sub><a href="https://github.com/sylvanxiao2">sylvanxiao2</a></sub><br>按城市、用途、面积与租金查找可租仓库，并用工程图纸风格的仓图展示每一条命中房源。</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/huang-yi-dae/xhs-content-os/README.zh-CN.md"><img src="plugins/huang-yi-dae/xhs-content-os/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/huang-yi-dae/xhs-content-os/README.zh-CN.md"><strong>笔记内容创作台</strong></a> · <sub><a href="https://github.com/huang-yi-dae">huang-yi-dae</a></sub><br>本地优先的笔记创作工作台：灵感素材、文章与视频脚本、3:4 图文卡片、发布前质检、SOP 草稿与 MCode 副驾驶。</td>
<td width="50%" valign="top"><a href="plugins/mypc1995/resume-hr-review/README.zh-CN.md"><img src="plugins/mypc1995/resume-hr-review/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/mypc1995/resume-hr-review/README.zh-CN.md"><strong>简历 HR 评估工作台</strong></a> · <sub><a href="https://github.com/mypc1995">mypc1995</a></sub><br>以 HR 视角给简历打分，并逐项核对时间线、指标口径与前后表述。</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/zrl4142142/web-watch/README.zh-CN.md"><img src="plugins/zrl4142142/web-watch/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/zrl4142142/web-watch/README.zh-CN.md"><strong>网页变更监控台</strong></a> · <sub><a href="https://github.com/ZRL4142142">ZRL4142142</a></sub><br>常驻盯住价格页、库存页、公告页、竞品页和招聘页：页面一变就推送，并保留变更前后的完整快照，Agent 还能直接总结「今天哪些变了」。</td>
<td width="50%" valign="top"><a href="plugins/chang-yo/mail/README.zh-CN.md"><img src="plugins/chang-yo/mail/icon-f8af29e6e6dc.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/chang-yo/mail/README.zh-CN.md"><strong>邮箱</strong></a> · <sub><a href="https://github.com/Dela-Agent-Project">Dela Agent Project</a> · <a href="https://github.com/Chang-Yo">Chang-Yo</a></sub><br>自填 IMAP / SMTP 设置，收信、阅读和写信，让 Agent 查信并准备待审核的草稿。</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/brianchankobe/requirement-inbox/README.zh-CN.md"><img src="plugins/brianchankobe/requirement-inbox/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/brianchankobe/requirement-inbox/README.zh-CN.md"><strong>需求管理面板</strong></a> · <sub><a href="https://github.com/brianchankobe">brianchankobe</a></sub><br>个人使用的想法与需求停放池：30 秒记下一条并停放，让它别当场打断手头的事；定期回顾时挑一件真正要推进的，一次只推进一件事。</td>
<td width="50%" valign="top"></td>
</tr>
</table>

### 模型、Token 用量与配置

<table width="100%">
<tr>
<td width="50%" valign="top"><a href="plugins/hhw247485038/agent-quota-dashboard/README.zh-CN.md"><img src="plugins/hhw247485038/agent-quota-dashboard/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/hhw247485038/agent-quota-dashboard/README.zh-CN.md"><strong>Agent 额度看板</strong></a> · <sub><a href="https://github.com/hhw247485038">hhw247485038</a></sub><br>在可缩放的 Windows 桌面悬浮窗中查看 MiniMax M Plan、Codex…</td>
<td width="50%" valign="top"><a href="plugins/unclekfckfc/aihot-models/README.zh-CN.md"><img src="plugins/unclekfckfc/aihot-models/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/unclekfckfc/aihot-models/README.zh-CN.md"><strong>AIHOT 全球模型版</strong></a> · <sub><a href="https://github.com/unclekfckfc">unclekfckfc</a></sub><br>AIHOT「模型」分类看板：全球与国产大模型的发布、升级、能力变化，支持搜索、筛选和按需刷新。</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/orangenekoo/minimaxcode-config-manager/README.zh-CN.md"><img src="plugins/orangenekoo/minimaxcode-config-manager/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/orangenekoo/minimaxcode-config-manager/README.zh-CN.md"><strong>MiniMax Code 配置管理器</strong></a> · <sub><a href="https://github.com/OrangeNekoo">OrangeNekoo</a></sub><br>在本机选择、加密备份并预览恢复模型与供应商、默认模型偏好、用户 MCP 和个人规则…</td>
<td width="50%" valign="top"><a href="plugins/nahyuw/token-usage-widget/"><img src="plugins/nahyuw/token-usage-widget/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/nahyuw/token-usage-widget/"><strong>Token 用量悬浮窗</strong></a> · <sub><a href="https://github.com/nahyuw">nahyuw</a></sub><br>用悬浮窗实时查看 MiniMax 账号的 Token 额度、消耗速率与近期用量，支持独立置顶悬浮窗与中英双语设置页</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/amszuidas/mcode-token-usage-board/README.zh-CN.md"><img src="plugins/amszuidas/mcode-token-usage-board/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/amszuidas/mcode-token-usage-board/README.zh-CN.md"><strong>Token 用量看板</strong></a> · <sub><a href="https://github.com/amszuidas">amszuidas</a></sub><br>按时间、模型和会话查看本机 Token 用量，包含输入、输出和缓存用量</td>
<td width="50%" valign="top"><a href="plugins/yanhy2000/mcode-usage-monitor/README.zh-CN.md"><img src="plugins/yanhy2000/mcode-usage-monitor/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/yanhy2000/mcode-usage-monitor/README.zh-CN.md"><strong>Token 用量看板</strong></a> · <sub><a href="https://github.com/yanhy2000">yanhy2000</a></sub><br>近实时查看本机 Token 用量、输出速度与缓存命中率，可按时间范围、模型和会话筛选</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/psypan826-glitch/session-cost-panel/README.zh-CN.md"><img src="plugins/psypan826-glitch/session-cost-panel/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/psypan826-glitch/session-cost-panel/README.zh-CN.md"><strong>会话 Token 花费面板</strong></a> · <sub><a href="https://github.com/psypan826-glitch">seeu-panpan</a></sub><br>按会话、轮次和单次调用查看 Token 消耗，并按你填写的单价估算费用。</td>
<td width="50%" valign="top"><a href="plugins/unclemoc/credit-cycler/README.zh-CN.md"><img src="plugins/unclemoc/credit-cycler/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/unclemoc/credit-cycler/README.zh-CN.md"><strong>夜蹬之王</strong></a> · <sub><a href="https://github.com/UncleMoc">UncleMoc (BGISMALL)</a></sub><br>盯着 5 小时窗口与周额度：额度恢复就续跑挂起任务；水位跌破阈值时给出刷卡建议，自动核销只能由你在面板上授权开启…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/hjm886/miniapp-8f9e6317-7549-466c-886a-c9055decd318/README.zh-CN.md"><img src="plugins/hjm886/miniapp-8f9e6317-7549-466c-886a-c9055decd318/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/hjm886/miniapp-8f9e6317-7549-466c-886a-c9055decd318/README.zh-CN.md"><strong>执行模型比较台</strong></a> · <sub><a href="https://github.com/hjm886">hjm886</a></sub><br>在同一指导模型下比较候选执行模型，逐项加权打分并沉淀选择规则。</td>
<td width="50%" valign="top"><a href="plugins/lingluo720/miniapp-7c1bae52-5602-4765-b74e-bc914e56001d/README.zh-CN.md"><img src="plugins/lingluo720/miniapp-7c1bae52-5602-4765-b74e-bc914e56001d/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/lingluo720/miniapp-7c1bae52-5602-4765-b74e-bc914e56001d/README.zh-CN.md"><strong>模型 Token 用量看板</strong></a> · <sub><a href="https://github.com/lingluo720">lingluo720</a></sub><br>按模型与计费渠道统计 zcode 历史用量与 MiniMax Code 会话中的 token 用量…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/ocoomber/openrouter-model-manager/README.zh-CN.md"><img src="plugins/ocoomber/openrouter-model-manager/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/ocoomber/openrouter-model-manager/README.zh-CN.md"><strong>模型管理器</strong></a> · <sub><a href="https://github.com/ocoomber">ocoomber</a></sub><br>浏览、搜索并启用/停用 <code>~/.minimax/config.yaml</code> 中的模型，支持即时保存、批量操作、一键撤销和自动备份</td>
<td width="50%" valign="top"><a href="plugins/hylouis233/expiry-guardian/README.md"><img src="plugins/hylouis233/expiry-guardian/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/hylouis233/expiry-guardian/README.md"><strong>蹬王之王</strong></a> · <sub><a href="https://github.com/Hylouis233">Hylouis</a></sub><br>看你自己维护的本地账本，算出「该用卡还是该留积分」，并把理由说清楚</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/7723qqq/quota-bottle/README.zh-CN.md"><img src="plugins/7723qqq/quota-bottle/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/7723qqq/quota-bottle/README.zh-CN.md"><strong>额度瓶</strong></a> · <sub><a href="https://github.com/7723qqq">7723qqq</a></sub><br>一只悬浮在桌面上的章鱼形玻璃瓶，用你自己配置的登录读取 Token Plan 剩余额度；液面与透明度按剩余占比走…</td>
<td width="50%" valign="top"></td>
</tr>
</table>

### 桌面陪伴、学习与生活娱乐

<table width="100%">
<tr>
<td width="50%" valign="top"><a href="plugins/jeff1933/miniapp-def027df-a79f-4912-b6f1-7fa8fcf9b901/README.zh-CN.md"><img src="plugins/jeff1933/miniapp-def027df-a79f-4912-b6f1-7fa8fcf9b901/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/jeff1933/miniapp-def027df-a79f-4912-b6f1-7fa8fcf9b901/README.zh-CN.md"><strong>2FA 验证器</strong></a> · <sub><a href="https://github.com/Jeff1933">Jeff1933</a></sub><br>输入 Base32 密钥或 otpauth 链接，在本机生成 TOTP 验证码，带倒计时与已保存账户。</td>
<td width="50%" valign="top"><a href="plugins/liuchen19960902/timezone-guard/README.zh-CN.md"><img src="plugins/liuchen19960902/timezone-guard/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/liuchen19960902/timezone-guard/README.zh-CN.md"><strong>A/时差保安</strong></a> · <sub><a href="https://github.com/LiuChen19960902">FineCat</a></sub><br>发消息前先看对方那边几点：按对方城市当地时间给出「现在可以聊 / 短聊就好 / 先睡，别发」三档判定</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/yaolewu/miniapp-603b8457-05aa-47f7-8ffa-b4d5dd7c0f5b/README.zh-CN.md"><img src="plugins/yaolewu/miniapp-603b8457-05aa-47f7-8ffa-b4d5dd7c0f5b/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/yaolewu/miniapp-603b8457-05aa-47f7-8ffa-b4d5dd7c0f5b/README.zh-CN.md"><strong>AI Infra 系统架构导读</strong></a> · <sub><a href="https://github.com/YaoleWu">YaoleWu</a></sub><br>结合 Mooncake、NIXL、NCCL 官方文档的 AI Infra 系统架构互动导读：7 个章节、4 张架构图…</td>
<td width="50%" valign="top"><a href="plugins/cristinamadureira353-svg/ai-office/README.zh-CN.md"><img src="plugins/cristinamadureira353-svg/ai-office/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/cristinamadureira353-svg/ai-office/README.zh-CN.md"><strong>AI 事务所</strong></a> · <sub><a href="https://github.com/cristinamadureira353-svg">最爱双皮奶</a></sub><br>五位真实模型员工的像素事务所：接单、聊天、休息和开会，额度耗尽时角色暂停；使用玩家自己的 API Key</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/minimax-ai/minimax-pet/README.zh-CN.md"><img src="plugins/minimax-ai/minimax-pet/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/minimax-ai/minimax-pet/README.zh-CN.md"><strong>MiniMax Pet</strong></a> · <sub><a href="https://github.com/MiniMax-AI">MiniMax</a></sub><br>桌面会话、叠放任务提醒、MiniMax 订阅额度、Windows 交付物预览和新版潮音动画</td>
<td width="50%" valign="top"><a href="plugins/antianqi/mmx-octopus/"><img src="plugins/antianqi/mmx-octopus/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/antianqi/mmx-octopus/"><strong>MMX 章鱼娘</strong></a> · <sub><a href="https://github.com/antianqi">antianqi</a></sub><br>桌面上的小章鱼：跟着 Agent 的状态换表情、用自己的会话跟你聊天，也能被 Agent 用 4 个 MCP 工具指挥</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/chriswangc/vibe-learning/README.zh-CN.md"><img src="plugins/chriswangc/vibe-learning/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/chriswangc/vibe-learning/README.zh-CN.md"><strong>Vibe Learning</strong></a> · <sub><a href="https://github.com/Chriswangc">Chriswangc</a></sub><br>问一句，AI 边讲边画一张图讲给你听；也能按路线图系统学一门技能，或上一门带幻灯片、动手实验和小测的课；完全跑在你自己这台电脑上</td>
<td width="50%" valign="top"><a href="plugins/chimyves/miniapp-d868fead-7427-4a03-97ae-67fb68b0b4c6/README.zh-CN.md"><img src="plugins/chimyves/miniapp-d868fead-7427-4a03-97ae-67fb68b0b4c6/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/chimyves/miniapp-d868fead-7427-4a03-97ae-67fb68b0b4c6/README.zh-CN.md"><strong>世界时钟</strong></a> · <sub><a href="https://github.com/chimyves">chimyves</a></sub><br>多城市世界时钟：内置 151 个城市、覆盖 114 个 IANA 时区，可自定义增删城市与时区，实时对照当地时间、时差和日期…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/selyio666/model-maids/README.zh-CN.md"><img src="plugins/selyio666/model-maids/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/selyio666/model-maids/README.zh-CN.md"><strong>声波值班室</strong></a> · <sub>SelYio666</sub><br>三位桌宠跟着聊天模型换班，咨询顾问时以双人动画登场。</td>
<td width="50%" valign="top"><a href="plugins/lixiangroir-ideal/weather-news-board/"><img src="plugins/lixiangroir-ideal/weather-news-board/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/lixiangroir-ideal/weather-news-board/"><strong>天气 · 新闻看板</strong></a> · <sub><a href="https://github.com/lixiangroir-Ideal">lixiangroir-Ideal</a></sub><br>一个看板页同时看实时天气、A 股与黄金白银原油比特币行情、七个可切换的栏目（其中一个是能上下滑的抖音短视频流），贵金属统一按人民币每克显示</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/lixiangroir-ideal/weather-news-float/README.zh-CN.md"><img src="plugins/lixiangroir-ideal/weather-news-float/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/lixiangroir-ideal/weather-news-float/README.zh-CN.md"><strong>天气 · 行情挂件</strong></a> · <sub><a href="https://github.com/lixiangroir-Ideal">lixiangroir-Ideal</a></sub><br>一个常驻桌面的迷你挂件：当前天气、三天预报、一份短自选行情和几条要闻，从侧边栏弹成自己的置顶小窗</td>
<td width="50%" valign="top"><a href="plugins/meisijiya/learn-workbench/README.zh-CN.md"><img src="plugins/meisijiya/learn-workbench/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/meisijiya/learn-workbench/README.zh-CN.md"><strong>学习工作台</strong></a> · <sub><a href="https://github.com/meisijiya">meisijiya</a></sub><br>按 teach 方法管理学习目录：使命、课纲、每课独立分支会话、划词批注与笔记提炼；课程里的文件链接会在应用内打开对应行</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/yujiachen-y/xinyu-daily/README.zh-CN.md"><img src="plugins/yujiachen-y/xinyu-daily/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/yujiachen-y/xinyu-daily/README.zh-CN.md"><strong>心屿</strong></a> · <sub><a href="https://github.com/yujiachen-y">yujiachen-y</a></sub><br>像独立小游戏的每日心情小岛：由你的回答决定的今日灵感卡、心情贴纸、小确幸罐子、纠结老虎机、答案之书…</td>
<td width="50%" valign="top"><a href="plugins/renmiantaohua123/gesture-guitar/README.zh-CN.md"><img src="plugins/renmiantaohua123/gesture-guitar/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/renmiantaohua123/gesture-guitar/README.zh-CN.md"><strong>手势吉他</strong></a> · <sub><a href="https://github.com/renmiantaohua123">yuancoder</a></sub><br>用摄像头捕捉手势弹吉他，内置曲目跟弹与实时判定；手部追踪与音频合成全部在本机完成。</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/klarkxy/math-lens/"><img src="plugins/klarkxy/math-lens/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/klarkxy/math-lens/"><strong>数理透镜</strong></a> · <sub><a href="https://github.com/klarkxy">klarkxy</a></sub><br>从题干、扫描图或学科图例绘制数学、物理、化学、生物和地理配图，调整标注后导出 SVG 或 PNG。</td>
<td width="50%" valign="top"><a href="plugins/llsktsl-debug/miniapp-52d26296-e0f9-462a-ab2f-e917d2508233/README.zh-CN.md"><img src="plugins/llsktsl-debug/miniapp-52d26296-e0f9-462a-ab2f-e917d2508233/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/llsktsl-debug/miniapp-52d26296-e0f9-462a-ab2f-e917d2508233/README.zh-CN.md"><strong>每日新闻简报</strong></a> · <sub><a href="https://github.com/llsktsl-debug">llsktsl-debug</a></sub><br>每日简报页：汇总境外与独立媒体报道并排除中国大陆官方媒体，另附中文维基百科的历史上的今天、每日人物与每日一图；每小时自动刷新并标出新条目</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/weekbin/chinese-divination/README.zh-CN.md"><img src="plugins/weekbin/chinese-divination/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/weekbin/chinese-divination/README.zh-CN.md"><strong>灵签易占</strong></a> · <sub><a href="https://github.com/weekbin">weekbin</a></sub><br>梅花易数起卦与解卦：时间、数字、铜钱摇卦、每日一卦四法起卦，按体用生克断吉凶，另备六十四卦全文与干支历法</td>
<td width="50%" valign="top"><a href="plugins/1602winxp/pomodoro-sit-timer/README.zh-CN.md"><img src="plugins/1602winxp/pomodoro-sit-timer/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/1602winxp/pomodoro-sit-timer/README.zh-CN.md"><strong>番茄钟 · 久坐提醒</strong></a> · <sub><a href="https://github.com/1602WinXP">1602WinXP</a></sub><br>只计时的番茄钟：工作段结束在页面内弹出久坐提醒并响铃，不锁状态、不限制休息时长；提醒音支持单文件或文件夹、顺序/随机播放、单曲循环与响度匹配</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/roydevch/outfit-coach/README.zh-CN.md"><img src="plugins/roydevch/outfit-coach/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/roydevch/outfit-coach/README.zh-CN.md"><strong>穿搭教练</strong></a> · <sub><a href="https://github.com/RoyDevCh">RoyDevCh</a></sub><br>按身高体重给成套穿搭推荐，每件单品带搜索关键词和购买入口。</td>
<td width="50%" valign="top"><a href="plugins/hanzijie/self-drive-route-planner/README.zh-CN.md"><img src="plugins/hanzijie/self-drive-route-planner/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/hanzijie/self-drive-route-planner/README.zh-CN.md"><strong>自驾规划</strong></a> · <sub><a href="https://github.com/HanZijie">HanZijie</a></sub><br>【官方插件】规划自驾路线、地点搜索、候选算路与小红书 3:4 行程图；支持演示模式</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/charmmy2027/charmmy-word-quest-miniapp/README.zh-CN.md"><img src="plugins/charmmy2027/charmmy-word-quest-miniapp/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/charmmy2027/charmmy-word-quest-miniapp/README.zh-CN.md"><strong>茶米元旦英语闯关</strong></a> · <sub><a href="https://github.com/charmmy2027">charmmy2027</a></sub><br>手绘涂鸦风的元旦主题英语闯关游戏：看句子，砍倒举着正确单词的怪兽。</td>
<td width="50%" valign="top"></td>
</tr>
</table>
<!-- miniapps-showcase:end -->

## 开始使用

### 使用要求

需要支持 MiniApp 的 MiniMax Code 桌面端版本。各作品的 README 会说明已验证的客户端版本、操作系统、所需配置和已知限制，兼容性以具体作品为准。使用较新能力的作品需要较新的客户端，旧版本无法安装：运行 Agent 任务、在独立窗口中打开需要 MiniMax Code 3.1.2 或更高版本；读取你的会话、调用你已安装的工具或使用麦克风需要 3.1.6 或更高版本；使用摄像头或发送系统通知需要 3.1.9 或更高版本；读取你当前所在的 MiniMax Code 页面需要 3.1.11 或更高版本；声明 `surface.widget` 元数据需要 3.1.15 或更高版本；按文件扩展名打开文件需要 3.1.18 或更高版本；使用分组 `permissions` 清单或 `window.miniapp` 接口的作品需要 3.1.20 或更高版本。从 3.1.6 起，你可以在每个作品的插件详情里逐项关闭它声明的权限。

### 1. 下载

点击仓库页面的 **Code → Download ZIP** 并解压，或 clone 仓库：

```sh
git clone https://github.com/MiniMax-AI/MiniMax-Code-MiniApps.git
```

在 `plugins/<github-username>/` 下找到想用的作品，阅读其 README，了解它会访问哪些本地文件或网络服务。

### 2. 安装

将**完整插件目录**复制到 `<dataDir>/plugins/`，保留 `.minimax-plugin` 隐藏目录。

`<dataDir>` 默认为用户主目录下的 `.minimax`，即 `~/.minimax`，因此默认安装目录为 `~/.minimax/plugins/`。如果你配置了其他数据目录，请使用实际配置的路径。

以 Token 用量看板为例：

```text
仓库中：plugins/amszuidas/mcode-token-usage-board/
安装到：<dataDir>/plugins/mcode-token-usage-board/
```

安装后的插件清单应位于：

```text
<dataDir>/plugins/mcode-token-usage-board/.minimax-plugin/plugin.json
```

作者目录（`amszuidas/`）只用于仓库归类。复制到客户端时，将插件目录直接放入 `plugins/`，不要多套一层作者目录。

从 MiniMax Code 3.1.11 起，也可以不复制文件、直接导入：在插件页点击 **创建**，在 Mini App 下选择 **从 Git 仓库导入**，粘贴插件目录的链接，例如 `https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/tree/main/plugins/amszuidas/mcode-token-usage-board`。客户端会下载整个仓库（超过 200 MiB），5 分钟内没下完就会放弃，网络较慢时请改用手动安装。更早的版本无法从本仓库导入，因为仓库已超过它们 128 MiB 的上限。

### 3. 打开

重新启动 MiniMax Code，确认插件已被识别并启用，再按作品 README 打开 MiniApp。例如，你可以请 Agent 打开“Token 用量看板”。

更新时先关闭 MiniApp 并退出客户端，再替换完整插件目录。备份放在 `plugins/` 之外，数据保留方式按作品说明处理。卸载时同样先关闭应用并退出客户端，再移除对应插件目录；单独保存的应用数据可能仍会保留。

## 贡献作品

欢迎分享工具、游戏、可视化应用和小实验。提交作品只需：

1. Fork 仓库，把 `examples/hello-miniapp/` 复制到 `plugins/<你的-github-username>/<plugin-id>/`，在此基础上开发。插件包规则见 [`docs/`](docs/package-contract.md)（英文）；AI 编码助手会自动读取 [`AGENTS.md`](AGENTS.md)。
2. 附上 README、许可证和运行所需文件，说明配置方式、数据访问范围与验证情况。
3. 在插件目录内填写双语 [`catalog.json`](docs/catalog.md)，不改根目录 README 中的生成表格。运行 `npm run check` 后提交 Pull Request。

作者目录使用小写 GitHub username。插件目录名必须与 `.minimax-plugin/plugin.json` 中的 `name` 一致，且**插件 ID 在整个仓库中唯一**，因为安装路径不包含作者目录。

完整说明见[贡献指南](CONTRIBUTING.zh-CN.md)。

## 问题与建议

欢迎通过 [GitHub Issues](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/issues) 反馈问题、分享作品想法或提出改进建议。反馈插件问题时，请提供插件 ID 和版本、MiniMax Code 版本、操作系统、复现步骤，以及预期和实际结果。日志和截图请移除凭据及私人会话内容。

如果你希望 MiniApp 获得目前还不具备的运行时能力（例如新的 `context` API 或窗口行为），请直接在置顶的[能力愿望单](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/issues/9)下评论，不必另开 issue。

## 许可证

本仓库采用 [MIT License](LICENSE)。各 MiniApp 以其目录中附带的许可证为准。

<details>
<summary><sub>机器可读目录索引（供 MiniApp 市场客户端解析）</sub></summary>

<!-- miniapps-catalog:start -->
| MiniApp | 功能 | 作者 |
| --- | --- | --- |
| [MiniMax Bot](plugins/minimax-ai/minimax-bot/) | 【官方插件】把 MiniMax Code 变成常驻的 Bot 团队：总管 Bot 帮你组建团队，群聊里用 `@` 在成员之间交接工作，每个 Bot 有自己的记忆、定时任务和用量统计；需要 MiniMax Code 3.1.2 或更高版本（说明文档为英文） | [MiniMax-AI](https://github.com/MiniMax-AI) |
| [MiniMax Pet](plugins/minimax-ai/minimax-pet/README.zh-CN.md) | 桌面会话、叠放任务提醒、MiniMax 订阅额度、Windows 交付物预览和新版潮音动画。需要 MiniMax Code 3.1.6 或更高版本，打开会话需要 3.1.11 或更高版本。 | [MiniMax](https://github.com/MiniMax-AI) |
| [自驾规划](plugins/hanzijie/self-drive-route-planner/README.zh-CN.md) | 【官方插件】规划自驾路线、地点搜索、候选算路与小红书 3:4 行程图；支持演示模式 | [HanZijie](https://github.com/HanZijie) |
| [CadQuery Viewer](plugins/hanzijie/cq-viewer/README.zh-CN.md) | 在对话里打开时列出对话所在文件夹里的 STL / STEP（保留装配零件名称、颜色和真实边线），按住哪里就绕哪里旋转；显示 CadQuery 脚本推送的模型，在模型上标注位置后一键发给 AI；再点一下，后台 Agent 用 MiniMax 图像生成把当前视角的白模渲染成成品图，可补充自己的描述；AI 可通过 MCP 工具添加模型文件夹、打开模型，并内置 CadQuery 参数化建模 skill | [HanZijie](https://github.com/HanZijie) · [flowful-ai](https://github.com/flowful-ai) |
| [Cutline](plugins/klarkxy/cutline/) | 浏览器里的视频剪辑台：时间线剪切、字幕、动效、调色与导出，聊天里一句话就能剪片 | [klarkxy](https://github.com/klarkxy) |
| [AI 节点画布](plugins/antianqi/ai-node-canvas/README.zh-CN.md) | MiniMax Code 里的无限画布节点图：把文本、图片、视频、音频的生成接成一张图，结果顺着连线往下传；能在时间轴上剪片段、把视频里的声音分离出来，任何一张结果都能直接做二次处理 | [antianqi](https://github.com/antianqi) |
| [Editor 协同编辑器](plugins/klarkxy/editor/README.zh-CN.md) | 停在对话侧边的 Notion 风格 Markdown 编辑器：每次发送前自动同步最新改稿增量与光标位置，支持 Agent 并发续写、润色、校对与单补丁撤回，打字不撞车。 | [klarkxy](https://github.com/klarkxy) |
| [仓库透视](plugins/yujiachen-y/repo-xray/README.zh-CN.md) | 从 Git 历史看懂一个代码仓库：可逐层下钻的代码地图、热点与 Bug 磁铁、高风险文件、负责人与知识流失、提交节奏与救火记录、技术栈；支持 GitHub、GitLab 和本机仓库，全部在本机分析。界面提供中文和英文，可在侧边栏切换 | [yujiachen-y](https://github.com/yujiachen-y) |
| [2FA 验证器](plugins/jeff1933/miniapp-def027df-a79f-4912-b6f1-7fa8fcf9b901/README.zh-CN.md) | 输入 Base32 密钥或 otpauth 链接，在本机生成 TOTP 验证码，带倒计时与已保存账户。 | [Jeff1933](https://github.com/Jeff1933) |
| [A/时差保安](plugins/liuchen19960902/timezone-guard/README.zh-CN.md) | 发消息前先看对方那边几点：按对方城市当地时间给出「现在可以聊 / 短聊就好 / 先睡，别发」三档判定。需要 MiniMax Code 3.1.2 或更高版本 | [FineCat](https://github.com/LiuChen19960902) |
| [Agent 协作透视](plugins/huixin615/agent-flow/README.zh-CN.md) | 手动导入插件 Hook 记录，查看原生 task 调用与子 Agent 运行区间；有明确 ID 时关联父子任务。可选择记录会话或一键查看最近导入的记录，不读取宿主会话文件。需要 MiniMax Code 3.1.4 或更高版本 | [Huixin615](https://github.com/Huixin615) |
| [Agent 额度看板](plugins/hhw247485038/agent-quota-dashboard/README.zh-CN.md) | 在可缩放的 Windows 桌面悬浮窗中查看 MiniMax M Plan、Codex、OpenCode 和 OpenDesign 的订阅额度，可缩成一组额度圆环。 | [hhw247485038](https://github.com/hhw247485038) |
| [AI Infra 系统架构导读](plugins/yaolewu/miniapp-603b8457-05aa-47f7-8ffa-b4d5dd7c0f5b/README.zh-CN.md) | 结合 Mooncake、NIXL、NCCL 官方文档的 AI Infra 系统架构互动导读：7 个章节、4 张架构图、带笔记的 8 道闭卷自测，以及本地保存的学习进度。需要 MiniMax Code 3.1.20 或更高版本。 | [YaoleWu](https://github.com/YaoleWu) |
| [AI 事务所](plugins/cristinamadureira353-svg/ai-office/README.zh-CN.md) | 五位真实模型员工的像素事务所：接单、聊天、休息和开会，额度耗尽时角色暂停；使用玩家自己的 API Key | [最爱双皮奶](https://github.com/cristinamadureira353-svg) |
| [AIHOT 全球模型版](plugins/unclekfckfc/aihot-models/README.zh-CN.md) | AIHOT「模型」分类看板：全球与国产大模型的发布、升级、能力变化，支持搜索、筛选和按需刷新。 | [unclekfckfc](https://github.com/unclekfckfc) |
| [AirTerm](plugins/leorand-dev/airterm/README.zh-CN.md) | 在一个列表里管理 SSH、RDP 与 VNC 主机，直接在 MiniMax Code 内连接：完整终端、页面内 WASM 的 RDP 引擎（可回退 guacd）、VNC，以及一键把报错交给 Agent 解释 | [Leorand-dev](https://github.com/Leorand-dev) |
| [An-bot-team 团队](plugins/antianqi/an-bot-team/) | 现在的 bot 像一个人轮流带着几个面具跟你聊天；An-bot-team 给你一支真正各有能力、各有性格的团队，还能围坐一起从不同角度讨论同一个问题 | [antianqi](https://github.com/antianqi) |
| [Anatomy 画廊](plugins/zch0227/anatomy-gallery/README.zh-CN.md) | 集中展示 anatomy 技能做出的交互式等距图解：按自建展区挂墙，全屏查看明暗两版，保留全部历史版本；在画廊里让 Agent 新建或修改作品，每次运行都有过程记录。自带 anatomy 技能。需要 MiniMax Code 3.1.2 或更高版本 | [zch0227](https://github.com/zch0227) |
| [Blender 直连](plugins/sixtysevenlf/mcode-blender-miniapp/) | 通过 6 个 Agent 工具驱动真实 Blender 会话与后台无头作业，随包附带 R54 建模技能。 | [sixtysevenlf](https://github.com/sixtysevenlf) |
| [Boldy 光照实验室](plugins/mixasko/boldy-lighting-laboratory/) | 基于 3D 人台的 Three.js 物理光照参考：13 个示意性光照预设，可调主光、环境光/补光、曝光、相机、头部与面部表情变形，并保存光照配方。人台 GLB 需自行提供。 | [Mixasko](https://github.com/Mixasko) |
| [Bunny 悬浮球](plugins/antianqi/bunny-ball/README.zh-CN.md) | Bunny 的拓展形态，通往它的唯一入口，随时随地都能打开：桌面上常驻的兔子头像悬浮球，可拖拽吸边，点开是一扇与你当前那条 Bunny 会话双向同步的对话窗 | [antianqi](https://github.com/antianqi) |
| [Bunny 空间站](plugins/andre-1998/bunny-space-station/README.zh-CN.md) | 本地任务与会话记录的只读指挥台：四个状态口径、凭印象就能搜的检索、交付物就地预览与定位 | [Andre-1998](https://github.com/Andre-1998) |
| [Cursor 会话迁移](plugins/jude5201/cursor-session-migration/README.zh-CN.md) | 扫描本机 Cursor 的 Agent 会话，勾选并确认后迁入 MiniMax Code，迁完可在任务列表里打开并继续看原文 | [Jude5201](https://github.com/Jude5201) |
| [DeepSeek 会话迁移](plugins/danielwalnut/deepseek-chat-migration/README_ZH.md) | 在本机预览 DeepSeek 网页版官方导出包，恢复分支和附件，并用自带的导入脚本把选中对话导入成 MiniMax Code 原生会话 | [DanielWalnut](https://github.com/DanielWalnut) |
| [DesignCraft 书籍](plugins/scopweb/designcraft-books/) | 通过 DesignCraft CLI 管理书籍，并把整本书导出为一个 PDF。 | [scopweb](https://github.com/scopweb) |
| [Docx Studio](plugins/ryze-t/docx-studio/README.zh-CN.md) | 本地 Word 编辑器：用类 Word 工具栏阅读和编辑 .docx，让 AI 助手通过对话或针对选中文字修改文档，并在版本时间线中回退。 | [Ryze-T](https://github.com/Ryze-T) |
| [FactScribe 论文工作台](plugins/unclemoc/factscribe/README.zh-CN.md) | 写论文的本地工作台：打开你的稿盘，看检查报告、事实账与知识库，助手给的改动先成提议单，你在页面上点采纳才落盘。17 个 MCP 工具以只读为主，写盘一律由你确认。需要 MiniMax Code 3.1.2 或更高版本 | [UncleMoc (BGISMALL)](https://github.com/UncleMoc) |
| [Fiora 代码审计](plugins/ryze-t/fiora-audit/README.zh-CN.md) | 对本机代码仓库做证据优先的静态安全审计，支持可追溯的 AI 复核。 | [Ryze-T](https://github.com/Ryze-T) |
| [Git 提交树](plugins/microbiosis/git-tree/README.zh-CN.md) | 查看本机 Git 仓库的提交历史：泳道提交图、分支/标签、提交详情与文件改动统计，支持筛选偏好持久化与可选自动刷新 | [Microbiosis](https://github.com/Microbiosis) |
| [GitHub 收藏夹](plugins/start3208/github-star-shelf/README.zh-CN.md) | 把 GitHub Star 分进收藏夹，按名称、README 和备注搜索；让 AI 用大白话讲清每个项目：只看 README 讲，或读一遍浅克隆的代码再讲。一个项目一个会话，可以写备注，也能让 Agent 整理收藏夹 | [start3208](https://github.com/start3208) |
| [H3-Image-Executor](plugins/liddalidd/h3-image-executor/README.zh-CN.md) | 把一句话需求跑成经过校验的 4K 图片：规划分镜、检索参考图、生成、看图评审、色偏校正、有限次修正，最后交付图片和验收报告；多图任务会先生成角色设定图锁定主体外观。需要自备 H3-Image 接口地址和 Key。需要 MiniMax Code 3.1.6 或更高版本 | [liddalidd](https://github.com/liddalidd) |
| [iPhone 界面](plugins/zxcvbnm2002/miniapp-c7069059-7166-44a3-a655-6bc7619f133c/README.zh-CN.md) | 在 macOS 上查看已连接的 iPhone 或模拟器画面，USB 真机优先实时视频并自动回退截图；通过 iPhone Use 插件控制真机点击与滑动。需要 macOS（安装 Xcode 命令行工具）、MiniMax Code 3.1.20 或更高版本，触控控制需要 Phone Use | [zxcvbnm2002](https://github.com/zxcvbnm2002) |
| [Live Stream Recorder](plugins/charlesnty612/live-stream-recorder/README.zh-CN.md) | 多平台直播录制、弹幕分析与高能切片原生工作台；录制引擎在你同意后按需下载 | [charlesnty612](https://github.com/charlesnty612) |
| [Mailgun 数据面板](plugins/boldandigital/mailgun-dashboard/) | 查看 Mailgun 发信域名的投递统计、DNS 健康状态和近期事件。 | [boldandigital](https://github.com/boldandigital) |
| [MCP OAuth 令牌台](plugins/microbiosis/mcp-oauth-console/README.zh-CN.md) | 给需要 OAuth 的 MCP 服务器完成登录：设备码或授权码 + PKCE 流程，把 `Authorization` 头写入 MCP 配置，并可选择在到期前自动续期 | [Microbiosis](https://github.com/Microbiosis) |
| [MiniApp 市场](plugins/charlesnty612/miniapp-market/README.zh-CN.md) | 浏览社区轻应用，查看权限声明，支持在 macOS 和 Windows 上安装、更新、卸载和回滚轻应用。 | [charlesnty612](https://github.com/charlesnty612) · dazhi |
| [MiniMax Code 配置管理器](plugins/orangenekoo/minimaxcode-config-manager/README.zh-CN.md) | 在本机选择、加密备份并预览恢复模型与供应商、默认模型偏好、用户 MCP 和个人规则；敏感项强制使用 AES-256-GCM 加密，导入前逐项展示差异并确认。 | [OrangeNekoo](https://github.com/OrangeNekoo) |
| [MiniMax Photo](plugins/webguhui/minimax-photo/) | 图层图片编辑、应用内 AI 助手、本地恢复与程序化编辑工具 | [WebGuHui](https://github.com/WebGuHui) |
| [Minimax SSH](plugins/beijinghulei139/ssh-terminal/README.zh-CN.md) | 在 MiniMax Code 内管理 SSH 服务器并打开交互式终端：本地加密保存密码、地址默认掩码可点开、已连接服务器的 CPU 与内存占用、中文输入与 10 套护眼配色 | [beijinghulei139](https://github.com/beijinghulei139) |
| [MiniMax Video](plugins/webguhui/minimax-video/) | 本地视频剪辑、字幕、宿主 Agent 助手、可预览的时间线修改与 MP4/MP3 导出 | [WebGuHui](https://github.com/WebGuHui) |
| [MiniMax-ide-tree](plugins/beijinghulei139/minimax-ide-tree/README.zh-CN.md) | 面向 MiniMax Code 的轻量代码工作台：项目目录树、语法高亮查看、全局搜索、符号大纲与 import 跳转、图片、PDF/DOCX 只读预览与沙箱 HTML 预览、只读 Git diff、SQL ER 图与项目级代码调用层次图（文件级/方法级/聚焦三档，支持下钻与调用链高亮），并向宿主 Agent 暴露 8 个只读 MCP 工具；支持 AI 解释/审查与一键加中文注释、Markdown 导出 PDF/Word，以及项目名称右侧 ▶️ 一键运行项目；支持 ⌘+/⌘-（Windows/Linux 为 Ctrl+/Ctrl-）整体界面缩放、⌘0/Ctrl0 恢复 100%，比例范围 60%–200% 并持久化；文件写入、导出文档保存、本地脚本运行与打开任意目录默认关闭，可在权限设置中逐项开启。内置 ide-tree-guide Skill 提供 Agent 使用指导。 | [beijinghulei139](https://github.com/beijinghulei139) |
| [MJ 宇宙校园 提示词工坊](plugins/chenbx-cn/mj-prompt-studio/README.zh-CN.md) | 为「MJ 宇宙校园」风格 AI 短剧拼装可直接复制的出图提示词，锁定风格尾缀、负向提示词、图生视频动作提示词与配音建议一并附上。 | [chenbx-cn](https://github.com/chenbx-cn) |
| [MMX 章鱼娘](plugins/antianqi/mmx-octopus/) | 桌面上的小章鱼：跟着 Agent 的状态换表情、用自己的会话跟你聊天，也能被 Agent 用 4 个 MCP 工具指挥 | [antianqi](https://github.com/antianqi) |
| [OpenFilm](plugins/cristinamadureira353-svg/openfilm/) | 把 OpenFilm 装进 MiniMax Code：桌面版界面（Studio 编辑器 + 聊天栏 + 本地 agent），桌面模式不可用时回落网页版 | [最爱双皮奶](https://github.com/cristinamadureira353-svg) |
| [OpenViking Mini Studio](plugins/openviking/mini-studio/) | 只读浏览和搜索 OpenViking 上下文、预览内容，并把选中的 URI 或内容加入对话 | OpenViking |
| [Postman Lite](plugins/ssugarr/postman-lite/README.zh-CN.md) | 轻量的本地 API 请求工具：构建请求、通过本地代理转发（绕过浏览器 CORS 限制）、查看响应，集合以纯 JSON 保存 | [ssugarr](https://github.com/ssugarr) |
| [Rust 适用性判定器](plugins/weixingyu-wxy/rust-fit-judge/README.zh-CN.md) | 判断一个项目该不该用 Rust 写，给出理由、风险、下一步与替代方案。 | [weixingyu-wxy](https://github.com/weixingyu-wxy) |
| [Site QA](plugins/lonelyguy-se1/site-qa/) | 检查本地 HTML/robots/sitemap 的 SEO / 无障碍问题，再让 Agent 修复（Mini App + skill/CLI）。需要 MiniMax Code 3.1.6 或更高版本（说明文档为英文） | [LonelyGuySE1](https://github.com/LonelyGuy-SE1) |
| [SnowCat QQ 控制台](plugins/snowsky-10/snowcat-qq-console-mcode/README.zh-CN.md) | 管理 SnowCat 便携 QQ 服务及其 OneBot/MCP 端点：启停、扫码登录与账号、联系人与允许/禁止名单、AI 自动回复设置。 | [Snowsky](https://github.com/Snowsky-10) |
| [Super Kanban · 个人工作台](plugins/topmindspace/super-kanban/README.zh-CN.md) | 把对话里的待办变成任务卡，跟进进展，核对交付。可选 AI 提炼。需要 MiniMax Code 3.1.20 或更高版本。 | [topmindspace](https://github.com/topmindspace) |
| [Token 用量悬浮窗](plugins/nahyuw/token-usage-widget/) | 用悬浮窗实时查看 MiniMax 账号的 Token 额度、消耗速率与近期用量，支持独立置顶悬浮窗与中英双语设置页 | [nahyuw](https://github.com/nahyuw) |
| [Token 用量看板](plugins/amszuidas/mcode-token-usage-board/README.zh-CN.md) | 按时间、模型和会话查看本机 Token 用量，包含输入、输出和缓存用量 | [amszuidas](https://github.com/amszuidas) |
| [Token 用量看板](plugins/yanhy2000/mcode-usage-monitor/README.zh-CN.md) | 近实时查看本机 Token 用量、输出速度与缓存命中率，可按时间范围、模型和会话筛选 | [yanhy2000](https://github.com/yanhy2000) |
| [UI 动效模式库](plugins/lyh2008726/ui-motion-library/README.zh-CN.md) | 32 个可运行的 UI 交互与动效模式，带可复制代码与全局缓动曲线编辑器。 | [lyh2008726](https://github.com/lyh2008726) |
| [Vibe Learning](plugins/chriswangc/vibe-learning/README.zh-CN.md) | 问一句，AI 边讲边画一张图讲给你听；也能按路线图系统学一门技能，或上一门带幻灯片、动手实验和小测的课；完全跑在你自己这台电脑上 | [Chriswangc](https://github.com/Chriswangc) |
| [VS Code Web 编辑器](plugins/zrl4142142/mcode-plugin-vscode/README.zh-CN.md) | 在对话侧边栏打开完整的 VS Code 网页版编辑器：直接打开当前会话的项目目录，扩展、终端和 Git 都能用，VS Code Server 由插件在本机安装和运行。 | [ZRL4142142](https://github.com/ZRL4142142) |
| [世界时钟](plugins/chimyves/miniapp-d868fead-7427-4a03-97ae-67fb68b0b4c6/README.zh-CN.md) | 多城市世界时钟：内置 151 个城市、覆盖 114 个 IANA 时区，可自定义增删城市与时区，实时对照当地时间、时差和日期，自动适配夏令时；界面随 MiniMax Code 语言自动切换（默认英文，支持简体中文），并支持可拖动的无边框透明置顶悬浮小窗 | [chimyves](https://github.com/chimyves) |
| [仓鼠智投](plugins/jared73/cangshu-zhitou/README.zh-CN.md) | 轻量行情看板：自选、A 股/美股指数与榜单、暗盘合约、美基、个股与 ETF 搜索、分时与 MA/MACD K 线、资讯，并可用 MiniMax Code 内置模型做 AI 研判与今日简报。 | [jared73](https://github.com/jared73) |
| [任务看板](plugins/levavav/task-board/README.zh-CN.md) | 支持搜索、状态与优先级筛选、排序和完整增删改查的任务列表，数据保存在本地磁盘；Agent 通过 MCP 工具读取并管理同一份任务，可以执行任务并把过程写进卡片上的日志，还可以用文件夹把同一个项目的任务聚给一个 Agent。 | [Lev](https://github.com/Levavav) |
| [会话 Token 花费面板](plugins/psypan826-glitch/session-cost-panel/README.zh-CN.md) | 按会话、轮次和单次调用查看 Token 消耗，并按你填写的单价估算费用。 | [seeu-panpan](https://github.com/psypan826-glitch) |
| [会话轨迹](plugins/avatasia/mmc-trajectory/README.zh-CN.md) | 按轮次浏览一段会话的模型轨迹：消息流、思考过程、工具调用与结果、token 用量与每轮耗时 | [avatasia](https://github.com/avatasia) |
| [供应商尽调评估](plugins/fangbb-coder/miniapp-7ed729e1-1d05-4910-8b5e-7085dda1b556/README.zh-CN.md) | 录入候选供应商与合作场景，汇总工商、经营、司法与舆情风险要点，按统一固定口径给出风险等级和结构化合作建议，支持多家公司横向对比并按公司导出独立风险报告。已连接企查查时可通过企查查 Connector 拉取数据。需要 MiniMax Code 3.1.20 或更高版本 | [fangbb-coder](https://github.com/fangbb-coder) |
| [公众号图文工作台](plugins/xiaobinger/wechat-mp-article-studio/README.zh-CN.md) | 输入主题、正文、封面与插图需求，选一个视觉风格，产出封面与插图方案、与上一篇的查重结论、带版本和发布状态的草稿箱，以及可以直接粘贴进公众号的内联样式 HTML；发布前必须确认账号授权、素材范围与可用发布接口，没接接口时只存草稿。需要 MiniMax Code 3.1.6 或更高版本 | [xiaobinger](https://github.com/xiaobinger) |
| [分析工作台](plugins/moonlightclarity/analysis-workbench/) | 和 Agent 一起解决难题：用证据检验每种解释，按页引用资料，用 581 种方法检验结论，并找出遗漏 | [MoonlightClarity](https://github.com/MoonlightClarity) |
| [动态工作流控制台](plugins/stevenjj33/workflow-console/README.zh-CN.md) | 在一个页面里运行并盯住 MiniMax Code 动态工作流：实时状态、按阶段与依赖画出的流程图、节点输出、审核与控制、模板与报告导出 | [stevenjj33](https://github.com/stevenjj33) |
| [协作 · MoMo](plugins/amszuidas/momo-collab/README.zh-CN.md) | 项目管家 MoMo：把随手的想法、截图和链接攒成想法，写清后变成任务，派 Agent 会话带着完整背景去执行，按验收标准核对结果后交你审核，进展在看板上一眼可见。需要 MiniMax Code 3.1.2 或更高版本 | [amszuidas](https://github.com/amszuidas) |
| [周计划](plugins/alanhean/weekly-planner/README.zh-CN.md) | 本地周计划：手动录入任务、日期与优先级，按天查看安排，勾选完成并跟踪本周完成率 | [Alanhean](https://github.com/Alanhean) |
| [声波值班室](plugins/selyio666/model-maids/README.zh-CN.md) | 三位桌宠跟着聊天模型换班，咨询顾问时以双人动画登场。 | SelYio666 |
| [多 Agent 群聊室](plugins/lyh2008726/agent-roundtable/README.zh-CN.md) | 把多个 Agent 拉进同一个房间：轮流发言、在共享任务板上分工，主持人判定目标是否收敛。 | [lyh2008726](https://github.com/lyh2008726) |
| [夜蹬之王](plugins/unclemoc/credit-cycler/README.zh-CN.md) | 盯着 5 小时窗口与周额度：额度恢复就续跑挂起任务；水位跌破阈值时给出刷卡建议，自动核销只能由你在面板上授权开启，Agent 的工具开不了；授权默认 8 小时、最长 24 小时，到点自动失效。需要 MiniMax Code 3.1.20 或更高版本。 | [UncleMoc (BGISMALL)](https://github.com/UncleMoc) |
| [天气 · 新闻看板](plugins/lixiangroir-ideal/weather-news-board/) | 一个看板页同时看实时天气、A 股与黄金白银原油比特币行情、七个可切换的栏目（其中一个是能上下滑的抖音短视频流），贵金属统一按人民币每克显示 | [lixiangroir-Ideal](https://github.com/lixiangroir-Ideal) |
| [天气 · 行情挂件](plugins/lixiangroir-ideal/weather-news-float/README.zh-CN.md) | 一个常驻桌面的迷你挂件：当前天气、三天预报、一份短自选行情和几条要闻，从侧边栏弹成自己的置顶小窗 | [lixiangroir-Ideal](https://github.com/lixiangroir-Ideal) |
| [学习工作台](plugins/meisijiya/learn-workbench/README.zh-CN.md) | 按 teach 方法管理学习目录：使命、课纲、每课独立分支会话、划词批注与笔记提炼；课程里的文件链接会在应用内打开对应行 | [meisijiya](https://github.com/meisijiya) |
| [小柴生图](plugins/truckerjjjj-hash/xiaochai-studio/README.zh-CN.md) | 用小柴生图 API 生成图片和视频：实时模型与价格、参考图改图、异步视频任务、本地记录与下载。 | [truckerjjjj-hash](https://github.com/truckerjjjj-hash) |
| [工作群](plugins/liuhaolin07/miniapp-af37075b-6a0d-41c1-bc4e-8817be9656b8/README.zh-CN.md) | 聊天式工作群：多个 MiniMax Code Agent 在同一个群里回复、互相 @ 接力，工具审批和提问以卡片形式在页面里完成 | [liuhaolin07](https://github.com/liuhaolin07) |
| [广州琶洲—广州塔 3D 场景](plugins/juzicj/gz-pazhou-city/README.zh-CN.md) | 按公开地图数据生成的广州琶洲—广州塔一带第三人称 3D 场景：沿着真实街道走动，从琶洲大桥过珠江，看着车流、路灯、行道树与昼夜变化在身边发生。 | [juzicj](https://github.com/juzicj) |
| [心屿](plugins/yujiachen-y/xinyu-daily/README.zh-CN.md) | 像独立小游戏的每日心情小岛：由你的回答决定的今日灵感卡、心情贴纸、小确幸罐子、纠结老虎机、答案之书，还有坏脾气螃蟹藏起来的 20 个秘密；可选开启小屿陪伴，借用你的模型每天写信、陪你聊天。需要 MiniMax Code 3.1.2 或更高版本 | [yujiachen-y](https://github.com/yujiachen-y) |
| [快手直播助手](plugins/charlesnty612/kuaishou-live-tool/README.zh-CN.md) | 快手直播卖家的桌面式中控面板：账号授权、选品、自动添加商品与自动更换商品、跟播助手与本地运行日志 | [charlesnty612](https://github.com/charlesnty612) |
| [急件 · 视频投递](plugins/andre-1998/express-media/README.zh-CN.md) | 把视频压到各平台能收的体积，并如实告诉你发不发得出去；内置上限表标明每个数字的来源 | [Andre-1998](https://github.com/Andre-1998) |
| [截图与日志脱敏](plugins/apageoflove/cleanshare/README.zh-CN.md) | 发截图和日志前，先遮住邮箱、路径和疑似密钥。截图在本机自动识别中英文，也能按行打码或手动画马赛克。确认过的脱敏副本可以从本机历史找回。 | [apageoflove](https://github.com/apageoflove) |
| [手势吉他](plugins/renmiantaohua123/gesture-guitar/README.zh-CN.md) | 用摄像头捕捉手势弹吉他，内置曲目跟弹与实时判定；手部追踪与音频合成全部在本机完成。 | [yuancoder](https://github.com/renmiantaohua123) |
| [执行模型比较台](plugins/hjm886/miniapp-8f9e6317-7549-466c-886a-c9055decd318/README.zh-CN.md) | 在同一指导模型下比较候选执行模型，逐项加权打分并沉淀选择规则。 | [hjm886](https://github.com/hjm886) |
| [技能检查器](plugins/apageoflove/skill-inspector/README.zh-CN.md) | 装 Skill 或插件前，先看看里面写了哪些命令、域名和包外路径。可以扫本地目录、ZIP 或公开的 GitHub 仓库，更新后还能对比两次扫描的结果。 | [apageoflove](https://github.com/apageoflove) |
| [抖音原视频提取](plugins/eijdmslpk/douyin-extractor/README.zh-CN.md) | 粘贴抖音作品链接或分享文案，自动识别作品类型：视频作品下载最高画质的无水印原视频，图文作品取回全部无水印原图与实况动态段；无需账号、Cookie 或登录 | [eijdmslpk](https://github.com/eijdmslpk) |
| [抖音直播控制台](plugins/charlesnty612/douyin-live-tool/README.zh-CN.md) | 抖音直播中控台助手：扫码授权后自动商品讲解弹窗、定时发言、评论监听与 AI 回复、商品批量上车、一键发红包，开播下播自动启停；仅支持 Windows | [charlesnty612](https://github.com/charlesnty612) |
| [提示词增强器](plugins/skypata/prompt-enhancer/) | 把一句话改写成可以直接交给编码助手的完整提示词，模型清单与推理等级取自 MiniMax Code 自己的配置，改写走你已登录的账号 | [skypata](https://github.com/skypata) |
| [插件上架材料工作台](plugins/zhuyankarl/submission-workbench/README.zh-CN.md) | 填写插件清单与上架信息，逐项核对必填字段与内容一致性，生成可审核的上架材料包并标出缺失项；内置 Skill 让 Agent 拿到同一套检查清单 | [zhuyankarl](https://github.com/zhuyankarl) |
| [数理透镜](plugins/klarkxy/math-lens/) | 从题干、扫描图或学科图例绘制数学、物理、化学、生物和地理配图，调整标注后导出 SVG 或 PNG。 | [klarkxy](https://github.com/klarkxy) |
| [本机大盘](plugins/jzlikewei/kurumi-monitor/README.zh-CN.md) | 把本机当成行情终端来看：CPU、GPU、温度、内存、磁盘、网络与每个运行中的进程都是一只个股，实时 K 线、均线、自选行情、主力动向与逐笔成交，支持 macOS 与 Windows。需要 minimax Code 3.1.2 或更高版本 | [jzlikewei](https://github.com/jzlikewei) |
| [模型 Token 用量看板](plugins/lingluo720/miniapp-7c1bae52-5602-4765-b74e-bc914e56001d/README.zh-CN.md) | 按模型与计费渠道统计 zcode 历史用量与 MiniMax Code 会话中的 token 用量，含套餐与官方 API Key 构成、DeepSeek 用量拆分、用量趋势与明细，以及可选的 MiniMax 订阅套餐额度（默认关闭，含 5 小时窗口、周额度与重置时间） | [lingluo720](https://github.com/lingluo720) |
| [模型管理器](plugins/ocoomber/openrouter-model-manager/README.zh-CN.md) | 浏览、搜索并启用/停用 `~/.minimax/config.yaml` 中的模型，支持即时保存、批量操作、一键撤销和自动备份 | [ocoomber](https://github.com/ocoomber) |
| [每日新闻简报](plugins/llsktsl-debug/miniapp-52d26296-e0f9-462a-ab2f-e917d2508233/README.zh-CN.md) | 每日简报页：汇总境外与独立媒体报道并排除中国大陆官方媒体，另附中文维基百科的历史上的今天、每日人物与每日一图；每小时自动刷新并标出新条目。需要 MiniMax Code 3.1.20 或更高版本 | [llsktsl-debug](https://github.com/llsktsl-debug) |
| [沉底](plugins/9720cc/chendi/README.zh-CN.md) | 把一团浆糊的想法追问到只剩一句，再把棘手的对话先练一遍。语音进，文字出。 | [9720cc](https://github.com/9720cc) |
| [灵签易占](plugins/weekbin/chinese-divination/README.zh-CN.md) | 梅花易数起卦与解卦：时间、数字、铜钱摇卦、每日一卦四法起卦，按体用生克断吉凶，另备六十四卦全文与干支历法 | [weekbin](https://github.com/weekbin) |
| [番茄钟 · 久坐提醒](plugins/1602winxp/pomodoro-sit-timer/README.zh-CN.md) | 只计时的番茄钟：工作段结束在页面内弹出久坐提醒并响铃，不锁状态、不限制休息时长；提醒音支持单文件或文件夹、顺序/随机播放、单曲循环与响度匹配 | [1602WinXP](https://github.com/1602WinXP) |
| [磁盘透视](plugins/zch0227/disk-insight/README.zh-CN.md) | 查看 macOS 和 Windows 的磁盘空间去向：旭日图空间地图，按三档风险分类的垃圾文件，大文件和重复文件，代码仓库和 Git worktree 的占用；任何条目都可以问 Agent，选中的条目在确认框里逐一列出，确认后直接永久删除。需要 MiniMax Code 3.1.2 或更高版本 | [zch0227](https://github.com/zch0227) |
| [租个仓 · 找仓](plugins/sylvanxiao2/zugecang-find-warehouse/README.zh-CN.md) | 按城市、用途、面积与租金查找可租仓库，并用工程图纸风格的仓图展示每一条命中房源。 | [sylvanxiao2](https://github.com/sylvanxiao2) |
| [穿搭教练](plugins/roydevch/outfit-coach/README.zh-CN.md) | 按身高体重给成套穿搭推荐，每件单品带搜索关键词和购买入口。 | [RoyDevCh](https://github.com/RoyDevCh) |
| [笔记内容创作台](plugins/huang-yi-dae/xhs-content-os/README.zh-CN.md) | 本地优先的笔记创作工作台：灵感素材、文章与视频脚本、3:4 图文卡片、发布前质检、SOP 草稿与 MCode 副驾驶。 | [huang-yi-dae](https://github.com/huang-yi-dae) |
| [简历 HR 评估工作台](plugins/mypc1995/resume-hr-review/README.zh-CN.md) | 以 HR 视角给简历打分，并逐项核对时间线、指标口径与前后表述。 | [mypc1995](https://github.com/mypc1995) |
| [网页变更监控台](plugins/zrl4142142/web-watch/README.zh-CN.md) | 常驻盯住价格页、库存页、公告页、竞品页和招聘页：页面一变就推送，并保留变更前后的完整快照，Agent 还能直接总结「今天哪些变了」。 | [ZRL4142142](https://github.com/ZRL4142142) |
| [脑图秒成](plugins/shiyaling666/miniapp-3b61ffe8-758a-4326-8e4b-aa65681a3753/README.zh-CN.md) | 指向一个源码目录，生成职责思维脑图、跨文件调用链与新手阅读路线，并可写入老师视角的教学注释。 | [shiyaling666](https://github.com/shiyaling666) |
| [茶米元旦英语闯关](plugins/charmmy2027/charmmy-word-quest-miniapp/README.zh-CN.md) | 手绘涂鸦风的元旦主题英语闯关游戏：看句子，砍倒举着正确单词的怪兽。 | [charmmy2027](https://github.com/charmmy2027) |
| [蹬王之王](plugins/hylouis233/expiry-guardian/README.md) | 看你自己维护的本地账本，算出「该用卡还是该留积分」，并把理由说清楚 | [Hylouis](https://github.com/Hylouis233) |
| [邮箱](plugins/chang-yo/mail/README.zh-CN.md) | 自填 IMAP / SMTP 设置，收信、阅读和写信，让 Agent 查信并准备待审核的草稿。 | [Dela Agent Project](https://github.com/Dela-Agent-Project) · [Chang-Yo](https://github.com/Chang-Yo) |
| [需求管理面板](plugins/brianchankobe/requirement-inbox/README.zh-CN.md) | 个人使用的想法与需求停放池：30 秒记下一条并停放，让它别当场打断手头的事；定期回顾时挑一件真正要推进的，一次只推进一件事。支持按状态与类型筛选、按优先级或创建时间排序，把整块面板导出为 JSON 或 Markdown，以及导入 JSON 备份（按 id 合并）。 | [brianchankobe](https://github.com/brianchankobe) |
| [额度瓶](plugins/7723qqq/quota-bottle/README.zh-CN.md) | 一只悬浮在桌面上的章鱼形玻璃瓶，用你自己配置的登录读取 Token Plan 剩余额度；液面与透明度按剩余占比走，拿不到实时额度时回退到设备码登录或手填总额与可选的本机本月用量 | [7723qqq](https://github.com/7723qqq) |
<!-- miniapps-catalog:end -->

</details>
