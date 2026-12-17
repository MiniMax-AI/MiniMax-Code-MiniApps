# Cursor Session Migration

Move the Agent sessions that Cursor stored on this machine into MiniMax Code as native sessions, then open them from the task list and read the original text again. Importing a session waits for your confirmation in the dialog: the app scans first, you choose what to migrate, and nothing is imported until you confirm.

Opening the page and scanning are read-only: the app reads MiniMax Code's session store and writes nothing to it. It checks and lists three kinds of proposed repair — the title and `sessionOrigin` of sessions that were already imported, the project directory those sessions came from (workspace fields), and a working directory that no longer exists on this machine together with the stale or duplicate project folders around it. The last kind applies to every session and project folder whose directory is gone, not only to sessions that were imported from Cursor. Each kind is written only after you press its **应用…** button and confirm in a separate dialog that shows the proposal; confirming an import authorises the import alone and never these repairs, and both undo buttons ask for a confirmation of their own. Regroup and path repair each keep a rollback journal; none of the three imports or deletes a session.

[简体中文](README.zh-CN.md)

## What it does

- Reads Cursor transcripts under `<scan directory>/*/agent-transcripts/**/*.jsonl`. The default scan directory is `~/.cursor/projects`.
- Keeps only the visible user and assistant text. Thinking, reasoning, tool arguments and tool output are dropped; a tool call is reduced to one line such as `（调用了 工具名）`. Attachment bytes are never copied, and one visible message longer than 8000 characters is truncated and marked.
- Builds the title from the first user question with Cursor's scaffolding removed (`<timestamp>`, `<user_query>`, `<image_files>`, `[Image]`, …), on one line, at most 80 characters. The preview pane still shows the first user message as it was written.
- Writes a session whose original project can be resolved into that project's directory; when that directory is gone, into its deepest existing continuous parent; when the folder name encodes no path at all, into the directory the first user question's `@` references point at; otherwise into the directory behind `~/.cursor/cursor-history-index`. A path that no longer exists here but is held by more than one mounted volume is reported as an error instead of being written anywhere. The page shows the target before you confirm.
- Uses a fixed identity root, so the same transcript always maps to the same `mvs_` session. Sessions an earlier import wrote are recognised through `extra_data_json.importedFrom`, so nothing is imported twice.
- Writes only through `plan()` and `apply()` in `miniapp/python/deepseek_core.py`, ten sessions per batch, and every batch keeps its own undo journal.
- Resumes an interrupted import from the same report: an entry that was still `running` is checked under the lock against the report, the database and the provenance record on disk, imported again when its batch was not committed, and marked `already-imported` when it was. A history directory that can be proven to belong to an uncommitted attempt is first moved aside to `<dataDir>/zcode-migration/recovered-<random>/` (never deleted) and the session is imported again; the quarantined path is listed in the entry's `recoveredDirectories` and in the summary's `recovered`. A batch that failed after its commit is never treated as rolled back: its entries stay `running` with the reason and its undo journal and batch report are recorded in the report's `batches`, so the same report can still be applied again or undone. A report left behind by an interrupted preview stays `previewing` and is refused until a complete preview has been generated again.
- On open and after every scan it also checks, read-only, what could be repaired: sessions that were already imported (title and `sessionOrigin` only), their grouping by original project (workspace fields only), and a working directory that no longer exists, which would be pointed at the directory it lives in now (workspace fields only). The last kind also proposes folding project folders that stand at one directory, removing a folder that holds no session and was never shaped by the user, and taking a folder whose directory is gone from every mounted volume out of the task list. Each is shown as a proposal and written only after you confirm it in its own dialog.

Opening the app never imports a session by itself, and it never writes to the session store without a confirmation: importing a session, each of the three repairs and both undo buttons have their own confirmation dialog.

## Requirements

- MiniMax Code 3.1.2 or later; the package declares `surface.window`.
- `python3` on `PATH`, Python 3.9 or newer, standard library only. The Node entry spawns it.
- The MiniMax Code data directory at `~/.minimax`. The importer targets that path, so a client configured with a different data directory is not supported. That directory may be a link to a directory elsewhere — a home directory that lives on another volume often is — and is resolved to the directory it stands for; a link below it, in `v2/sqlite` or in the database file, is still refused.
- The fallback workspace directory (`~/.cursor/cursor-history-index`, resolved to its real path) is needed only by a session that cannot be resolved to its original project. Opening the page, scanning and previewing never require it: an entry that would be written there is reported as an error, and every other entry is listed as usual.

## Install

