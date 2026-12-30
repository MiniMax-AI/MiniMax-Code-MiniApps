# Skydive Computer Use (`skydive-cu-miniapp`)

English | [简体中文](README.zh-CN.md)

A macOS console for the Skydive floating capsule and its independent AI cursor. The first screen
stays compact: status cards (floating overlay, native helper, system permissions), capsule
controls, and the in-page AI chat (a project list on the left to create, switch and auto-save
multiple projects, a model and thinking effort per project, streaming replies, stop, tool-approval
and questionnaire cards, open in the Host side panel). Secondary items live in one collapsed
"更多" (More) section at the bottom: preset instructions, a draft instruction to append to the
Host chat composer, recent actions, state details (shortcut `⌥⌘S`, last AI cursor action,
frontmost app), and the version/footer note. Inside the Mini App page there is also instant
voice input (offered only in this Mini App; the companion plugin in ordinary chats never
activates it), a blue glow that pulses around the notch whenever the AI is operating the computer
while the Mini App runs, and a session button on the right side of the top capsule that switches
the bubbles below to another session that has used this plugin (typing and voice still go to the
frontmost MiniMax Code window). The interface is in Chinese.

## What you can do

- **Status cards**: floating capsule state (expanded / collapsed / not running), native helper
  version, and Accessibility and Screen Recording permission state. The last AI cursor action and
  the current frontmost application are under "更多" → "状态详情".
- **Capsule controls**: start the overlay when it is not running, collapse it to the small top
  orb or expand it again, restart the overlay process, and read the result of each action in the
  page and in the recent-actions table.
- **AI cursor test**: briefly shows the blue AI cursor and click ripple once at the center of the
  main display without moving your own mouse pointer.
- **Instant voice input (Mini App only)**: the "语音" button to the right of the composer starts
  dictation; recognized text fills the composer live (kept after any existing draft, separated by
  a space) and the final text stays in the composer for editing or sending without being sent
  automatically. Clicking "停止语音" again or saying a stop word ("停止语音", "取消", "stop" and
  similar) cancels and restores the saved draft; switching project or sending cancels it too. On
  first use it asks for Speech Recognition and Microphone permission (System Settings → Privacy &
  Security → Speech Recognition / Microphone → "Skydive 语音"). Ordinary chats with the
  companion plugin never show or start this voice input.
- **Notch halo**: while the Mini App is running and the AI is operating the computer (AI cursor
  move/click, a target-window change, or a tool call starting in the page), a blue ring pulses
  around the notch (top center on notch-less displays), fades about 1.7 s after the last action,
  hides while the screen is locked, and exits when the Mini App server stops. It is active only
  while this Mini App runs; ordinary chats do not install or start it.
- **Capsule session picker**: the conversation-icon button on the right side of the capsule
  (its tooltip shows what is followed; it turns blue for a manually chosen session) opens a native
  menu with "跟随最新会话" first, then sessions that have used skydive-cu tools sorted by recent
  activity with their titles and a check mark on the current item. The helper builds the list from
  a read-only query of `~/.minimax/v2/sqlite/runtime-state.sqlite`, counting only assistant tool
  calls that actually invoked skydive-cu (`mcp__skydive-cu__cu_*`,
  `tools.mcp__skydive_cu__cu_*` or the `skydive-cu:skydive-cu` skill); plain mentions in chat
  text do not count. Choosing a session switches the bubbles below the capsule to that session and
  keeps following it; "跟随最新会话" returns to following the newest session. The composer and
  microphone still send only to the frontmost MiniMax Code window. The choice is stored in the
  shared cache file `chat.follow` and survives an overlay restart; if the chosen transcript
  disappears it falls back to following the newest session.
