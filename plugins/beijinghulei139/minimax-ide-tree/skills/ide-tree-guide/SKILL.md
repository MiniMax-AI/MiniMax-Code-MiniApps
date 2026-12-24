---
name: ide-tree-guide
description: 在 MiniMax Code 中使用 MiniMax-ide-tree 轻量代码工作台：浏览项目目录树、搜索代码、查看只读 Git diff、通过托管 MCP 工具让 Agent 读取目录/搜索/行级代码/Git 状态、让 AI 解释/审查/生成测试/一键加中文注释、按权限编辑保存文件、预览图片/文档/HTML/Markdown、查看文件调用流并点击方框预览文件内容、导出 Markdown 为 PDF/Word，以及运行 BAT/Shell 脚本或 ▶️ 一键运行项目时使用。
---

# MiniMax-ide-tree 使用指南

当用户想在 MiniMax Code 中查看当前项目代码、检查改动或运行项目时，先打开并引导用户使用 **MiniMax-ide-tree** 工作台，再根据下面的权限和步骤执行。

## 打开工作台

- 如果当前环境提供 Mini App 打开能力，直接打开插件 `minimax-ide-tree`（页面路径 `/dashboard`）。
- 也可以告诉用户从轻应用卡片的 MiniMax-ide-tree、会话右侧面板的 `+`，或输入框 `@` 引用中打开。
- 页面会自动加载当前会话的项目目录；左侧是文件树与 Git 改动，右侧是文件内容、预览、编辑器和 AI 面板。

## 常用流程

1. **浏览与查找代码**
   - 在左侧目录树展开/折叠目录，点击文件查看带行号与语法高亮的源码。
   - 在左侧搜索框输入文件名或文本关键词，全局搜索后点击结果可定位并高亮命中行。
   - 打开程序文件后，可在「大纲与引用」中点击符号跳转、点击 import/require 引用打开目标文件；点击 👀 可折叠或展开该面板。
   - 图片文件可直接预览；`.html`/`.htm` 文件点击「预览HTML」在沙箱中渲染，点击「返回源码」或「退出预览」回到源码。

2. **查看 Git 改动与 AI 审查**
   - 点击左侧「Git 改动」查看已修改、已暂存与未跟踪文件，点击文件查看 unified diff；非 Git 仓库会降级提示。
   - 在文件或 diff 工具条点击「解释」「审查」「生成测试」，或在「AI 面板」中提问；需要宿主插件已授权 `agent: run`。
   - 「一键加注释」只对程序或配置文件显示，由宿主 Agent 为文件添加简洁中文注释，不改动可执行代码，完成后自动展示行级对比。
   - 点击 AI 回复下的「交给 Agent 执行」由宿主 Agent 按建议修改文件，应用会展示修改前后对比。

3. **编辑并保存文件**
   - 先让用户在顶部「权限设置」中开启 **允许写入项目文件**，再点击文件工具条的「编辑」。
   - 支持 `Ctrl/⌘+S` 保存、Tab 缩进、`Esc` 取消；未保存离开会确认。
   - 仅支持 UTF-8、未截断（≤256 KB、≤4,000 行）的普通文本文件；外部修改冲突时会拒绝覆盖并保留草稿。

4. **导出 Markdown**
   - 先让用户在「权限设置」中开启 **允许保存导出文档**，再打开 `.md` 文件，使用「导出PDF格式」或「导出Word格式」将新文件保存到 `~/Downloads`（下载目录不可用时返回错误并提示失败，不回退主目录），不覆盖同名文件，会自动追加序号。
   - PDF 为页面图像，文字不可选中或搜索；需要可编辑文字时导出 Word。

