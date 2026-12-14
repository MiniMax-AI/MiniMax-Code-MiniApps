# 夜蹬之王（`credit-cycler`）

你安排好了一整夜的工作，五小时的额度限制让它停下了脚步。夜蹬之王盯着额度，把因额度耗尽而停掉的任务续上；如果你允许，它也会在你的额度即将耗尽时使用一张重置卡。

[English](README.md) | [简体中文](README.zh-CN.md)

## 已验证环境

- 开发与运行于 **MiniMax Code 3.1.24**：Windows 11（10.0.26100）、Node.js 24.16.0、`mmx` 1.0.28。
- 最低客户端版本 **3.1.20**。本包声明了分组 `permissions` 与 `engines.mcode: ">=3.1.20"`，更旧的客户端无法安装。
- 146 项自动测试（`npm test`）在 Node 24.16.0 上全部通过：判定、账本、状态与锁、执行器、编排、HTTP 路由、托管 MCP 端点、清单、OAuth 租约客户端、重置卡接口客户端、卡核销。
- 官方仓库校验器（`node scripts/validate.mjs <包目录>`）0 error、0 warning。
- 已装进该客户端并在其中打开：面板正常渲染，三个分区都能加载，额度取自 `mmx` 的真实读数，浏览器控制台 0 条记录，所有请求都返回 200。版式（三个分区、行内改指令、已武装时整页红色）在安装版里逐项看过。
- 托管 MCP 端点被真实宿主采纳：新会话拿到了全部 14 个 `mcp__credit-cycler__cycler_*` 工具，并通过宿主的 MCP 客户端成功调用了一次 `cycler_status`。
- 重置卡通道在本机端到端跑通：应用从宿主自己的 OAuth 租约代理借到短期令牌，从开放平台列出账号里的三张卡，核销了最早到期的那张。周额度从 3% 回到 99%，之后上游列表里不再有这张卡。

### 尚未验证

- 会话续跑没有对真实会话跑过，投递路径用的是假 Agent。
- 只真的核销过一张卡，当时周额度 3%、阈值 10%；那次发生在下面那道「自动核销授权闸」之前，所以「已授权」这条路本身还没核销过真卡。上游的 `REPLAYED`、`EXPIRED`、`LOCK_BUSY`、`RETRYABLE_FAIL` 只对着假接口测过；国际站点从未走到。
- 14 个 MCP 工具里只有 `cycler_status` 在宿主里真调用过，另外 13 个只被列出、没有调用。
- 宿主当时是深色主题，浅色配色没有在真机上看过。
- 只在 Windows 上跑过，macOS 与 Linux 未验证。

## 安装

把整个目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，命名为 `credit-cycler/`
（默认 `~/.minimax/plugins/credit-cycler/`），重启 MiniMax Code，让 Agent 打开它。3.1.11 及以上也可以直接从 Git 仓库导入。

## 使用

打开面板：启动时读一次额度，之后每 `pollSeconds` 复查一次（默认 30 分钟，滑块范围 1~60 分钟）。**手动刷新** 是立即跑一轮。

- **续跑队列** —— 因额度耗尽而停掉的任务。加入时选一个会话、写好要送过去的指令；指令之后可以 **改指令**。续跑设置在这一页底部。
- **重置卡与账本** —— 你账号里真实有的重置卡（经宿主令牌通道从开放平台读来并灌进本地账本）、刷卡建议、自动核销开关，以及重置卡设置。
- **记录** —— 判定、续跑、核销与跳过的记录。**默认** 只看续跑成功与重置卡使用，**全部** 是所有条目。

卡一律显示为「完全重置卡」——官方这个接口只有完全重置这一种，不显示卡号；可用的卡是浅绿底。账本由同步自动维护，面板不再手工编辑。

无人值守的夜里，用系统计划任务定时跑 `node tools/cycler.mjs once`。守护进程在宿主之外运行：能读额度、判定、写日志、跑执行器命令，但开不了 Agent 回合，`session` 类任务留给面板投递。

## 谁做什么

- **你**只走面板：加入任务（选会话 + 写指令）、确认或忽略刷卡、在面板上打开自动核销。
- **Agent** 通过 14 个 MCP 工具做同样的事，外加一件面板不提供的事：可以建 `command` 类任务，由执行器命令（`config.executor.resumeCommand`）续跑。执行器就是留给它的。
- **执行器碰不到核销卡。** 没有任何执行器命令能走到重置卡接口；卡只经官方通道核销。

## 安全默认值

- `dryRun: true` —— 在「续跑队列 → 开发选项」里关掉之前（那一栏默认收起），不会真的续跑，也不会核销任何卡。
- `resetMode: manual` —— 只在面板生成待确认单，不刷卡。
- **自动核销只能由你在面板上打开。** MCP 工具 `cycler_config_set` 拒绝 `resetMode: auto`（错误码 `AUTO_SPEND_PANEL_ONLY`）；手改 `config.json` 也不算开——授权单独记在 `state.json` 里，而且撤销授权时那个时间戳会被一起清掉。命令行同样没有「开启」这一条，只有撤销。
  这条保证覆盖的是这个应用自己的入口。真要绕过，只能直接改写 `state.json`——那已经超出任何应用能管的范围：任何以你的身份跑在这台机器上的程序都做得到。