- **AI chat**: write a message and send it with Enter (Shift+Enter for a new line), then read the
  Agent's reply as it streams; preset instructions under "更多" → "常用指令" fill the composer and
  close "更多". Stop a running turn, open the current
  conversation in the Host side panel, and answer the Agent's tool-approval and questionnaire
  cards in the page: allow once / deny, single or multiple choice with free-text "other", and
  Plan review Markdown. Create and switch between multiple projects (up to 20): each project
  keeps its own session id, history (up to the last 80 user, assistant and tool-name entries),
  title (default "新项目", auto-named from the first message after the first send) and model /
  thinking-effort choice. A "项目" list on the left side of the card shows every project with its
  title and current model summary, highlights the current one, and switches on click (disabled
  while a turn runs); the "新项目" button at the top of the list creates and switches to a new
  project, and the list scrolls when it is long. On the right, the "模型" dropdown offers
  "默认（跟随当前对话）" or any model the Host offers; when the chosen model supports thinking
  effort, a "思考" dropdown appears (低 / 中 / 高 / 很高 / 最高 / 默认 / 关闭思考). Projects, model choices and
  history are saved in `dataDir/projects.json` (the first start migrates a conversation from the
  old `dataDir/chat.json` into one project); pending approval and question cards are temporary
  and are not restored after a reload. The composer draft is kept in `localStorage`.
- **More ("更多")**: one collapsible section at the bottom of the page, closed on load, holding
  "常用指令" (the three preset instructions), "填入主对话", "最近操作", "状态详情" (the `⌥⌘S`
  shortcut, the last AI cursor action and the current frontmost application) and the version/footer
  note ("v2.8.0 · 轻应用控制台"). A status line only takes space when it has something to say.
- **Send to main chat** (under "更多"): edit an instruction, then click "填入对话输入框". MiniMax
  Code shows its own confirmation dialog and only appends the text to the chat draft after you
  confirm; it never sends the message. The draft is saved locally and restored after a reload.
- **Recent actions** (under "更多"): the last 20 capsule and cursor operations with time, label
  and result.

## Install

Requires MiniMax Code 3.1.20 or later on macOS, plus Xcode Command Line Tools (`swiftc`) to
compile the bundled Swift helper on first use.

To install it, copy this directory (including the hidden `.minimax-plugin/`) into the MiniMax
Code plugins directory as `skydive-cu-miniapp/` (`~/.minimax/plugins/skydive-cu-miniapp/` by
default), restart MiniMax Code, then open "Skydive 电脑操作" from the Mini App entry or ask the
Agent to open it. The companion `skydive-cu` plugin is not required: this package compiles and
reuses the same cached helper on its own. The AI chat runs its turns in the Mini App's own hidden
sessions with the Agent of the chat this Mini App is open in (or the primary Agent outside a chat);
each project can choose its own model and thinking effort in the page, and follows the current
chat by default.

## Tested environment

- MiniMax Code 3.1.30 on macOS 27.2.1 (arm64), Swift 6.4.4. Installed through the Host
  `miniapp publish` flow, opened in the side panel, and exercised in the in-app Browser
  (549 × 754 viewport for interactions; a fresh 1280 × 720 render was captured when the page opened
  outside the panel).
