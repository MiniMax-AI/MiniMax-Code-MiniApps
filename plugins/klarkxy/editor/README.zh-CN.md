# Editor 协同编辑器

停在对话侧边的 Notion 风格 Markdown 编辑器。它直接编辑磁盘上的 `.md` 文件，并通过块级工具让 Agent 在你打字的同时续写、润色和校对。

## 功能

- **侧边栏块编辑**：标题、列表、引用、代码、表格、图片、斜杠菜单、拖拽手柄。
- **文档相对图片与编辑器内链跳转**：Markdown `![]()` 与 HTML `<img>` 按当前文档所在目录解析加载（单个 `/` 开头按工作区根目录解析，写回磁盘仍保持干净的相对路径）；文档内 `#heading` 锚点平滑滚动，相对 `.md`/`.markdown` 链接直接在编辑器内打开，外部 `http(s)`/`mailto` 链接在浏览器新标签页打开，非 Markdown 本地文件复制解析后的路径而不打开空白页。
- **多工作区隔离**：每个工作区拥有独立的编辑器状态、SSE 事件流、最近打开记录与 Hook 实时镜像，切换项目不会串开其他工作区的文档。
- **可折叠工作区文件树**：打开 / 新建弹窗以可折叠目录树展示工作区 `.md` 文件，支持单子目录路径折叠、实时筛选、当前文档高亮与手动目录浏览回退。
- **章节折叠不改文件**：H1 到 H3 通过视图层 decoration 折叠，保存下来的 Markdown 保持标准，折叠集合按文档存进影子文件。
- **八个扁平 MCP 工具**：`doc_status`、`doc_find`、`doc_open`、`doc_read`、`doc_insert`、`doc_replace`、`doc_edit_text`、`doc_undo`。
- **每轮发送前同步**：`UserPromptSubmit` Hook 注入上一轮之后改过的块、光标块与选区。
- **并发安全**：保留最近 30 个版本；基于旧版本的补丁返回 `BLOCK_MODIFIED_BY_USER` 和当前文本，不覆盖。
- **打字时挂起**：目标块有焦点、正在输入法组合，或 1.2 秒内打过字时，补丁停在段落旁等你点应用或忽略。
- **单补丁撤回**：每个已应用的 AI 补丁保留旧文本，`doc_undo` 只还原那一段。

## 安装与打开

1. 把 `plugins/klarkxy/editor/` 复制到 MiniMax Code 插件目录，或直接安装这个包。
2. 从对话侧边栏打开 Editor Mini App。
3. 用顶栏的 **打开** 选择文件夹和 `.md` 文件；**新建** 会创建一篇。
4. 需要 Agent 改正文时，保持页面打开。

## Agent 怎么改稿

包内 `/mcp/editor` 提供托管 MCP。每个写工具都会核对 Agent 上次看到的版本：

| 工具 | 用途 | 说明 |
| --- | --- | --- |
| `doc_status` | 看位置 | 当前路径、`rev`、光标块、大纲、工作区 Markdown 列表 |
| `doc_find` | 找文档 | 先按相对路径，再按正文匹配 |
| `doc_open` | 切换文档 | 在侧边栏打开文件；只给文件名时自动在工作区定位 |
| `doc_read` | 精确读块 | 短 ID 如 `b4`；默认读光标块前后各三块 |
| `doc_insert` | 续写或插段 | 默认插在光标块之后；`position: "end"` 追加到文末 |
| `doc_replace` | 重写或删块 | `markdown` 传空即删除；多段内容自动分裂 |
| `doc_edit_text` | 错别字与换词 | 每项 `oldText` 在该块内必须唯一 |
| `doc_undo` | 撤回一次 AI 改动 | 不传 `patchId` 时撤回最近一次已应用的补丁 |

状态码：`APPLIED`、`APPLIED_DEFERRED`（等你点应用）、`BLOCK_MODIFIED_BY_USER`（回执带 `currentMarkdown` 与 `currentRev`）、`EDITOR_CLOSED`、`VERSION_STALE`。