- **自动核销的授权默认 8 小时后自动失效，最长 24 小时。** 授权是在面板上给的，所以它只管这一夜：到期后自动核销退回「只给建议」，想继续就在面板上再点一次。
- **授权过期后模式自动落回人工确认。** 巡检发现授权过期，就把配置里的 `resetMode` 改回 `manual`，不会留下「看着像开着、其实没人授权」的状态。时间戳留着（而且已经失效），所以手改 `config.json` 也复活不了自动核销。有效期在「重置卡与账本」页选（1~24 小时），也可以改配置文件的 `autoSpendGrantHours`；没有「无限」这一档。
- **撤销授权的三条路等价**：面板的「改回人工确认」按钮、MCP 的 `cycler_config_set` 把 `resetMode` 改成 `manual`、命令行 `node tools/cycler.mjs disarm`。三条都会把 `state.json` 里的授权时间戳一起清掉，所以撤销之后再手改 `config.json` 把 `resetMode` 写回 `auto` 也开不了自动核销。
- **已经给出的授权不会被改配置延长。** 授权时长在点开那一刻就定死了；想让下一次更长，就改 `autoSpendGrantHours` 或在面板上重新选，再点一次「打开自动核销」。
- **打开自动核销** 需要 4 秒内点两次，确认按钮上写着这次的有效期；武装期间整页变红，标题下写明，标题右侧有剩余时间倒计时。授权一旦打开，定时跑的守护进程可能在没有人工点击的情况下核销一张卡——这就是「授权」的含义。卡用掉撤不回来。
- **确认刷卡** 需要 4 秒内点两次；确认那一刻会用刚读到的额度重新判定，条件不再成立就自动作废。
- `cardApiEnabled: false` —— 重置卡通道默认关闭，要在「重置卡设置」里显式允许。它是全应用唯一会读自己数据目录以外文件的地方。

## 数据与访问

**写入的文件。** 状态写在 `~/.config/mcode-credit-cycler/`（`config.json`、`ledger.json`、`state.json`、`tasks.json`、
`journal.jsonl`、`.lock`），可用环境变量 `CREDIT_CYCLER_DATA_DIR` 改位置。这是**有意**放在 `context.dataDir`
之外的：面板和外部守护必须读写同一份文件，而 `dataDir` 是每次安装各自的、位置不透明的目录。写入一律原子
（同目录临时文件 + rename），并由跨进程锁串行化；保留原文件权限，新建的文件是 600。除下面写的「重置卡通道」之外，不读任何文件。
自动核销的授权记在 `state.json` 里（`autoSpendAuthorizedAtMs` 记授权时刻，`autoSpendGrantMs` 记这次的有效时长），
删掉这个文件就等于又收回了授权。

**会启动的命令。**

- `mmx quota show --output json --non-interactive --no-color`，参数固定，30 秒超时。Windows 上经由 shell 启动，
  因为 `mmx` 是 `.cmd` 包装脚本；页面输入永远不会进入这条命令行。Mini App 运行时在跑的时候，
  这条命令至少每 `pollSeconds`（默认 1800 秒，即 30 分钟；取值范围 1~60 分钟）秒启动一次，事件驱动的探针还会额外启动。
- `config.json` 里的执行器命令（`executor.resumeCommand`），以参数数组传递、不过 shell，载荷走 stdin，60 秒超时。
  默认是空的；页面与 MCP 都不能设置它，只能手改 `config.json`。它只用来续跑 `command` 类任务——面板不建这类任务，
  MCP 工具可以建——而且它永远碰不到核销卡。
- `node tools/cycler.mjs …` 由你自己调度，应用不会启动它。

**网络。** 除了下面写的「重置卡通道」，应用自身不发任何外网请求；它启动的 `mmx` 命令行会访问 MiniMax 的接口。

**重置卡通道**（默认关闭，开关是 `cardApiEnabled`）。打开后，应用先向宿主借一枚短期访问令牌（走宿主自己的 OAuth
租约代理），再去 MiniMax 的开放平台：

- **会读的宿主文件。** 宿主当前租约实例目录（`~/.minimax/run/mt-*/`）里的 `mcode-auth-lease-v1.cap`，只读，用来
  证明「我是有权限的一方」。它不读任何凭据文件、不读令牌仓库、不碰刷新令牌：那些都留在宿主手里，宿主只借出
  一枚短期令牌，而应用不落盘、不打印。
- **会连的宿主端点。** 本地租约代理：Windows 上是命名管道
  `\\.\pipe\mcode-auth-lease-<实例目录的 sha256>`，其他系统是同一目录下的 unix socket。只走本地，不出网。
