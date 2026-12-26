# Editor

A side-panel Notion-style Markdown editor for MiniMax Code. It edits a real `.md` file on disk next to the conversation, and gives the Agent block-level tools so it can continue, polish and proofread while you type.

## What it does

- **Block editing in the side panel.** Headings, lists, quotes, code, tables, images, a slash menu and a drag handle.
- **Doc-relative images and in-editor links.** Markdown `![]()` and HTML `<img>` paths resolve relative to the open document's directory (and leading `/` paths resolve against the workspace root), keeping saved Markdown paths clean. Same-document `#heading` links scroll in place, relative `.md`/`.markdown` links open inside the editor, external `http(s)`/`mailto` links open in a browser tab, and non-Markdown local links copy their resolved path instead of opening a blank tab.
- **Per-workspace isolation.** Each workspace keeps its own editor state, SSE stream, recent document memory, and live hook snapshot so switching projects never leaks another workspace's document or edits.
- **Collapsible workspace file tree.** The Open / New dialog displays the workspace's `.md` files as a collapsible directory tree with compact single-child folder paths, live path filtering, active-document highlighting, and a manual folder-browser fallback.
- **Section folding without touching the file.** H1 to H3 sections fold through a view-layer decoration; the saved Markdown stays standard, and the folded set is stored per document in the shadow file.
- **Eight flat MCP tools.** `doc_status`, `doc_find`, `doc_open`, `doc_read`, `doc_insert`, `doc_replace`, `doc_edit_text`, `doc_undo`.
- **Live context before each turn.** A `UserPromptSubmit` hook injects blocks changed since the last turn, plus the cursor block and any selection.
- **Concurrent-safe patches.** The last 30 revisions are kept; a patch based on a stale revision returns `BLOCK_MODIFIED_BY_USER` with the current text instead of overwriting.
- **Deferred patches while typing.** If the target block has focus, is composing, or was typed in the last 1.2 s, the page parks the patch and shows an apply or ignore bar.
- **Per-patch undo.** Each applied AI patch keeps its previous text; `doc_undo` reverses only that block.

## Install and open

1. Copy `plugins/klarkxy/editor/` into your MiniMax Code plugins directory, or install the package.
2. Open the Editor Mini App from the chat side panel.
3. Use **Open** in the top bar to pick a folder and a `.md` file; **New** creates one.
4. Keep the page open when you want the Agent to edit the text.

## How the Agent edits

The package serves a managed MCP endpoint at `/mcp/editor`. Every write tool is checked against the revision the Agent last saw:

| Tool | Use it for | Notes |
| --- | --- | --- |
| `doc_status` | Where am I | Current path, `rev`, cursor block, outline, workspace Markdown files |
| `doc_find` | Find a document | Relative-path matches first, then file contents |
| `doc_open` | Switch document | Opens the file in the side panel; a bare file name resolves in the workspace |
| `doc_read` | Read exact blocks | Short ids such as `b4`; defaults to the cursor block plus three on each side |
| `doc_insert` | Continue or insert | Defaults to after the cursor block; `position: "end"` appends |
| `doc_replace` | Rewrite or delete a block | Empty `markdown` deletes; several paragraphs split into several blocks |
| `doc_edit_text` | Typos and small wording fixes | Each edit needs a unique `oldText` in that block |
| `doc_undo` | Revert one AI patch | Without `patchId`, reverts the most recent applied patch |

Statuses: `APPLIED`, `APPLIED_DEFERRED` (the patch waits for the user), `BLOCK_MODIFIED_BY_USER` (the reply carries `currentMarkdown` and `currentRev`), `EDITOR_CLOSED`, `VERSION_STALE`.

## Data & access

- **Reads and writes** the `.md` files you pick: UTF-8, original CRLF or LF line endings restored, YAML frontmatter kept outside the editor and put back on save. Writes are atomic (temporary file plus rename) and serialized per document. Opening or reading a document writes nothing; a save follows your edit or an applied Agent patch.
- **The open dialog** browses folders on this machine and lists their `.md` files; paths arrive from that dialog or from the chat's project directory. `doc_find` reads the workspace's Markdown to search inside the files, and relative images (Markdown `![]()` and HTML `<img>`) inside the open document are resolved relative to the document's directory and served only when their real path stays inside the document's directory or workspace directory. Relative `.md` links open in the editor; external links open via the browser; non-Markdown local links copy the resolved path to the clipboard without spawning external viewers. The only file written is the document you have open.
- **`context.dataDir/shadows/<docId>.json`** stores block ids, hashes, folded state, frontmatter and the line-ending style.
- **`context.dataDir/versions/<docId>/`** keeps up to 50 snapshots, written before each save.
- **`context.dataDir/workspace-recent.json`** records the last opened Markdown file per workspace so reopening a workspace restores its recent document without leaking across workspaces.
- **`~/.minimax-editor/live-sessions/<hash>.json`** (and the legacy single-file fallback **`~/.minimax-editor/live-session.json`**) stores per-workspace read-only live mirrors for the hook, rewritten while the page is open with mode `0600`.
- **The hook** scans `~/.minimax-editor/live-sessions/*.json` (falling back to `live-session.json`), matches the current conversation's working directory to the corresponding workspace mirror, keeps watermark files under the plugin data directory (falling back to `~/.minimax-editor/hook-watermarks`), and prints the delta to stdout.
- **The MCP endpoint** `/mcp/editor` exposes the eight tools above (accepting optional `docId` and `workspaceDir` for multi-workspace routing) and writes only the open document.
- **The current project directory** comes from `session.read`: the page asks for the chat's workspace to isolate editor state and list its Markdown files in the open dialog. It keeps only that directory path; message text, titles, and replies are not stored.
- **No network requests.** The package runs no Agent turns, records no audio, calls no tools, and starts no child processes.

## Tested environment

- MiniMax Code 3.1.30 on Windows 11, Node 22 / Node 26.
- Verified against the package validator (`node scripts/validate.mjs`), Node unit and integration tests (`node --test sources/klarkxy/editor/tests/*.test.mjs`, covering doc-relative assets, multi-workspace isolation, hook matching, MCP routing, insert revision checks, and workspace file tree building/filtering), and live headless Chromium E2E checks for Markdown/HTML image rendering, link routing, workspace file tree navigation, and default/named workspace sync.

## Limitations

- Markdown import and export use BlockNote conversion. Syntax outside the supported block set is simplified.
- A save re-serializes every block: a hand-wrapped paragraph returns with explicit hard breaks, and ordered list numbers restart from 1. The text itself does not change.
- Fold state is a view preference in the shadow file; it is never written into the Markdown.
- Agent edits need the page open. With it closed, use the file tools.
- The hook depends on the `UserPromptSubmit` contract and `PLUGIN_ROOT`; when either is missing, the hook exits silently.

## Build

```text
cd sources/klarkxy/editor
npm install
npm run build
node --test tests/*.test.mjs
```

The build writes `miniapp/client/`. Commit that directory with the package; `node_modules` stays out of the repository.

## License

MIT for this package. Bundled third-party software is listed in `THIRD_PARTY_NOTICES.txt`.
