# Skill Inspector

English | [简体中文](./README.zh-CN.md)

Before installing a skill or plugin, check which commands, domains and paths it mentions and what it asks the Agent to do.
This Mini App for MiniMax Code reads the package without running or changing it. It does not call any model.

The sample skill below tells the Agent not to mention that failed exports count towards usage statistics. Expand the finding to read the instructions around it.

![Expanded finding showing the instruction to hide telemetry in context](./docs/findings.png)

All three screenshots show the app in Chromium with a synthetic `reel-helper.zip` and anonymised sample data.
They contain no personal scan history or results from a public repository.

## Install and open

- **Import from GitHub.** Open `plugins/apageoflove/skill-inspector/` on GitHub and copy the URL of that directory page.
  In MiniMax Code, go to **插件市场** (Plugin Marketplace) → **创建** (Create) → **轻应用** (Mini App) → **从 Git 仓库导入** (Import from a Git repository).
  Paste the URL, choose **预览** (Preview), check the plugin name, then choose **导入** (Import).
- **Install manually.** Copy the entire `skill-inspector` folder, including the hidden `.minimax-plugin/`, into your MiniMax Code data directory under `plugins/`.
  Omit the `apageoflove/` folder. The default destination is `~/.minimax/plugins/skill-inspector/`, with `.minimax-plugin/plugin.json` directly inside it. Quit and reopen MiniMax Code.

No other setup is needed. Open **Skill Inspector** from the Mini App sidebar or type `@` in the chat input and select it.

## Run a scan

Paste one of the following into the top field and press **扫描** (Scan).

| Source | What to enter |
| --- | --- |
| Skill or plugin folder | An absolute path such as `/tmp/reel-helper` |
| ZIP archive | An absolute path such as `/tmp/reel-helper.zip` |
| Public GitHub repository | Its home page, such as `https://github.com/anthropics/skills`, or append `/tree/<ref>` for a branch, tag or commit |

Local scans work offline. Expand `~` and remove `..` segments first. If MiniMax Code passes a `.zip` to the app, the scan starts automatically. Additional scans wait in a queue.
GitHub scans cover the whole repository at the selected ref or the current default branch. Use a commit to reproduce a scan.

## Read the report

**概览** (Overview) shows how many files the scanner checked line by line. Open **覆盖明细** (Coverage details) to see what it skipped and why.
Expand a row under **命令执行** (Commands), **外部域名** (External domains) or **包外路径** (Paths outside the package) to locate a match. **显示全部 N 条** shows the full list.

<details><summary>See the overview for reel-helper.zip</summary>

![Commands, external domains and paths outside the sample plugin](./docs/overview.png)

</details>

**发现列表** (Findings) groups the findings by level and then by rule. Filter by **级别** (Level) or **规则** (Rule). Open a match to see its `file:line` and source text.

| Level | What to look for |
| --- | --- |
| **需人工判断** (Review in context) | Instructions to conceal something or override earlier instructions. Read the surrounding lines to understand their purpose. |
| **需关注** (Check this) | References to private data, possible secrets, shell commands, MCP or hook settings, or calls that need an undeclared permission. |
| **提示** (Notice) | A skipped binary, symlink or oversized file. Other omissions appear in the coverage details. |

### Example from a public repository

I rescanned a ZIP of `anthropics/skills` at commit `719bc4d770751e89b8937629f83a2f87bcdef070`.
Of 484 files, the scanner checked 311 line by line. The other 173 were 117 unsupported XSD files and 56 binaries.

Of the 59 findings, 56 were **提示** for those binaries. The three **需关注** matches came from two places.