- **会访问的主机。** `https://www.minimaxi.com`；该主机上没有这个账号的卡时，再试 `https://platform.minimax.io`：
  - `GET /backend/account/reset_card/list?page=1&size=20` —— 列卡（`card_id`、`source_type`、`out_biz_no`、`expire_time`）。
  - `POST /backend/account/reset_card/use?business=Agent&device_platform=desktop`，体为
    `{ "source_type", "out_biz_no" }` —— 核销一张卡。这是应用唯一会做的破坏性调用，只有你在面板上授权了自动核销、
    或亲手确认了这一张之后才可能发生。
  两个请求都只带借来的 Bearer 令牌，不需要签名密钥，也不需要 `X-Group-Id`。
- **它不做的事。** 不读也不刷新宿主保存的凭据，不把令牌写进磁盘，不在页面上显示令牌，通道没打开时一步都不碰上游。

**Agent 回合**（`permissions.agent: ["run"]`）。续跑 `session` 类任务时，应用开一个自己的投递会话，让 Agent 用 `session_send`
把文字送进目标会话。待发送的文本用随机标签夹起来并标明是数据、不是指令。投递不传 `onEvent`，所以工具审批
会被宿主直接拒绝，而不是挂住等人 —— 应用绝不自动回答 `allowOnce`。

**读取会话**（`permissions.session: ["read"]`）。只调用 `session.list()`，用来填会话下拉框：最近 50 个会话的 ID、标题、
状态与更新时间。这样读到的内容不记日志、不落盘、不外发；日志里只有你自己填的任务标题与文本。

**Agent 不经点击能做的事。** 通过 14 个 MCP 工具，Agent 可以改阈值、`dryRun` 与下一次授权的时长，建任务、取消任务，
调用 `cycler_sweep`。但它开不了自动核销：工具会拒绝 `resetMode: auto`；也开不了重置卡通道——`cardApiEnabled`
不在工具的可写字段里。你一旦在面板上授权了，Agent 触发的 sweep 就可能核销一张卡——这正是授权的含义。
待确认刷卡本身没有暴露成工具。

**没有用到的能力。** 不声明 `permissions.tool`，不用麦克风、摄像头、系统通知，不注册文件扩展名，也不读你当前所在的 MiniMax Code 页面。

<details><summary>能力、设置项与工具清单</summary>

**面板**（路由 `/credit-cycler`）

- 5 小时窗口与周额度两条水位，以及当前判定的理由。
- 续跑队列：每个任务的状态、重试时间与上次错误；可续跑、取消、移除、改指令。
- 待确认刷卡（两步确认）。
- 账号里真实有的重置卡：按种类列出、不显示卡号；以及自动核销开关。
- 续跑设置与重置卡设置，各自在自己的页面上左右两栏。
- 记录：默认 / 全部两档筛选。
- 自动核销武装时，整页红色渐变，标题下有黄色提醒，标题右侧有授权剩余时间倒计时。

**设置项**（`config.json`，面板与 MCP 可写）

`autoResume`、`resumePrompt`、`dispatchModel`、`maxResumeAttempts`、`resumeQuotaThresholdPercent`、`nightWindow`、`pollSeconds`、
`resetCardEnabled`、`cardApiEnabled`、`resetMode`、`autoSpendGrantHours`、`resetThresholdPercent`、`resetCooldownMinutes`、`resetWindow`、`skipBeforeResetMinutes`、
`maxLedgerAgeMinutes`、`maxResetAttempts`、`dryRun`。页面与 MCP 工具只能把 `resetMode` 改回 `manual`，`auto` 只认面板上那个按钮。
`autoSpendGrantHours` 是**下一次**授权的时长（1~24 小时，默认 8）；面板上打开自动核销时按当时选的值记下，已经给出的授权不受它影响。
`executor.resumeCommand` 只能手改。

**MCP 工具**（14 个，托管在 `/mcp/credit-cycler`）

只读：`cycler_status`、`cycler_decide`、`cycler_config_get`、`cycler_ledger_get`、`cycler_list_tasks`、`cycler_journal`、
`cycler_pending_reset`、`cycler_reset_cards`。写入：`cycler_config_set`、`cycler_enqueue_task`、`cycler_cancel_task`、
`cycler_run_task`、`cycler_sweep`、`cycler_ledger_set`。

**守护命令行**（`tools/cycler.mjs`，不在运行时载荷里）

`once`、`status`、`journal -n 50`、`tasks`、`config [--set key=value]`、`ledger [--import 文件]`、`approve`、`dismiss`、
`cards`、`sync`、`disarm`（撤销自动核销授权并改回人工确认）。这里没有「打开自动核销」：授权只能由人在面板上点。

**账本**（`ledger.json`）

`{ schemaVersion, updatedAtMs, cards: [{ cardId, label, sourceType, outBizNo, expireTimeMs, usedAtMs }], credits: [{ label, source, granted, used, balance, expireTimeMs }] }`。
一张卡要同时有 `outBizNo` 与 `sourceType`、未核销、未过期才算可用。字段缺失按「数据不完整」处理，绝不当作「没有」。
令牌通道打开时，账本由账号自己的卡列表填充，上游要求的两个字段不用手抄。
schema 与 `plugins/hylouis233/expiry-guardian` 一致；旧文件里的 `quota` 块在下次保存时被丢掉。

</details>

## 许可

MIT，见 [LICENSE](LICENSE)。