## Data & access

- **读写**你选中的 `.md` 文件：UTF-8，保留原 CRLF 或 LF 行尾，YAML frontmatter 在编辑器外保存、写盘时拼回。写入是原子的（临时文件加 rename），同一文档串行。打开与读取不写盘，只有你编辑或 Agent 补丁应用后才保存。
- **打开弹窗**可以浏览本机的文件夹并列出其中的 `.md`，路径来自弹窗或当前对话的项目目录。`doc_find` 会读取工作区的 Markdown 在文件内容里搜索；文档中的相对图片（Markdown `![]()` 与 HTML `<img>`）按当前文档所在目录解析，仅在真实路径位于文档目录或工作区目录内时才提供访问；相对 `.md` 链接在编辑器内打开，外链走浏览器打开，非 Markdown 本地文件仅复制解析后的路径到剪贴板。被写入的只有你当前打开的那一篇。
- **`context.dataDir/shadows/<docId>.json`** 保存块 ID、哈希、折叠状态、frontmatter 与行尾风格。
- **`context.dataDir/versions/<docId>/`** 保存最多 50 份快照，每次写盘前生成。
- **`context.dataDir/workspace-recent.json`** 按工作区记录最近打开的 Markdown 文档，重新进入同一工作区时优先恢复，且不跨工作区串用。
- **`~/.minimax-editor/live-sessions/<hash>.json`**（以及兼容旧版的单文件 **`~/.minimax-editor/live-session.json`**）按工作区存放给 Hook 用的只读实时镜像，页面打开期间以 `0600` 权限重写。
- **Hook** 扫描 `~/.minimax-editor/live-sessions/*.json`（缺失时回退到 `live-session.json`），按当前对话的工作目录匹配对应工作区的镜像，把水位线写到插件数据目录（缺失时退回 `~/.minimax-editor/hook-watermarks`），并把增量打印到 stdout。
- **MCP 端点** `/mcp/editor` 暴露上述八个工具（支持可选的 `docId` 与 `workspaceDir` 进行多工作区路由），只写当前打开的文档。
- **当前项目目录**来自 `session.read`：页面取当前对话的工作区路径，用来隔离编辑器状态并在打开弹窗里列出它的 Markdown 文件。只保留这个目录路径，不存消息正文、标题与回复。
- **没有网络请求**。不跑 Agent 轮次、不录音、不调用其他工具、不启动子进程。

## Tested environment

- MiniMax Code 3.1.30，Windows 11，Node 22 / Node 26。
- 已通过包校验（`node scripts/validate.mjs`）、Node 单元与集成测试（`node --test sources/klarkxy/editor/tests/*.test.mjs`，覆盖文档相对资源、多工作区隔离、Hook 匹配、MCP 路由、插入版本校验与工作区文件树构建筛选），以及无头 Chromium 端到端验证（Markdown/HTML 图片渲染、各类链接路由、工作区文件树浏览与默认/命名工作区同步）。

## 限制

- Markdown 导入导出走 BlockNote 的转换，支持范围之外的语法会被简化。
- 保存时按块重新序列化：手工折行的段落会带回显式硬换行，有序列表编号从 1 重排；文字内容不变。
- 折叠状态是视图偏好，存在影子文件里，从不写进 Markdown。
- Agent 改稿需要页面打开；页面关闭时退回文件工具。
- Hook 依赖 `UserPromptSubmit` 契约与 `PLUGIN_ROOT`；缺失时静默退出。

## 构建

```text
cd sources/klarkxy/editor
npm install
npm run build
node --test tests/*.test.mjs
```

构建产物写入 `miniapp/client/`，随包提交；`node_modules` 不进仓库。

## 许可

本包为 MIT。随包分发的第三方软件见 `THIRD_PARTY_NOTICES.txt`。
