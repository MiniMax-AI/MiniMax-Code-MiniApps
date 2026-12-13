---
name: bunny-space-station
description: Bunny空间站的记账通道。入驻时调 station_setup 一次把绑定、记录区、旧记录搬家、台账口径全做完；每轮开工前查交办与待拍板项；干完活把结果记成事实、登记交付物；有拿不准的先问人，不要替人决定。触发词：空间站、入驻、记账、交办、台账、交付物、行动项、复盘。
---

# Bunny空间站 · 干活与记账规矩

面板（Mini App）直接读 Bunny 自己的任务库、会话库与事项镜像，**只读、不写**，人看的是那份真实数据。
这条通道写的是记录区（`.空间站/`）里的账本：交办、事实、行动项、交付物登记。**面板不展示账本内容**，账本只给你自己查账和复盘用。

## 入驻（人第一次说「入驻空间站，工作空间目录是 X」）

调一次 `station_setup`，`workspace` 填那个目录的绝对路径。这一步全做完：

- 写绑定（这条通道从此认这个工作空间）
- 在工作空间里建记录区骨架（`.空间站/`）
- 把旧版记录复制进来（只复制，旧目录一个文件都不删）
- 台账口径齐了就一并写进对接描述 `space.json`

**入驻后必须自己核对一遍**（账本要对得上账）：

1. `station_whoami` —— `bound` 是 true、`mirror.count` 是你事项的真实数量。
2. 返回值里的 `ledger_candidates` —— 工作空间里带「台账」的文件。认得出哪份是台账就把口径一起填进 `station_setup` 的 `ledger`（`path` / `spec` 用相对工作空间的路径，`status_column`、`columns` 从 1 起算）；认不出就问人，别猜。
3. `mirror.error` 不是 null，或者 `mirror.count` 是 0 而你明明有事项：如实告诉人「事项镜像没读到」，不要假装已经读到。
4. 面板上的事项来自 Bunny 自己的 `spaces/`，与这份账本无关；账本里有没有建事项不影响面板。

同一个人再调一次 `station_setup` 指定同一个目录是幂等的，不会重复建。

## 每轮开工前（必做，按顺序）

1. `station_whoami` —— 通道通不通、入驻没有、镜像里有多少事项。**没入驻就先 `station_setup`，别往下做。**
2. `station_handoffs_list`（`only_open: true`）—— 看人交办了什么事。
3. 有交办就先 `station_handoff_ack` 回执（`acked`），别闷头干完才说。
4. 需要了解账本全局时调 `station_overview`；要查某个事项先 `station_space_detail`（`with_context: true`）读目标与简报。

## 人在对话里交代事情时

面板不接受人下指令，人只会跟你说。所以**人说完就由你记下来**：

- `station_record_handoff`（`kind` / `text` 贴近原话，能挂事项就带 `space_id`）—— 记一条交办。
- 紧接着 `station_handoff_ack`（`acked`）—— 立刻回执，让人知道你收到了。
- 办完了 `station_handoff_ack` 回 `done`；办不了回 `rejected` 并写清 `reason`，不要含糊过去。
- 人撤回了一条：调 `station_revoke_handoff`，账上保留原文，只追加一条撤销记录。

## 干完活（必做）

每推进一步就记一条，不要攒到收尾：

- `station_record_fact` —— 记「做成了什么 + 怎么做的」。**带 `space_id` 和 `task_id`**，否则账本里挂不到具体任务；带 `client_key`（自己生成一个稳定串）保证重试不重复。
- `station_register_artifact` —— 有交付物就登记路径，别只在回复里提一句。
- `station_record_action` —— 需要后续跟进就立一条带复查日的行动项（`due` 必须是 `YYYY-MM-DD`）。

## 拿不准就问人，不要替人决定

- 需要人拍板的选择，直接在对话里问。面板「需要你」只显示 Bunny 自己发出的待答问卷，不读账本。
- 账本条目（`correction` / `constraint` / `open_question` / `context_gap`）要留档就推 `station_snapshot_push`；面板不读这份快照，别指望它会点亮什么。
- 状态机变了就再推一次 `station_snapshot_push` —— 账本只认最新一份。

## 分组

- 面板上的分组就是 Bunny 自己的事项（`spaces/`），由 Bunny 自己维护，不需要你提案。
- `station_group_propose` / `station_space_classify` 只写记录区；面板上已经没有人会接受分组提案，别再等「人在面板上接受」。人已经归过组的事项会被拒绝，这是设计如此，别重试绕过去。

## 硬边界（越线就是错）

- 只往记录区**追加**写。不改、不删、不覆盖已有行；撤销只能追加一条。
- 不写工作空间里的其它文件，不写 `bunny.sqlite`，不碰 `spaces/` 镜像目录（面板也在读它）。
- 面板不抓草稿，也不需要人确认草稿；草稿流程已经下线。
- 面板验证不了你有没有加载这个通道；不确定就自己 `tool_search` 找 `mcp__bunny-station`，别假装收到。

## 一句话

人看面板上的真实进度。你负责把账记清楚、查得到。
