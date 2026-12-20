# Bunny 空间站（`bunny-space-station`）

[English](README.md) | 简体中文

一个只读指挥台：它读的是已经在你机器上的本地记录——本地助手自己的任务库、会话库，以及它手头
事项的镜像。面板一打开就是四个宏观口径（待处理 / 进行中 / 已处理 / 卡住），搜索框就在概览里，
凭一句印象就能把那条任务翻出来。

**只读是结构性的**：两座 SQLite 都以 `readOnly` 打开并加了 `PRAGMA query_only`；自带测试会跑
完全部接口，然后断言两座库与镜像逐字节没变。

## 你会拿到什么

- **一个 Mini App**：概览口径、各口径的列表、任务详情（带它来自的那条回复）与交付物（面板内预览、
  右侧面板打开、在文件夹里定位、交给系统默认程序），以及可复制的任务链接。
- **一条 Skill**（`bunny-space-station`）：告诉 Agent 什么时候查账、按什么规矩记账。
- **一条 MCP 通道**（`bunny-station`）：把交办、事实、行动项、交付物登记追加到工作空间的记录区
  ——这是整个包唯一会写的地方，而且只往 `<工作空间>/.空间站/` 里追加。

## 安装

把本目录（含隐藏目录 `.minimax-plugin/`）整份复制进 MiniMax Code 的插件目录，目录名用
`bunny-space-station/`（默认 `~/.minimax/plugins/bunny-space-station/`）。重启 MiniMax Code，
在右侧面板的 Mini App 入口打开「Bunny 空间站」，或直接让 Agent 按名字打开。

要求 **MiniMax Code 3.1.20 或更高**（`engines.mcode: ">=3.1.20"`，因为清单用了 `permissions`）。
运行入口 Node.js 18 即可；自带测试用 `node --test` 跑。

## 数据从哪来

面板**先读宿主的公开会话 API**，公开 API 给不了的才回退到宿主内部结构。每条数据都带着「从哪来」，
设置页把同一张表摆在明面上。

**公开 API（`session.*`）—— 这是契约：**

| 内容 | 接口 | 实测说明（MiniMax Code 3.1.27） |
| --- | --- | --- |
| 对话名册：标题、状态、agent、工作目录、时间 | `session.list()` | 最多给最近更新的 50 条可见对话；隐藏会话与子 agent 会话不在其中 |
| 单个对话：模型 + **最新一条回复** | `session.get(id)` | 只有最新一条，没有历史 |
| 正在发生什么 | `session.observe()` | 实时事件流，没有历史 |

**公开 API 目前没有暴露、只能读宿主内部结构兜底的：**

| 内容 | 读哪 | 为什么还在读 |
| --- | --- | --- |
| 消息历史、逐轮拆分、工具调用 | `v2/sqlite/runtime-state.sqlite` | 公开 API 不给对话的消息 |
| 交付物清单 | `v2/sqlite/runtime-state.sqlite` | 公开 API 不列对话的资产 |
| 待答问卷（「需要你」） | `v2/sqlite/runtime-state.sqlite` | 只有面板自己开的会话才会收到 `question.requested` |
| 交办任务与任务事件 | `bunny/data/bunny.sqlite` | 公开 API 不暴露任务库 |
| 我的事项 | `bunny/data/bunny.sqlite` | 公开 API 不暴露事项 |

宿主内部结构随时可能随版本变，所以公开 API 能给的地方，面板一律不碰内部表：对话名册、每个对话的
元信息和最新回复都来自 `session.list()` / `session.get(id)`，**「对话」这一页一行内部数据都没读**。
公开 API 给不了时才回退，并且把这条数据标成 `internal` —— 绝不把内部数据冒充成公开数据，也绝不
把读不到的数据源假装成有。

两座 SQLite 以只读方式打开，另有一个目录只做列举：

| 数据源 | 默认路径 | 用途 |
| --- | --- | --- |
| 任务库 | `<home>/bunny/data/bunny.sqlite` | 任务、事件、分组 |
| 会话库 | `<home>/v2/sqlite/runtime-state.sqlite` | 消息历史、会话资产、待答问卷 |
| 事项镜像 | `<home>/bunny/spaces/` | 每项的 `meta.json`、`context.md`、交付物链接 |