- v2.8.0 exercised: after publish the bundled `cu.swift` compiled to a new helper
  (`cu-153fcf2337b8`; after the `chat --status.session` fix the final source compiled to `cu-2d0906df710c`); after starting `chat --daemon` from that helper, a desktop screenshot showed
  the new conversation-icon button on the right side of the capsule; clicking it opened a native
  menu with "跟随最新会话" first (checked) and, below a separator, the 11 sessions that had used
  skydive-cu (the current session "开发类似 skydive 的 computer use 插件", 搜集 GitHub 论文阅读项目,
  开题报告 Zotero 引用替换, 安装 LibreOffice 并配置 Zotero 插件, 安装 Zotero 并配置 Word 插件,
  开题报告文笔润色, 美化 MiniMax 用量监测插件并发布, 科技写作课科研计划书初稿,
  寻找开源线上客厅远程共玩工具 Piik, 开题报告初稿（按师兄结构）, 用 skydive 启动 Steam 试玩小丑牌),
  ordered like the local session update times; clicking "开题报告 Zotero 引用替换" wrote its
  `messages.jsonl` path to `chat.follow` and turned the button blue, but no bubbles appeared (the
  capsule stayed at its pill-only height and the process sat at about 99.8% CPU for roughly a
  minute); after fixing `chatInitialLoad` and restarting the helper, the same selection loaded
  its bubbles and reopening the menu showed the check mark on that item; choosing "开题报告初稿（按师兄结构）" and the 376 MB
  "用 skydive 启动 Steam 试玩小丑牌" session each switched and showed their last bubbles within
  about 1 second; clicking "跟随最新会话" removed `chat.follow`, cleared the bubbles (the capsule
  returned to its pill-only height) and restored the dark icon; after terminating and restarting
  the helper it still followed "开题报告 Zotero 引用替换" from `chat.follow` and loaded its bubbles.
  Verification found that the existing `chatInitialLoad` re-decoded a growing buffer for every
  512 KB block when loading a 33 MB session, blocking the main thread for about a minute with no
  bubbles; it now reads the last 8 MB once and parses from the end, after which loading that 33 MB
  session on restart and switching to the 376 MB session were immediate; `chat --status` now also
  returns a `follow` field (empty means follow newest) and, after a follow-up fix, reports the
  followed transcript in `session` instead of the newest one; with the final source hash
  `cu-2d0906df710c` republished and the overlay restarted from the page's restart button, choosing
  "开题报告文笔润色" returned that transcript in both `session` and `follow` with its bubbles
  shown, and choosing "跟随最新会话" made `follow` empty and restored the newest transcript in
  `session`. The same picker and tail-read fix were
  applied to the installed companion plugin's `~/.minimax/plugins/skydive-cu/native/cu.swift`
  (`swiftc -O` succeeds and its output includes the `follow` field); the companion plugin server
  does not reload its source, so its new helper will compile when that server next starts, and an
  overlay started independently by the companion plugin was not observed on screen yet.
- v2.7.0 exercised: after publish the bundled `cu.swift` compiled to a new helper
  (`cu-bb507a34b315`); the loaded page showed "v2.7.0 · 轻应用控制台", the "语音" button to the
  right of the composer (enabled once the page loaded, `aria-pressed="false"`), and `GET
  /api/voice` returned `{ ok: true, active: false }` with no warn/error console messages and no
  failed requests; after filling the draft "测试草稿" and clicking "语音" the page entered the
  "停止语音" state with the hint "请在系统弹窗中允许语音识别和麦克风。"; on the unlocked screen
  macOS showed the Speech Recognition and then the Microphone permission prompts for
  "SkydiveVoice", and after allowing both the session started listening ("正在听… 说完自动填入",
  button "停止语音", `aria-pressed="true"`); the cached `SkydiveVoice.app` had been signed before
  its Info.plist was written (`codesign --verify` reported invalid Info.plist), so macOS refused
  the request without a prompt; `buildVoiceApp` now verifies the bundle signature and re-signs
  (ad-hoc) whenever the plist changes or the signature is invalid; writing recognition events
  into the voice events file while listening made the composer update live from "测试草稿" to
  "测试草稿 你好世界", and a `final` event left
  "测试草稿 你好世界，测试完成。" in the composer with the button back to "语音"
  (`aria-pressed="false"`), the feedback cleared and send enabled; partial events "临时内容" then
  "停止语音" cancelled the session by stop word and restored the draft saved before it, and the
  voice process exited; an idle session cancelled itself after about 9 s (`cancelled no_speech`)
  and restored the draft; playing Chinese speech with `say` through the speakers was not picked
  up (real microphone speech is not verified); the backend `POST /api/activity { hold: 8 }`
  returned `{ ok: true }` and wrote `ai-activity.json`, on the unlocked screen the blue rounded
  ring was visible around the notch in a desktop screenshot (a real `cu` tool click writing
  `agent-cursor.json` also lit it), and after the hold expired the halo faded and the window was
  off screen (`NO_WINDOWS_ONSCREEN`); the halo daemon exited and removed `halo.pid` after
  `miniapp stop` and came back after the next `publish`; the test draft was cleared and the page
  returned to its clean initial state.