Copy the whole plugin directory, including the hidden `.minimax-plugin` directory, into `<dataDir>/plugins/`, so that the manifest ends up at `<dataDir>/plugins/cursor-session-migration/.minimax-plugin/plugin.json`. Restart MiniMax Code.

From MiniMax Code 3.1.11 you can also import it: on the Plugins page choose **Create**, then **Import from a Git repository** under Mini App, and paste the URL of this plugin directory in the community repository.

## Use

Open the Mini App from the Plugins page, or ask the Agent to open “Cursor 会话迁移”. Saying “把 Cursor 会话迁进来” works too: the bundled skill `skills/migrate-cursor-session` opens the same page and leaves every choice to you.

1. Press **扫描本机 Cursor 会话**.
2. Select the sessions you want.
3. Press **将选中的会话迁入 MiniMax Code** and confirm in the dialog.

After a migration, exit MiniMax Code completely and open it again, set the working directory to the path the page showed, and open a migrated session from the task list to confirm the text is there.

### Scan directory

The directory is not hard-coded. When the page opens, the app looks for Cursor directories that contain transcripts — the default one, `.cursor/projects` in every home directory, and `.cursor/projects` under each volume's `Users` directory — and lists each one once, even when it can be reached through two volume paths. Discovery reads directory listings only; no transcript file is opened.

- Pick one in **本机找到的 Cursor 目录**, or type a path in **或者手动填入目录** and press **用这个目录扫描**. A typed path is used as is when it holds transcripts, otherwise its `projects/` subdirectory is used; a path that does not exist is reported as an error and the current directory is kept.
- **重新扫描目录** looks again, read-only.
- Only transcripts under the selected directory are read.

### How the project directory is resolved

Cursor names a project folder after the original path with `/`, `_`, `.` and spaces written as `-`, and drops every non-ASCII character: `iOS工作与学习` becomes `iOS`, `手机银行10.0` becomes `10-0` and `.obsidian_workflow` becomes `obsidian-workflow`. The plugin matches that name against the directories on disk in four passes and takes the first pass that resolves to exactly one directory:

1. Strict: every segment matches a directory.
2. Tolerant: the same, read the way Cursor writes names — non-ASCII dropped, leading and trailing separators removed, repeated separators collapsed.
3. Deepest existing parent, and only when neither pass above matched: the walk stops at the deepest continuous prefix of the original path whose directories all exist. A segment that matches no directory ends the walk, so a deleted middle directory can never lead into an unrelated sibling project that happens to share a later segment's name; the prefix is taken when it consumed at least three segments, skips at most three, and is the only directory reached with the fewest skipped segments. A project whose directory was deleted or renamed therefore lands in its deepest existing continuous parent instead of the history index.
4. The `@` references of the first user question, and only when the name resolves to nothing: `empty-window` and purely numeric folder names encode no path, and a transcript records no working directory, so the paths the user attached are the only evidence left. A referenced path that still exists is used as it is (a file resolves to the directory holding it); a path that is gone resolves to its own directory. Every reference of that question must land in the same directory — references that point at several directories, or at none that can be found, leave the session where it is. Only the first user message is read, and a referenced path is only tested for existence.

A path that no longer exists on this machine but is held by more than one mounted volume is an error, not a guess: it is never replaced by a parent directory or by the history index. Such a transcript is listed in `scan`'s `errors` and shows as `incompatible` in the preview, and it can be imported only after one of the same-named directories is gone (an unmounted volume, for example). A path that exists as written is never ambiguous.

When a project folder already stands at the directory a session resolves to, the regroup writes the session into that folder, spelled the way the folder is spelled, instead of creating a second folder at the same directory under the resolved path: the path repair would fold such a pair back at once, and the two steps would keep rewriting the same rows. A project folder that is hidden is never chosen as the receiver for a visible session, and a session whose visibility would change keeps its place; what was skipped is listed in `regroup`'s `skipped` and `skipExamples`. A folder that still carries the app's sidebar-removal mark but is shown again is an ordinary visible folder.

The app rewrites `extra_data_json` when a session is continued, which drops the `importedFrom` the importer recorded, so such a session becomes invisible to the regroup. A session still sitting in the history index whose first user message is identical to the first user message of exactly one transcript that no session claims is treated as imported from that transcript again.

### Repairing a working directory that no longer exists, and folding duplicate folders

When the machine changes — the home directory moves to another volume, a volume is mounted under another name, or a link that used to resolve no longer does — a working directory can stop existing, and the task list then shows its project folder as deleted or moved. On open and after every scan the app looks for such paths and lists what it would do; **应用路径修复** opens a dialog that shows the proposal, and nothing is written until you confirm it.

