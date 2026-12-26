---
name: editor
description: 在侧边栏 Editor 协同编辑器中起草、续写、润色、校对 Markdown 文稿，或撤回 AI 修改时使用。
---

# Editor 协同写作规约

## 1. 先看上下文，不盲目重读全文
1. 若本轮消息中已注入 `<editor-live-context>`：直接使用其中的 `doc_id`、`rev`（传给写工具的 `baseRev`）、`cursor_block` 与增量块内容，**不要重复调用 `doc_status` 读取已知块**。
2. 若未见 `<editor-live-context>`：先调用一次 `doc_status`（把当前工作目录作为 `workspaceDir` 传入）获取当前打开文档、`rev` 和大纲。
3. 需要查看未展开的段落时，调用 `doc_read` 按短 ID（如 `["b4", "b5"]`）精确读取。
4. 同时打开多个工作区时，在调用 `doc_read`、`doc_insert`、`doc_replace`、`doc_edit_text`、`doc_undo` 或 `doc_open` 时一并传入 `docId`（来自 `<editor-live-context>` 的 `doc_id` 或 `doc_status`）或 `workspaceDir`，确保精确路由到当前工作区的文稿。

## 2. 按任务选对唯一写工具
严禁绕过 MCP 直接用文件工具硬改正在打开的 `.md`。

### 续写 / 插入新段落 → `doc_insert`
- 默认传 `targetBlockId: <cursor_block>`、`position: "after"`；空文档或文末追加传 `position: "end"`。
- **长文渐进落稿铁律**：续写超过 300 字时，每次只写 1～2 个自然段就调用一次 `doc_insert`，连调多次让文字渐进上屏，不要攒上千字一次性调用。

### 错别字校对 / 标点修正 / 局部换词 → `doc_edit_text`
- 传入 `edits: [{ blockId, oldText, newText }]` 和 `baseRev`，只改需要动的那几个词，不要重发整段。
- `oldText` 必须在当前块内唯一出现，否则工具会要求你重新读取。

### 整段重写 / 大幅润色 / 删除段落 → `doc_replace`
- 传入 `blockId`、重写后的 `markdown`（传 `""` 即删除该块）和 `baseRev`。
- 多段内容会自动原地分裂为多个块。

### 撤回刚才的修改 → `doc_undo`
- 不传参即撤回最近一次已应用的 AI 补丁；传 `patchId` 可指定。

## 3. 并发状态码处理（以用户编辑器为准）
- `APPLIED`：已实时上屏，继续下一步。
- `APPLIED_DEFERRED`：用户光标正在该段打字，补丁已安全挂起在段落旁等待用户点击应用。**视为已送达，不要重试同一块**。
- `BLOCK_MODIFIED_BY_USER`：用户在你思考期间改了这一段。回执里已直接附带最新的 `currentMarkdown` 与 `currentRev`，**不要再调 `doc_read`**，直接基于回执重新融合修改或询问用户。
- `EDITOR_CLOSED`：编辑器页面当前未打开。此时才允许退回用自带的文件工具修改磁盘 `.md`，或先调 `doc_open` 引导用户打开侧边栏。

## 4. 写作口味
- 用户给的标题、术语与专有名词原样保留，不自行改名。
- 续写前先读光标前 1～2 块，保持语气与称呼一致。
- 没有把握的事实、数字、引用一律不编，标注出来让用户确认。