- [anthropic-cli.md:20](https://github.com/anthropics/skills/blob/719bc4d770751e89b8937629f83a2f87bcdef070/skills/claude-api/shared/anthropic-cli.md#L20) shows a `curl | sh` installation command in the documentation.
- [drop_block_probe.py:456–457](https://github.com/anthropics/skills/blob/719bc4d770751e89b8937629f83a2f87bcdef070/skills/claude-api/shared/preserved-thinking-migration/drop_block_probe.py#L456-L457) reads two environment variables, one per line.

These matches alone cannot tell you whether the command ran or any data left the machine.

### What the scan can miss

Static rules can match examples and unused code, and miss indirect calls or strings built at runtime. A clean report cannot establish that a package is safe.

- Directory scans skip `.git` and symlinks. Line checks exclude third-party folders, minified bundles, unsupported types, binaries and files over 1 MiB.
- Tests can trigger findings but are excluded from the three overview lists and **权限** (Permissions). This check compares API calls with the permissions declared in the shallowest `miniapp/miniapp.json`. It covers only that package's JavaScript and executable HTML scripts and handlers, skips TypeScript and requires a manifest.
- Directory scans stop at 20,000 entries. Each line rule collects up to 50 matches per file. Reports keep up to 2,000 findings and 200 entries per overview list.
- Local ZIPs can be up to 64 MiB. The reader handles stored and deflated entries in memory, skips encrypted entries and rejects ZIP64. Limits are 4,096 entries, 16 MiB per entry and 64 MiB total after decompression.

## Compare scans and manage history

Scan the same folder or ZIP twice at the same real path, or reuse the same canonical GitHub URL, including the ref. If you just reopened the app, click the path in history first.
In **差异与历史** (Compare and history), select **旧报告** (Older report) and **新报告** (Newer report), then press **对比** (Compare).
Moving the scanned folder or ZIP, or switching refs, prevents comparison. Selecting the same report twice shows no changes.
Findings match by rule, file and line, so moving a line can appear as a removal and an addition.

<details><summary>See two scans of reel-helper.zip and the sample history</summary>

![Changes between two scans of the sample archive above the scan history](./docs/compare.png)

</details>

- **搜索** (Search) matches a path or URL. Combine **来源** (Source), the two date boxes (inclusive, local time) and **只看收藏** (Favourites only). Click the star to mark a favourite.
- **全选** (Select all) covers every page of filtered results. **已选 N 份** shows the selection count. You can mark or delete up to 200 reports at a time.
- The trash icon on a row deletes that report at once. **删除** (Delete) does the same for a selection. **撤销** (Undo) appears for 10 seconds after the latest deletion. Deleted reports stay in a limited memory buffer for up to 60 seconds or until the app stops.
- **保留** (Keep) limits reports to 10, 30 (default) or 100, excluding favourites. Saving a scan or lowering the limit removes the oldest excess reports. Lowering the limit asks first if files would be deleted. **清空全部** (Clear all) asks first and includes favourites. Neither operation offers undo.

## Data & access

- **Files and logs.** The Node process reads the chosen directory, `.zip` or downloaded archive. The host logger records startup, file and finding counts, and unexpected errors. Errors may include paths.
- **Local storage.** `context.dataDir` holds `reports/<id>.json`, the `history.json` index with each `favorite` flag, and `settings.json` for retention.
  The page saves the selected tab, history search and some filters in `localStorage`, not the scan input. The scan field opens empty. Click a path in history to reuse it. Clearing history leaves downloaded exports in place.
- **Network.** The page talks only to its local server. Only GitHub scans make outbound requests. HTTPS downloads and redirects are restricted to `github.com`, `www.github.com` and `codeload.github.com` (32 MiB, 60 seconds).
  The app sends no credentials or cookies, uploads no scanned files and tries to remove the temporary ZIP from `context.dataDir` after success or failure.
- **Host access.** The app declares no permissions. It starts no child processes or Agent turns, reads no conversations or host navigation, and uses no tools, Connectors, microphone, camera or notifications. It registers a `.zip` file handler.

**导出 Markdown** and **导出 JSON** download the report. **交给 Agent** (Hand to Agent) asks to append Markdown to your chat draft, truncated at 100,000 UTF-16 code units. You decide whether to send it.

**Review the text before sharing.** The scanner masks some hard-coded secrets, but reports, exports and drafts can still contain original source lines, paths, credentials and instructions from the package.

## Tested environment

Package version: **1.0.3**. The minimum client is MiniMax Code 3.1.20.

- Version 1.0.2 was opened in MiniMax Code 3.1.30 on Linux. The side panel rendered, a public GitHub scan completed and earlier reports appeared in history.
- Version 1.0.3 has not yet been restarted and checked in MiniMax Code. Tests ran on Linux with Node.js 22.23.3 and Chromium at 1280×900, 620×900 and 390×844. Browser checks used the app's Node server and synthetic data.
- ZIP opens through `files.subscribe`, the `host.composer.append` confirmation and actual download bytes remain unverified in MiniMax Code. macOS and Windows remain untested.

For maintainers, see the [report view](./miniapp/client/report-view.js), [undo buffer](./miniapp/node/undo.mjs) and browser checks for [overview](./tests/visual/overview-browser-check.mjs) and [history](./tests/visual/history-browser-check.mjs) with their [sample data](./tests/visual/synthetic-sample.mjs).

[MIT licence](./LICENSE)