- Only an absolute path that does not exist on this machine is considered. The same path is tried under every mounted volume (`/Volumes/<volume>` + the path), and only when exactly one volume holds that directory are the session's `workspace_dir`, `project_workspace_dir` and `record_json.workspaceDir` and the project row's `workspace_dir` rewritten to it.
- A directory that can be reached through two volume paths — a system volume and its data volume — counts once, because the directory itself is compared, not the path string.
- A path that still exists is never rewritten. A session row with no equivalent on this machine, or with more than one, is left alone and listed on the page; the folder it sits in is handled by the last two bullets below.
- A row is moved only when every directory it points at resolves; a half-moved row would disagree with itself.
- A project row is not rewritten when another project folder already stands at the target directory; the sessions are moved and the conflicting row is reported.
- Project folders that stand at one and the same directory — a system volume and its data volume reach it through two paths — are folded into one: every session at that directory is rewritten to the path that is kept (a folder the user shaped wins, otherwise the shortest path), and a folder that then holds no session and was never shaped by the user (pinned, hidden, renamed, reordered, listed or given extra data) is removed. Folders that merely share a name but stand at different directories are not folded. The confirmation dialog lists the folders that would be removed. A hidden folder is never the receiver, a fold that would move a visible session into or out of a hidden folder is skipped as a whole and listed in `skippedFolds`, and a session whose visibility would change is left where it is and listed in `sessionConflicts`.
- After that, a project folder the task list still shows although its directory exists on no mounted volume is taken out of the task list the way the app itself takes one out: `hidden=1` with a `sidebarRemoval` mark in `extra_data_json`. Its sessions stay. A folder under `/Volumes/<volume>` while that volume is not mounted, a pinned folder, and a folder whose `extra_data_json` is not a JSON object are left alone and reported. A folder whose directory exists under more than one volume is taken out as well, and the page says how many.
- No session row is deleted and no message is changed. Beyond testing whether a directory exists, no file is opened.
- Only a run that actually changed something keeps a rollback journal; **撤销上次路径修复**, which asks for a confirmation as well, puts the sessions and project folders back, restores a removed folder and shows again a folder that was taken out of the task list.
- When the saved scan directory no longer exists, the title repair and the regroup check are skipped and say so, instead of running against another directory and moving sessions nobody asked to move. Picking a directory again restarts them.
- The task list stops showing the folder as deleted after MiniMax Code is exited completely and opened again.

### Undo

**撤销本次导入** in the confirmation dialog removes exactly what one report added. It refuses when a session was used after the import; the button then turns into **仍然撤销**, which forces the undo. A project folder the import created is kept, and reported, when you pinned, renamed, reordered, added it to the sidebar or otherwise shaped it afterwards. **撤销上次分组** puts regrouped sessions back into their previous directories, and **撤销上次路径修复** puts relocated sessions and project folders back, restores a removed project folder and shows again a folder that was taken out of the task list; each is offered only after a run that actually changed something, and each asks for a confirmation of its own before it writes. An undo never hides sessions that joined later: when it would put back the hidden state of a project folder whose visibility an import restored, and that folder now holds sessions from another import or from you, the folder keeps its current visibility and the reason is listed in `warnings`. Restoring a path repair keeps later data safe as well: a project folder that now holds sessions outside that run stays at its current path and the sessions that must go back are linked to a project folder standing at the old directory (`retainedProjects`), and a removed folder whose directory the app has since recreated is not rebuilt over the app's row (`skippedRemovedProjects`).

## Tested environment