5. **运行脚本与一键运行项目**
   - 先让用户在「权限设置」中开启 **允许运行本地脚本**。
   - `.sh`/`.bash`/`.zsh` 显示「运行Shell脚本」（macOS/Linux）；`.bat` 显示「运行BAT」（仅 Windows）；平台不匹配时按钮禁用。
   - 项目名称右侧的 **▶️** 会识别启动方式并在系统终端窗口运行：Node/Web（`npm`/`pnpm`/`yarn`/`bun` 的 `dev`/`start`/`serve`/`develop`/`preview`）、Python 入口（`manage.py`/`main.py`/`app.py`/`run.py`，优先 `.venv`/`venv`/`env`）、Maven/Gradle Java、Go、Rust、.NET，以及根目录 `start.sh`/`run.sh`（Windows 为 `start.bat`/`run.bat`）。
   - 悬停 ▶️ 可查看将执行的命令与禁用原因。命令只来自服务端按项目清单套用的固定模板，页面无法传入任意命令；请只对用户确认过的可信项目运行。

6. **切换其他项目目录**
   - 开启 **允许打开任意目录** 后，点击项目名称前的 📁，浏览子目录、返回上一级，或输入绝对路径后点击「前往」，再点击「选择当前目录」。
   - 未开启时只使用当前会话的项目目录；刷新可重新同步当前会话目录并更新标题与目录树。

7. **调整整体界面缩放**
   - MacBook 上按 `⌘+` 放大整个工作台、`⌘-` 缩小、`⌘0` 恢复 100%；Windows / Linux 使用 `Ctrl+` / `Ctrl-` / `Ctrl0`。
   - 每次调整 10%，范围 60%–200%；缩放只改变显示比例，不修改项目文件，比例随视图状态保存。

8. **查看 SQL 文件的 ER 图**
   - 打开 `.sql` 文件后，点击文件工具条的「显示ER图」进入图视图；图视图顶部可返回代码、刷新、导出 SVG/PNG、缩放和适应窗口。
   - ER 图根据当前文件内容在本地生成，识别 `CREATE TABLE`、字段、主键与外键；不连接数据库，不执行 SQL。

9. **查看代码调用层次图**
   - 顶栏「代码调用层次图」按钮（刷新左侧）会扫描当前项目并弹出分层调用图，默认「文件级」；点击文件下钻到该文件的方法，切到「方法级」看全量，切到「聚焦」只看某函数上下 2 层调用链（点节点换焦点）。
   - 单击节点高亮上下游调用链，双击节点打开对应代码；工具条支持缩放、适应窗口与 SVG/PNG 导出。
   - 该分析只读且在本地完成，不连接数据库、不执行代码；文档与数据文件不参与扫描，外部调用以灰色节点标出，扫描上限会在弹窗中说明。

10. **预览 Markdown 文档**
   - 打开 `.md` / `.markdown` 文件后，点击文件工具条的「预览Markdown」进入渲染阅读视图；预览工具条提供「返回源码」、导出 PDF / Word 与「目录」开关。
   - 支持标题、列表、任务列表、表格、引用、代码块（高亮与复制）、YAML front matter 与右侧 h1–h4 目录；相对路径图片通过本地只读 `/api/image` 显示，外部图片不自动加载。
   - 页内 `#锚点` 滚动定位，相对链接在应用内打开对应项目文件，外部链接在新窗口打开；切换文件、进入编辑、diff 或切换项目会退出预览，点顶部「刷新」保留预览并重新渲染。

11. **查看文件调用流并预览方框文件**
   - 打开文本/代码文件后，点击文件工具条「生成测试」后的「调用流」展开面板：左侧是调用本文件的文件、右侧是本文件调用的文件，中间是当前文件，方框可拖动。
   - 点击任意方框（位移小于 5px 视为点击）会在调用流图正下方展开该文件的只读内容预览（语法高亮 + 行号、独立滚动），头部提供「在主视图打开」与「收起」；点击当前文件方框直接复用已加载内容，其他文件经本地只读 `/api/file` 读取。
   - 切换主文件会清空选中与预览；「刷新」重新扫描调用图并在选中文件仍在图中时重读其内容。

## 权限与安全

- 默认是只读模式，不发起对外网络请求、不上报遥测；四个本地开关都在「权限设置」中，默认关闭：
  - **允许写入项目文件**：只影响编辑保存与 `POST /api/file`。
  - **允许保存导出文档**：只影响「导出PDF格式」「导出Word格式」与 `POST /api/export-save`（关闭时返回 403 `export_save_disabled`）。
  - **允许运行本地脚本**：只影响「运行BAT」「运行Shell脚本」、▶️ 一键运行与对应运行接口。
  - **允许打开任意目录**：只影响 📁 目录选择器与切换项目根目录。