`<home>` 默认是 `~/.minimax`，可用环境变量 `BUNNY_STATION_HOME` 指到别处。

任务库与镜像来自本面板配套的那个本地助手，不是 MiniMax Code 自己的结构；在没有它们的机器上，
面板不会假装有数据：所有数据接口返回 `503` + `SOURCE_UNAVAILABLE`，设置页照样能看清三个数据源
各自缺什么。会话库则是标准的那一座。

## 怎么用

- **概览**：四个口径的计数加搜索框。输入记得的半句话，会在任务标题、正文、交付物名与会话回复里
  一起找，结果开在二级页，概览不动。
- **对话**：宿主 `session.list()` 给的对话名册 —— 标题、agent、状态、工作目录、最后活动时间。
  这一页只走公开 API。
- **任务详情**：状态、所属口径、来源回复（跳回那条会话，或把原话带进输入框）、交付物、可复制链接。
- **交付物**：面板内预览 markdown / 图片 / PDF / HTML / 文本；在右侧面板打开；在文件夹里显示；
  用系统默认程序打开；复制完整路径。
- **设置**：主题、默认视图、工作空间目录，以及三个数据源各自的体检结果。
- **入驻引导**：第一次打开会让你选工作空间目录。面板只体检现状（空目录 / 有内容但乱 / 现成可用），
  建结构一律交给 Agent 在对话里做。

### 「交给 Bunny」怎么送出去

面板自己什么都不干，只负责把这句送到 Bunny 面前。宿主给不给通道，决定走哪条路：

**入驻不用绕模型。** 入驻那段代码本来就在这个包里——记账通道的 `station_setup`。面板的 Node 运行时
通过 `context.tool` 直接调它，不经过模型，所以不排队、不吃额度、不会被限流。宿主第一次会弹一次
自己的确认框（「Always allow」只发给本面板，不改你的全局规则）。走通就直接落绑定、建记录区，
面板自己复核一遍再报结果。

这条走不通时，才退回下面三条路：

1. **这个窗口绑着对话** → 把话放进对话输入框，你自己确认后发送（首选，人一直握着发送键）。
2. **这个窗口没绑对话**（例如面板开在独立窗口里，宿主回 `target_unavailable`）→ 退一步，
   面板自己在本地跑一轮 Agent；Bunny 要用工具时，面板上会弹一张卡片让你点头，**只放行这一次**，
   不改你的全局规则。这条路走不通（模型限流、轮次失败）会**自动再退一步**，不给你一张死胡同卡片。
3. **宿主连 Agent 都不给** → 把那句话原样摆出来，配一个复制按钮，你自己贴到任意对话里。

**这一轮用哪个模型，比走哪条路更要紧。** 同一个模型名可以挂在多条 provider 上：一条走套餐额度，
一条用你自己的 key。面板开在没绑对话的窗口里时，宿主只能给它运行时默认模型；那个默认落在套餐那条、
而套餐额度用满时，每一轮都会失败——宿主只回一句 `The Agent turn failed.`，看起来像面板坏了，
其实不是。所以面板先问 `agent.models()`，按「上次跑通的 → 这个对话正在用的 → 运行时默认 → 目录里其它的」
顺序试，最多四个；哪个跑通就记进面板偏好，下次直接从它开始。额度真的用完时，面板就照实说「额度用完了」，
并告诉你怎么办，而不是含糊过去。跑完之后 **在侧栏打开这次对话**，你可以接着跟它聊。

任何一条路失败，面板给的都是一句人话，不再把 `target_unavailable` 这种码甩给你。
把任务/事项「引用」到输入框也是同一套：没绑对话时改成复制，不假装放进去了。

进程由宿主按需启动；面板不可见时宿主可能停掉进程并重载页面，页面需要的状态都会在下次请求时重新读盘。

## 声明与实际的权限