- MiniMax Code 3.1.26 (build 3.1.26.244), arm64: the first runs below on macOS 15.8.4, the later ones on macOS 27.2.1.
- `python3` on `PATH`, Python 3.9 or newer.
- Exercised with this build on a machine with 40 Cursor projects and 741 transcripts, served against a temporary copy of the session store whose data directory was a link to another directory and whose sessions had already been imported from Cursor by an earlier build of the importer: directory discovery, scanning, and the three checks on open and after the scan. The copy was unchanged afterwards — a hash over every row of the session and project tables was the same before and after — and the only console entry was a missing favicon. The data directory itself is accepted as a link; a link in `v2/sqlite`, a link at the database file, a missing directory and a link to a file are still refused.
- Exercised with this build on that copy: with the imported sessions planted back in the history index, the regroup dialog was confirmed and 720 sessions were moved into 17 project directories, no project folder was created, and the path repair then proposed no session to rewrite and no folder to fold; the regroup check proposed nothing on a second run. **撤销上次分组** after its own confirmation put the 720 sessions back, and the hash was the same as before the run.
- Exercised with this build on that copy: one duplicate project folder was planted at the resolved path of a directory that already had a folder, and the 106 sessions of that directory were written to the resolved path. The path repair proposed one fold and 106 sessions to rewrite; it was confirmed, the 106 sessions were rewritten to the path that was kept and 16 folders left without any session were removed, and **撤销上次路径修复** after its own confirmation restored all of it — the hash was the same as before the run. The regroup was then confirmed: it moved the 720 sessions into the folders that already stood at their directories, created no folder, and left the path repair no session to rewrite; after that run both checks proposed nothing and the three workspace fields of every imported row agreed.
- On the machine's own session store, read-only: the three checks on open now run, and the regroup check reports nothing to regroup where the previous build proposed 720 sessions into 17 directories.
- Exercised with the previous build on the same machine, against a temporary copy of the session store: the path repair dialog was opened and cancelled, and nothing was written; it was then confirmed, one empty project folder was removed and one folder whose directory exists on no mounted volume was taken out of the task list, and **撤销上次路径修复** after its own confirmation restored both. The hash was the same as before the run. The proposal listed the folder to remove, the folder to take out and the folder that is kept because it is pinned.
- Exercised with the previous build on the same copy: the regroup dialog was confirmed and 720 already imported sessions were moved into 17 project directories; **撤销上次分组** after its own confirmation put the 720 sessions back and removed the 17 folders that run had created, and the hash was the same as before the run.
- Not exercised with this build: a repair that changes a title or a `sessionOrigin`; no session on the test machine needed one, so that dialog was only seen in its empty state.
- Exercised with the previous build: a machine whose home directory had moved to another volume, where 186 of 743 sessions and 6 project folders pointed at directories that no longer exist. 184 sessions and 4 project folders were rewritten to the directory they live in now; the 2 sessions and 2 project folders still pointing at a missing directory are temporary directories with no equivalent on that machine. No row was deleted by that run.
- Exercised with the previous build on the same machine after that run: 14 groups of project folders standing at one and the same directory were folded, 9 sessions were rewritten to the path that was kept, and 14 folders left without any session were removed. The two folders under the temporary directories had already been taken out of the task list by hand (`hidden=1`), and a folder that is already hidden is left alone. A later automatic run on that machine changed nothing and kept the previous rollback journals.
- Exercised with the previous build on a temporary copy of the session store, never on the live one: nine kinds of stale folder (plain, under an unmounted volume, pinned, unreadable extra data, already hidden, conflicting with a folder at the target, conflicting and renamed, empty, and a directory that exists on two volumes) were run through apply and then restore. 19 checks passed; the one that failed was a wrong expectation in the test itself, because the three folders that are kept are still shown as stale. Removed folders, hidden folders and sessions came back field for field.
- Not exercised with this build: a fresh migration (`apply`) and `undo`. The rollback of a regroup and of a path repair was exercised only on a temporary copy of the session store, never on the live one.
- Exercised with an earlier build: the automatic regroup on the same machine, where 317 imported sessions sat in the history index. 304 of them moved into their project directories — 25 into a path Cursor had encoded lossily, 58 past an intermediate directory that no longer exists, 221 into their deepest existing parent — 13 stayed, and the three workspace fields of every imported row still agree.
- Exercised with the previous build: the same machine after that run, where 13 sessions were left in the history index. 10 of them moved — 9 into the directory the first user question's `@` references point at (8 into a directory whose files had since been deleted, 1 into a directory that still exists) and 1 whose `importedFrom` the app had dropped when the session was continued, recognised again through its first user message — 3 stayed, no row was deleted, and the three workspace fields of every row still agree.

- Exercised with this build's `miniapp/python` scripts on a throwaway copy of the session store, never on the live one: `scan` (741 transcripts: 664 `new`, 72 `duplicate`, 5 `empty`, no errors), `plan`, `apply` (four real sessions) and `undo`; the hash over every row of the session and project tables and the history file list was the same before and after. The read-only `repair`, `regroup` and `relocate` previews ran on the same copy and left it unchanged.
- Not exercised with this build: the Mini App page itself. Its Node and client files are unchanged by this release; the Python scripts behind it were exercised on a throwaway copy as described above.
- The package ships regression tests (standard-library `unittest`, five files and 38 cases, about fifteen seconds), run with `python3 -B tests/<file>` from the plugin directory. `test_interrupted_apply.py` (12 cases) covers an import interrupted before and after its batch commits, resuming it with the same report, what `undo` may remove, a preview that no longer matches the plan, reuse of a project folder on the same directory, and search-index maintenance. `test_source_paths.py` (6) covers a path held by several volumes being an error instead of a parent or index fallback, and the fallback staying on a continuous prefix. `test_relocate_visibility.py` (12) covers a hidden folder never becoming the receiver, a restore that does not break the ownership of later sessions, and a restore after the app recreated a removed folder. `test_apply_recovery.py` (5) covers a batch that fails after committing not being split, an uncommitted batch being quarantined and imported again, a preview that never completed being refused, and the interrupt hint telling `plan` from `apply`. `test_undo_projects.py` (3) covers an undo that does not hide sessions added later. Each case builds its own throwaway data directory and transcripts under the system temp directory and removes them afterwards; nothing outside that directory is read or written. They skip themselves on Windows.
- Not exercised on Windows: the Windows path rules (drive letters, UNC paths, verbatim device paths, and moving a directory onto another drive) were written from string rules only and were never run on Windows.