- 不要替用户擅自开启权限或修改 `preferences.json`；先说明需要哪个开关以及为什么。
- 只在所选项目根目录内读取和操作；不要把项目外文件或凭据内容带到页面上。开关关闭时服务端会返回 HTTP 403，这是预期的安全限制，不要尝试绕过。
- 不要仅凭按钮点击就声称保存、运行或修改成功：以页面反馈、diff 或终端输出为准。

## MCP 工具契约（1.3.0，设计冻结）

- MCP server 名为 `idetree`，端点为 `/mcp/idetree`，全部工具只读；不提供写文件、跑脚本或切换目录的工具。
- 路径参数一律是相对当前项目根目录的 `/` 分隔路径，禁止 `.` 与 `..`；越界返回 `outside_root`。
- 每个工具的正常结果放在 MCP `content[0].text` 中，为单行 JSON；失败时返回 `isError: true`，并在 `content[0].text` 中给出 `{ "error": { "code": "...", "message": "..." } }`。
- 稳定错误码：`no_root`、`invalid_path`、`outside_root`、`not_found`、`not_file`、`not_directory`、`unreadable`、`forbidden`、`git_unavailable`、`not_a_repo`、`empty_query`、`query_too_long`、`tool_error`。

| 工具 | 入参 | 正常返回（JSON摘要） |
| --- | --- | --- |
| `idetree.tree` | `{ dir?: string, showHidden?: boolean }` | `{ root, dir, entries: [{ name, path, type }], truncated, total }` |
| `idetree.search` | `{ query: string, includeHidden?: boolean }` | `{ query, files: [{ path, name }], matches: [{ path, name, line, text }], truncated, scannedFiles }` |
| `idetree.read_lines` | `{ path: string, start?: number, end?: number }` | `{ path, name, language, totalLines, range: { start, end }, lines: [{ line, text }], hasMore, truncated, contentHash }`；`start`/`end` 为 1-based 闭区间，单次最多 400 行 |
| `idetree.outline` | `{ path: string }` | `{ path, symbols: [{ name, kind, line, depth }] }` |
| `idetree.imports` | `{ path: string }` | `{ path, imports: [{ spec, line, target }] }`；`target` 为解析到的项目内相对路径或 `null` |
| `idetree.git_status` | `{}` | `{ available, branch, files: [{ path, status, xy, staged, unstaged, untracked }], truncated, reason? }` |
| `idetree.git_diff` | `{ path: string, staged?: boolean, untracked?: boolean }` | `{ available, path, staged, untracked, diff, additions, deletions, truncated, binary, tooLarge?, reason? }` |

**交给输入框的送审文本格式（M2 使用，现冻结）**：

```text
【MiniMax-ide-tree】
项目：<项目目录名>
位置：<相对路径>:<起始行>-<结束行>   # 无行号时省略本行
任务：<用户问题或审查要求>
上下文：
<选中的代码行 / diff 片段 / 搜索结果，保持原样>
```

调用 `host.composer.append` 时每次都会弹出宿主确认框，用户确认后文字进入输入框，必须由用户自己发送；不要绕过确认直接当作已发送。

## 排障

- **按钮灰色或不可点**：查看页面悬浮提示；编辑需写入开关，AI 操作需 `agent: run` 授权，▶️ 需识别到启动清单并开启脚本开关，BAT/Shell 还要求系统匹配。▶️ 的禁用原因会直接显示在悬浮提示里。
- **没有显示项目目录**：确认当前会话有项目目录或 `session: read` 已授权；开启「允许打开任意目录」后用 📁 选择目录，或点击「刷新」。
- **状态残留**：视图状态、AI 会话与权限开关保存在插件自有数据目录的 `state.json`、`ai-state.json`、`preferences.json`；删除对应文件可重置。