- v2.6.0 exercised: the first screen showed only the title, the "展开小窗" button, the three
  status cards (label and value), the capsule-control card and the "和 AI 对话" card (project list,
  model/effort dropdowns, feed, composer) plus the collapsed "更多" summary; the version
  "v2.6.0 · 轻应用控制台", the three preset instruction buttons, the "填入主对话" card, the
  "最近操作" table, the state details (shortcut "快捷键 ⌥⌘S · 恒置顶", last AI cursor action,
  frontmost app) and the footer note were all inside the closed `#morePanel` `<details>`; the
  default capsule hint and the composer hint were gone (`#capsuleFeedback` and `#chatFeedback`
  had no text and took zero height); at 549 × 754 the "更多" summary toggled the panel open with
  Enter and closed it with Space while keeping keyboard focus, and a click opened it again; inside
  it, clicking the first preset instruction filled the composer with "看看我的屏幕上现在是什么",
  closed "更多" and moved focus to the textarea; choosing M4 and then effort "低" updated the
  project row to "M4 · 低" with no feedback text, and the choice survived a reload; clicking
  "新项目" added "新项目 2" (focus in the composer, no feedback text), and clicking the "M4 · 低"
  row switched back with focus on that row and restored M4 / 低; sending "只回复两个字：好的。
  不要调用任何工具，也不要操作电脑。" in that project showed the stop button and disabled both
  project rows and "新项目" while running, returned "好的", auto-named the row from the prompt and
  left the feedback empty; there was no horizontal overflow at 549 × 754 (`scrollWidth` 549); the
  clean first screen after a fresh `publish` rendered at 1280 × 720 with the three status cards in
  one row, the two-column chat card and no overflow (one "新项目" / "默认模型" row, empty feed
  "还没有对话"); test project data was removed afterwards so the page starts clean.
- v2.5.0 exercised (features kept): the first screen reported version v2.5.0; the "项目" list on the left of the
  "和 AI 对话" card showed one highlighted "新项目" row with the summary "默认模型", and only the
  "模型" and "思考" dropdowns on the right; choosing M4 and "中" for project 1 changed the row
  summary to "M4 · 中" and saved it to `projects.json`; clicking "新项目" added and highlighted
  "新项目 2" (summary "默认模型", the old row keeping "M4 · 中"); choosing M3.1-Flash and "高" for
  project 2 changed its summary to "M3.1-Flash · 高"; clicking the list rows switched between the
  two projects, keeping the highlighted row, the model/effort controls (M4 · 中 / M3.1-Flash · 高)
  and focus in sync; sending "只回复两个字：好的。不要调用任何工具，也不要操作电脑。" in
  project 2 streamed the reply "好的", renamed the row to the first 24 characters of the prompt
  plus an ellipsis, and saved the session and 2 messages to `projects.json`; while the turn ran
  (stop button visible) the project rows and the "新项目" button were disabled, then re-enabled;
  the follow-up "只回复一个字：好。不要调用任何工具，也不要操作电脑。" in the same session
  returned "好" with the same session id and 4 messages; after a reload the two list rows, the
  active project, the model/effort choices and the messages were restored, and clicking between
  rows kept each project's conversation, model summary and "在侧栏打开" state separate; at
  549 × 754 the list was 168 px wide and the main column 303 px with no horizontal page overflow;
  the two-column layout also rendered correctly at 1280 × 720.
- v2.4.0 exercised (features kept): the first screen reported version v2.4.0; the project dropdown held one
  default "新项目" and `dataDir/projects.json` was created; the model dropdown listed
  "默认（跟随当前对话）" plus the 11 models returned by the Host; choosing M4 for the project made
  the "思考" dropdown appear (低 / 中 / 高 / 很高 / 最高 / 默认 / 关闭思考), and choosing "中"
  updated the feedback (that success line was removed in v2.6.0) and saved `{ providerId: "minimax", modelId: "MiniMax-M4", variant:
  "thinking", thinking: { effort: "medium" } }` for the project in `projects.json`; clicking
  "新项目" created and switched to "新项目 2" (empty feed, model back to default, effort dropdown
  hidden); choosing M3.1-Flash and "高" for the new project and sending the harmless prompt
  "只回复两个字：好的。不要调用任何工具，也不要操作电脑。" streamed the reply "好的", auto-named
  the project from the first 24 characters of the prompt plus an ellipsis in the dropdown, and
  saved the session id, model and 2 messages to `projects.json`; switching back to the first
  project showed an empty feed with M4 · 中, and switching again restored the original messages
  with M3.1-Flash · 高; after a reload both projects, the active project, the model/effort choices
  and the messages were restored; changing effort to "低" in project 2 and asking the follow-up
  "上次你回复了哪两个字？只回答那两个字，不要调用工具。" in the same session returned "好的"
  with the same session id and 4 messages; sending a short prompt in project 1 with M4 · 中
  returned "可以" and created a separate session id while project 2 kept its own records and
  settings; at 549 px the "项目 / 模型 / 思考" dropdowns fit in one row with no horizontal overflow.