## Data & access

Files read

- Cursor transcripts under the selected scan directory: `*/agent-transcripts/**/*.jsonl`. Nothing else under the Cursor directories is opened, apart from the directory listings used for discovery (`$HOME/.cursor/projects`, `/Users/*/.cursor/projects`, `/Volumes/*/Users/*/.cursor/projects`). Nothing under the Cursor directories is written.
- Directory listings along the paths a project folder name may encode, an existence check on the paths a transcript's first user question references, and an existence check on a stored working directory under each mounted volume, and an existence check on `/Volumes/<volume>` for a folder whose directory is gone. No file inside a project is opened.
- MiniMax Code's own session store: `<dataDir>/v2/sqlite/runtime-state.sqlite`, and `<dataDir>/v2/sessions/…/messages.jsonl` for sessions that were already imported.

Files written

Nothing in the session store is written when the page opens or when a scan runs; every write below happens only after a confirmation dialog.

- `<dataDir>/v2/sqlite/runtime-state.sqlite`: new session and message rows for a migration, plus that session's row in the session search index (`local_runtime_session_fts_keys` and `local_runtime_sessions_fts`); for already imported sessions only the title and `sessionOrigin` (repair), or `workspace_dir`, `project_workspace_dir` and `record_json.workspaceDir` (regroup and path repair), plus `workspace_dir` of a project row (path repair), and, in the same transaction, that session's search-index row rewritten from the session row as it is now. Path repair also deletes a project row that holds no session and was never shaped by the user, and writes `hidden=1` with a `sidebarRemoval` mark in `extra_data_json` for a project row whose directory exists on no mounted volume. Repair, regroup and path repair never delete a session row and never change a message; only an explicit undo removes the rows one migration added.
- `<dataDir>/v2/sessions/<date>/<time>-session_<id>/`: one new history directory per migrated session, holding `messages.jsonl` and a `cursor-migration.json` provenance file. Directories are created with mode 0700 and files with mode 0600.
- `<dataDir>/cursor-migration/<run>/`: undo journals, one per batch, holding the before-images a later undo needs.
- `<dataDir>/zcode-migration/recovered-<random>/`: a history directory that can be proven to belong to an uncommitted import attempt, moved aside (never deleted) before that session is imported again.
- `<dataDir>/zcode-migration/writer.lock`: the lock that serialises writers.
- The plugin's own `context.dataDir`: `state.json`, the preview reports under `reports/`, the rollback journals of the last regroup and of the last path repair, and `reports/relocate-last.json`, which holds the full answer of the last path repair check or run, including why a run failed.

There is no supported Host API for the session store, so this app reads and writes those files directly and depends on an internal layout that is not part of the public contract. It locates the data directory through `--data-dir`, which defaults to `~/.minimax`; a data directory that is itself a link is resolved to the directory it stands for.

Network hosts: none.

Spawned processes: `python3 -B <plugin>/miniapp/python/import_cursor.py <dirs|scan|plan|apply|undo|repair|regroup|relocate> …`, always with a fixed argument array and never through a shell. The scan directory and the transcript paths you select are passed as separate arguments.

Agent turns: none. Conversations read through Host APIs: none — the app declares no `permissions` and reads Cursor transcripts from disk instead. Tools and Connectors called: none. Microphone, camera and notifications: none. Host navigation read: no.

File extensions handled: `.jsonl` (Cursor transcripts). No `fileHandlers` are declared.

State: the plugin keeps its own state in `context.dataDir`; migrated sessions live in MiniMax Code's session store as described above.

## License

MIT, see [LICENSE](LICENSE). `miniapp/python/deepseek_core.py` and `miniapp/python/deepseek_undo.py` are adapted from `plugins/danielwalnut/deepseek-chat-migration` in the MiniMax Code community repository (MIT); its notice is kept in [LICENSE-deepseek-chat-migration.txt](LICENSE-deepseek-chat-migration.txt).