| `miniapp.json` 授权 | 用途 |
| --- | --- |
| `permissions.agent: ["run"]` | 搜索里可以让本地助手解释一条命中（`context.agent.run`）；「交给 Bunny」在面板没绑对话时也跑一轮 Agent。宿主不提供或关掉时，搜索退回本机匹配，这一步退回复制。入驻不依赖它。 |
| `permissions.session: ["read"]` | 用 `context.session.observe` / `list` 填活动与会话面板，并让任务显示它来自哪条回复。 |
| `permissions.tool: ["call"]` | 设置页列出宿主暴露的工具清单（`context.tool.list`）；入驻时直接调本包记账通道的 `station_setup`（`context.tool.call`）。这是唯一会调用工具的地方，调的就是本插件自己的那一个。 |

其余一概不申请：没有麦克风、摄像头、通知、Connector 或导航读取授权。页面只在用户点击时调用
`host.navigation.open` 与 `host.composer.append`（这两项不需要授权），也从不订阅导航状态，
因此不知道你当前在 MiniMax Code 的哪一页。

**文件类型**：本包没有声明 `fileHandlers`，不按扩展名接管文件。预览在本页内渲染，只有你点
「用系统默认程序打开」时才会把文件交给系统。

**网络**：Node 入口只在回环地址（`127.0.0.1`）上提供页面；整个包不发任何外部请求、不加载远程资源、
不上报使用数据。

**写入**：MCP 通道只往 `<工作空间>/.空间站/` 追加（交办、事实、行动项、交付物登记与一条只追加的
审计链），外加插件自己数据目录里的偏好；绝不写那两座库与镜像。

## MCP 通道

`bunny-station.mcp.json` 声明一个 stdio 服务，工具按 Skill 里的使用顺序：

```text
station_whoami            通道绑没绑，镜像里有多少项
station_setup             一次性绑定工作空间：记录区骨架、旧记录搬家
station_overview          账本全局
station_space_detail      某个事项的目标与简报
station_ledger            账本口径
station_handoffs_list     人交办了什么事（可只看未办）
station_record_handoff    把人刚交代的记一条
station_handoff_ack       回执：收到 / 办完 / 办不了并写原因
station_revoke_handoff    撤销一条，保留原文
station_record_fact       做成了什么、怎么做
station_record_action     立一条带复查日的行动项
station_review_action     复查一条行动项
station_close_review      收一轮复盘
station_register_artifact 登记交付物路径
station_space_classify    给某个事项提一个口径
station_group_propose     提一次分组
station_snapshot_push     推最新的账本快照
```

## 测试环境

- Windows 11（build 26200），Node.js 24.19.0。
- **MiniMax Code 3.1.26（Electron，Windows 11）**：包被装进真实宿主跑过一次——运行时通过宿主就绪检查，
  入驻引导页正常渲染（工作空间绑定、三条数据源体检），概览页渲染出当天汇总、四个口径、「需要你」与
  带真实路径的交付物列表，页面控制台没有报错。
- `node --test` 跑自带用例：**140 个，全部通过**——覆盖只读边界（跑完全部接口后两座库与镜像逐字节未变）、
  审计哈希链、越界与符号链接逃逸、路由契约、工作空间体检、账本只追加规则，
  「交给 Bunny」的路由判断（没绑对话时退到本地 Agent，失败再退到复制），以及直接入驻那条路（调插件自带 MCP、复核绑定、各种失败如实报）。
- **本次未验证的部分**：弹出窗口、右侧面板里的文件预览、真实 `context.session` 流没有在那一轮里走到，
  属于「代码如此实现」，不是实测结果。

## 目录

```text
.minimax-plugin/plugin.json   身份、图标、分类、示例查询
bunny-station.mcp.json        记账通道 MCP
package.json                  mcode.schemaVersion 2 → miniapp/miniapp.json
icon.png                      插件图标
miniapp/
  miniapp.json                载荷根、进程运行时、/dashboard、权限
  client/                     index.html、app.js、ask.js、views.js、app.css、links.js、stack.js
  node/                       server.mjs 与 tasks、pods、facts、files、activity、station 等
skills/bunny-space-station/SKILL.md
test/                         140 个用例
```

## 许可

MIT