- v2.3.0 exercised (features kept since then): chat draft saved across a reload; preset chip
  filling the composer; a real Agent turn that streamed and ended with the reply "你好" (the stop
  button was visible and enabled, send and the new-project button disabled during the run); a
  follow-up turn in the same session that remembered the earlier reply; a Markdown reply rendered
  as a heading, list and inline code with raw `<img onerror>` text escaped as plain text (no
  `img` or `script` element created, no dialog or console error); stopping a long reply while it
  streamed (partial text kept with the note "已停止" and feedback "已停止。"); a real `ask_user`
  questionnaire rendered as a single-choice card, its required validation when submitted empty,
  the mutual exclusion between a radio option and "other" text, and the answered summary followed
  by the Agent reply "甲"; two chained questionnaires (single choice "红", then multiple choice
  "苹果" plus "other" text "橙子") and the final Agent reply; "在侧栏打开" showing
  "已在侧栏打开对话。" with the session tab visible in the Host side panel; a reload that kept
  the 15 persisted entries while dropping the temporary question cards; the "填入对话输入框"
  Host confirmation dialog opened and cancelled ("已取消，没有填入任何内容。").
- Server smoke (`node` against the package entry with a temporary `dataDir`, all 31 checks
  passed in v2.6.0; the server now adds `/api/voice` and `/api/activity`, checked in the Browser
  against the published runtime above): `GET /api/chat` empty state; `POST /api/chat` sanitizing project titles, ids,
  session ids, models (`providerId`/`modelId`/`variant`/`thinking.effort`, extra fields
  dropped), message roles, statuses and tool names with long text truncated, de-duplicating
  project ids and fixing an invalid active id; 400 responses for the old `{ sessionId, messages }`
  body, malformed JSON, array bodies, a missing `projects` array and bodies over 4,000,000 bytes;
  persisted data reloaded by a fresh server instance; a legacy `chat.json` (with a session or
  messages) migrated once into one project, while an empty `chat.json` creates no project and is
  left in place; more than 20 projects reduced to the active one plus the 19 most recently
  updated; each project keeping only the newest 80 messages; storage over 3,000,000 characters
  trimmed from the oldest messages of the oldest project first; `/api/state` and 404 behaviour
  unchanged.
- No console messages at warn/error level and no failed, 4xx or 5xx requests were recorded during
  the Browser checks.
- Not verified: the v2.8.0 picker on an overlay started independently by the companion plugin
  server (the source was synced and compiled, but the running overlay was started by the Mini App
  helper); sending text or microphone voice from the overlay after picking a manual session (no
  message or voice was sent in this round and the send path was not changed); the menu's look in
  the light theme (the check ran in the dark theme); the tool-approval card's "允许一次" / "拒绝" buttons against a real Host
  `permission.requested` event (every tool call in the test session was allowed without a prompt,
  so only the card rendering code and the `agent.reply` call path are reviewed, not exercised
  end-to-end); questionnaire expiry and `result_unknown` recovery paths; confirming the
  composer-append dialog and checking that the text lands in the draft (only the cancel path was
  exercised); actually sending after choosing "关闭思考" (`variant: ""`); actually sending after
  switching models across providers in an existing session (continuing a session was only
  exercised with an effort change on the same model); the page notice at the 20-project limit;
  the fallback display when the model list fails to load or a saved model is unavailable (code
  review only); a first-run `swiftc` compile from an empty helper cache (v2.7.0 did compile a new
  helper from the changed `cu.swift` hash, but the cache directory was not empty); real
  microphone speech recognition for v2.7.0 (live partial fill, final retention and stop-word
  cancellation were verified by writing recognition events into the voice events file, and the
  macOS Speech Recognition and Microphone prompts were shown and allowed; playing Chinese speech
  with `say` through the speakers was not picked up, so real human speech was not verified); the
  real AI tool-call path that sends the activity beacon on `tool.started` (a `cu` tool click
  writing `agent-cursor.json` did light the halo); the v2.6.0 layout in the light theme (the
  v2.5.0 and v2.6.0 checks ran in the dark theme; the light theme reuses the same `--mcode-*`
  variables); the expanded "更多" panel and its interactions at 1280 px (the 1280 × 720 check was a
  fresh-load render; keyboard, click and chat checks ran at 549 × 754); windows wider than 1280 px;
  Intel Macs or other macOS versions.

## Data & access

- **State in `context.dataDir`**:
  - `actions.json`: the last 20 capsule and cursor operation records (`ts`, `action`, `label`,
    `ok`, `detail`), written atomically as each operation completes.
  - `projects.json`: saved projects and their AI chats — `{ activeId, projects }`. There are at
    most 20 projects, each `{ id, title, sessionId, model, createdAt, updatedAt, messages }`:
    `id` keeps safe characters only (at most 64 characters); `title` collapses whitespace and is
    truncated to 80 characters; `sessionId` is the Mini App's own session id (safe characters,
    at most 128); `model` is `null` or `{ providerId, modelId, variant?, thinking?: { effort } }`;
    `messages` holds at most the last 80 entries, each either `{ role: "user" | "assistant",
    text, status? }` (text truncated to 20,000 characters; assistant status `done`, `error`,
    `aborted` or `interrupted`) or `{ role: "tools", names }` (up to 20 tool names, 80 characters
    each). Permission and questionnaire cards are not saved. Beyond 20 projects the active one
    and the 19 most recently updated are kept; when the whole file exceeds 3,000,000 characters,
    the oldest messages of the oldest project are dropped first, then the oldest inactive
    projects. Writes are atomic (temp file + rename).
  - `chat.json`: the 2.3.x single-conversation record (`{ sessionId, messages }`). It is read
    once only when `projects.json` does not exist; if it holds a session id or messages it is
    migrated into one project in `projects.json`. The file is left in place and no longer written.
- **Shared cache outside `dataDir`** (`~/Library/Caches/mcode-skydive-cu/`): this package shares a
  cache directory with the companion `skydive-cu` plugin so both use one helper binary and one
  floating overlay. This path is application-defined, not a MiniMax Code Host API.
  - `cu-<hash>`: the compiled native helper (`swiftc -O <bundled cu.swift> -o <tmp>` on first use,
    then chmod 755 and rename).
  - `octopus-sprite.webp`: copied from `miniapp/node/assets/` for the overlay artwork.
  - `servers/<pid>`: an empty lease file created for this Node process while it runs and removed
    on exit, so the overlay stays alive while the Mini App is running.
  - `SkydiveVoice.app`: the voice bundle (bundle id `com.awsl.skydive-cu.voice`), built by this
    package when missing and reused when present; before launch its signature is checked with
    `codesign --verify --strict` and re-signed (ad-hoc) if the signature is invalid or the
    Info.plist changed; it starts only from the "语音" button and is terminated with SIGTERM on
    cancel or finish.
  - `miniapp-voice-events.jsonl`: events of the current voice session (`authorizing` /
    `listening` / `partial` / `final` / `error` / `cancelled`), read by the server while the page
    polls, removed at session end or server exit.
  - `ai-activity.json`: the page's AI tool-activity beacon (`{ ts, hold }`) used by the notch halo.
  - `halo.pid`: PID of the notch halo daemon; `cu-<hash> halo --daemon --owner <server pid>`
    starts with the Mini App server, exits when that server exits, and removes the file.
  - `chat.follow`: absolute path of the `messages.jsonl` the user chose to follow in the
    overlay; removed when "跟随最新会话" is chosen or the file no longer exists; older helpers do
    not read it.
  - Session data (read-only): the helper's `chat --daemon` opens
    `~/.minimax/v2/sqlite/runtime-state.sqlite` read-only (the title, update time and
    `history_relative_dir` from `local_runtime_sessions`, and the assistant `tool_calls`
    arguments in `local_runtime_message_rows`) to find sessions that actually invoked skydive-cu
    tools; bubble text comes from the matching session's `messages.jsonl` (the newest session, or
    the one in `chat.follow`), reading only visible user/assistant text within the last 8 MB.
    Nothing is written to the database or session files.
  - Reads `chat.pid`, `agent-cursor.json` and `agent-target.json`; writes `agent-cursor.json` when
    the AI cursor test runs. The helper writes `chat.pid`, `chat.state`, `chat.expand` /
    `chat.collapse` flags and removes its PID file when it exits. These files hold only process
    and cursor coordinates/kind/timestamp data.
- **Browser storage**: `localStorage` keys `skydive-cu.draft` (unsent "填入主对话" text) and
  `skydive-cu.chat.draft` (unsent AI chat message text); each key is removed when its field is
  empty.
- **Processes**: on first use runs `swiftc -O` to compile the bundled Swift source; runs
  `cu-<hash>` with `doctor` and `chat --status` / `chat --expand` / `chat --close`; starts a
  detached `cu-<hash> chat --daemon` overlay process that exits about 3 seconds after the last
  lease file disappears; starts a detached `cu-<hash> halo --daemon --owner <server pid>` halo
  process that exits within about 3 seconds after that server exits; launches `SkydiveVoice.app`
  in `voice` mode via `open -n` only when "语音" is clicked. Arguments are passed as arrays,
  never through a shell, and no user input is placed on a command line.
- **Native helper scope**: this Mini App invokes `doctor`, `chat ...` and `halo --daemon` (plus
  `halo --status` / `halo --stop`); the "语音" button launches the `voice` mode of the same
  bundled Swift source as `SkydiveVoice.app` only when the user clicks it, and only then asks
  for Speech Recognition and Microphone permission. It still never invokes screenshot or input
  commands and never requests camera or notification access; the capsule session picker only reads
  the local session state database and transcript files (see above).
- **Network**: none. The Node process makes no outbound requests; the page calls only its own
  same-origin routes `/console`, `/api/state`, `/api/capsule`, `/api/cursor-test`, `/api/chat`,
  `/api/voice` and `/api/activity`.
- **Agent access**: the manifest declares `permissions.agent: ["run"]`. The page uses
  `window.miniapp.agent` — `models`, `run`, `answer`, `reply`, `cancel` and `open`:
  `models()` reads the model list plus the current and default models from the Host, only to fill
  the model dropdown; `run` and `answer` may carry the model chosen for the current project
  (`providerId`, `modelId`, `variant` and `thinking.effort`) to select the session's model and
  thinking effort; the rest run turns in this Mini App's own hidden sessions, which have the
  Agent's full capabilities (files, shell, Skills and MCP servers such as `skydive-cu`); message
  text is sent to the Agent and model through the Host like a normal chat turn. The page renders
  permission and questionnaire cards itself and can show the session tab in the Host side panel
  with "在侧栏打开". It does not read or list the user's conversations, does not call `session.*`,
  does not call tools or Connectors directly, and does not use Host navigation. Inside a hidden
  session the Agent cannot control Mini Apps and `@`-mentions do not cold-start other apps.
  `window.miniapp.host.composer.append` uses the Host's own confirmation dialog to append text to
  the current chat draft; this page does not send messages through it.

## Files

```text
.minimax-plugin/plugin.json       Plugin manifest
package.json                      Mini App declaration
miniapp/miniapp.json              Payload roots, Node entry, page route, permissions, engines bound
miniapp/client/index.html         Console page served at /console
miniapp/node/server.mjs           Node entry: HTTP routes, native helper bridge, action log, project & chat store, voice session and activity beacon
miniapp/node/native/cu.swift      Bundled Swift source for the floating overlay, AI cursor and notch halo (voice mode included)
miniapp/node/assets/octopus-sprite.webp  Overlay mascot artwork
icon.png                          Plugin icon
README.md / README.zh-CN.md       Documentation
catalog.json                      Bilingual catalog metadata
LICENSE                           MIT license
```

## License

[MIT](./LICENSE)
