# MiniMax Bot

Turn MiniMax Code into an always-on team of Bots. Create your own Bots, chat with them one-on-one, and pull them into groups to work together.

## Install and open

Requires MiniMax Code 3.1.2 or later. If MiniMax Bot is already installed from the MiniMax Code plugin marketplace, keep using that copy; do not install both.

Copy this directory, including the hidden `.minimax-plugin/` directory, into the MiniMax Code plugins directory as `minimax-bot/` (`~/.minimax/plugins/minimax-bot/` by default; see the root README of this repository for details). The `tests/` directory is not needed at runtime and can be left out. Restart MiniMax Code and ask the Agent to "Open MiniMax Bot". On first launch, Chief Bot greets you and helps set up your team.

## Features

- **Long-lived Bots**: every Bot has a name, a role, instructions and its own Agent session. When its setup, the team roster or its memory changes, the next turn automatically carries the latest context.
- **Chief Bot**: created on first launch to help you build your team. Chief can create, edit and delete Bots and groups; other Bots are refused when they try to do so.
- **Group chats**: the group admin answers by default. `@Name` calls on a specific member, and a Bot that `@`-mentions another member in its reply hands the turn over. The `@` needs no space in front of it, so `请@某人` calls that member. A character that could still be part of the name keeps it open, so `@某人帮忙` calls nobody and `@设计师傅` is not 设计师, while a space or punctuation after the name calls it (`@某人 帮忙`). Members with nothing to add reply `[PASS]` and are skipped. Each member keeps a separate session per group, and groups cannot see private chats. There is no fixed reply cap by default; a group can set one in the group settings. A group can also keep a short note of what it said, which survives clearing the chat. Discussions finish naturally, or wait for more instructions after repeated handoffs without tool progress.
- **Hand-offs between Bots**: `message_bot` hands work to another Bot and immediately returns an admission receipt; the completed result returns to the source chat. `post_group` is **private chat only**: it posts to a group and returns immediately while the discussion continues according to the group's reply mode. From a private chat, Chief can post to any group without joining it; other Bots can only post to groups they belong to. During a group turn, `post_group` is disabled for everyone, including Chief and admins, for both same-group and cross-group posts. Use `@Name` in a reply to hand off within the group; start cross-group work from a private chat.
- **Background work**: when an isolated execution context is useful, a Bot calls `start_helper` to run it in the background in a fresh, separate session; the Bot's turn ends at once and you can keep chatting. The Bot simply says something like "let me look into it" without internal jargon or IDs. When the job finishes, its report comes back to the Bot as a new turn, and the Bot reviews it and passes it on in its own words (in groups too, where it can keep handing off with `@`). At most 2 background jobs run at once (one slot is always kept free for chat) and the rest queue; each Bot can have at most 4 queued or running. Running jobs are shown above the chat input and can be stopped at any time; the strip orders them by how far along they are, the ones already working first, then the ones waiting for another job, then the queued ones; when more than three jobs are listed, it keeps the first three in the open and folds the rest into one line that says how many are left, and one button below the rows opens the whole queue; tool approvals from a background job appear in its chat; jobs still running when the Mini App restarts are marked interrupted. Bots can also manage jobs with `list_helpers` / `stop_helper`. "Allow background helpers automatically" is on by default in Bot settings; when off, a Bot only does so when you explicitly ask.
- **Per-Bot model and reasoning effort**: pick a model and reasoning effort in Bot settings (only the levels the model supports are listed, and thinking can be turned off where supported; Bots that follow the default model can still set their own effort). Chief can also set them with the `model` (a model ID, `provider/model` or display name; `default` follows the default) and `effort` (`low`, `high`, `off`, ...) parameters of `create_bot` / `update_bot`. Requires a MiniMax Code version with `agent.models()` / `run({ model })`; older versions prompt you to upgrade.
- **Images and files**: `<media src="…" />` and `![](absolute path)` in a Bot reply render as images, audio/video players or file cards. Local HTML/HTM cards open an isolated preview inside the Mini App; MD/Markdown cards show a formatted reading view (plain text above 2 MiB). The owning Mini App fetches the file so a regular browser tab does not lose Host authentication and show a blank 401 page. Failed loads show an error and Retry; files above 16 MiB can be saved with the preview toolbar’s Download action. Other files still download. Local files are served through `/api/media`, limited to paths the Bot referenced in that conversation. HTML previews allow page scripts and HTTP(S) styles and display resources in an isolated sandbox, without access to Bot storage, fetch API requests or form submissions. Other local files referenced by HTML are not exposed; embed those resources in the document. Remote links follow the destination server response.
- **Attachments**: attach files to your message; the Bot receives their local paths.
- **Memory**: one memory per Bot plus one shared by the team, holding only your explicit long-term needs, preferences and confirmed decisions. Research notes, prices, candidate lists and tentative recommendations stay in the conversation or in documents. Each scope stores up to 100,000 characters and 1,000 entries (1,200 characters per entry). Each turn, Bot and team entries share a 6,000-character context budget, chosen by pinned status, relevance to the current input and recency; entries not selected stay on disk. Suspected keys, passwords and ID numbers are refused, and every change is recorded in a journal. `remember` updates a topic by a stable `key` or `replace_id` with revision checks, so a stale write never overwrites newer memory; `recall` searches with pagination.
- **Scheduled tasks**: daily at a set time, at an interval, or once in N minutes, posted to the chosen Bot's private chat (only while the Mini App service is running). Create them in settings, or ask a Bot to schedule them: tasks created through `create_schedule` / `list_schedules` / `delete_schedule` show up in settings and in Bot details, and do not go into MiniMax Code's global scheduled tasks.
- **Usage**: per-Bot turns, reply length, tool calls and time spent over 24 hours / 7 / 30 / 90 days.
- **Looks**: 11 rendered looks (blue plush, bubble, pink glass, gold, jade, plush, waffle, pixel, smiley, toys, moon rock), stored in `miniapp/client/skins/`. A Bot's name and `@` mentions take the color of its look. The first Chief uses blue plush (matching the plugin icon); new Bots get the least-used look. Click "+" to import multiple pictures into a reusable local avatar library (each center-cropped to a 256 px square), or have Chief set `skin` / `avatar` with `update_bot`. Duplicate images are deduplicated, and a failed import does not stop the remaining files. Imported avatars stay available after refreshes, restarts, switching back to a built-in look or deleting a Bot.
- **Tasks**: the tasks button at the bottom of the icon bar lists running, awaiting-approval, finished and unfinished background jobs, keeping the latest 30 finished records. From there you can stop a job, open its session to handle approvals, jump to its result, or manage scheduled tasks.
- **Settings**: your avatar at the bottom of the icon bar shows the first letter of your name and opens settings (usage lives there too). Your name defaults to the system account's full name and can be changed under Settings → General → Your name.
- **Chat filters**: the icon bar switches between all chats, unread, groups and direct chats, with unread counts; your choice is remembered.
- **Language**: English and Chinese. By default it follows the operating system's preferred language (the first English or Chinese entry in `navigator.languages`; other languages fall back to English), or you can fix it under Settings → General → Language. The interface, errors, system notices, Chief's default setup, the context Bots receive and the MCP tool descriptions all switch; replies the Bots wrote and text you entered stay as they are.
- **Reactions**: react to finished Bot replies in private and group chats. The quick bar offers 👍 ❤️ 🙌 😂 😭 😮, and more emoji can be browsed by category or searched in English or Chinese. Each message holds one reaction: picking a new one replaces it, and picking the same one again removes it. Reactions are saved locally, survive refreshes and restarts, and sync to other open windows. They do not trigger a Bot reply and are not sent to the model.
- **Reply actions**: the reaction, copy, quote-reply and open-session buttons sit at the bottom-left of a reply, under its last line. A long reply therefore keeps its actions within reach at the end of the text instead of pushing them off the top of the message. The reaction indicator sits directly above that row and is painted with the app's own tag colours, so it follows the light and dark themes.
- **Working messages of one reply**: the Host records a text part for every turn a Bot takes between two tool calls, so a reply that worked for a while arrives with many parts, and the page draws one bubble per part. The bubbles keep the official shape and order, and a small gap between them tells them apart instead of letting them read as one block of text.

## 0.7.14 Text that rides into the next Bot's prompt

Text that travels from one Bot into another Bot's prompt is cleaned on the way. A reply in a group, a name, a role, a notice, an instruction, a memory entry, the report of a finished dependency and the brief of a background job are all stripped of the marks they may not forge. Two vocabularies are stripped: the protocol marks of the plugin itself, and the block tags the Host writes into its own prompts (`<system-reminder>`, `<agent-context>` and the rest of that vocabulary) — a Bot that copies one of them into its answer would otherwise hand the next Bot a text that reads like a notice the Host has just sent. The report a finished dependency brings back is cleaned the same way, so a child Bot cannot write a block of its own into the prompt of the Bot that has to check its work.

Only the tag goes — the words around it stay — and the plugin's own delivery format (`<media src="…" />`) is not touched, so a report that names a file still reaches the Bot that has to hand it over.

## 0.7.15 What the plugin refuses to guess

A value the plugin declares is now checked at the door instead of being quietly turned into another legal value. A scheduled task whose `kind` is not `daily`, `interval` or `once` is refused with the list of the values it may take — leaving `kind` out is still the default daily task — and a group whose `reply_mode` is not `admin` or `all` is refused too, without touching the setting the group already had. The usage range has to be a whole number of days from 1 to 90; a value outside it gets an error instead of an empty chart that reads like the quota had been wiped.

The MCP tools check the arguments they declare before they run. A value of the wrong JSON type is refused at the door, so a call that does not fit the schema never reaches the tool and never changes anything. For the enumerations a tool answers itself — the memory scope, the group reply mode, the schedule kind — the tool's own message is the one the model reads: it names the range and what the value would have changed, which a schema cannot. A failure that is not one of the plugin's own errors answers with a plain notice now, and the detail goes to the log instead of into the model's context.

An avatar may come from the avatar library or from an image uploaded in the page only. A path on the computer is refused, the plugin reads no file outside its own `dataDir` for one, and the refused path is not echoed back — so the field cannot be used to ask what exists on the disk.

## 0.7.17 The panel and the ledger say what happened

The usage ledger is the record of what the model really did. A turn cut off by a crash or a restart is written down as aborted, with no duration — it never reported how long it ran — and with the characters and tool calls it did make; the panel's average is taken over the turns that have a known duration, so a lost turn neither vanishes from the count nor counts as zero seconds. Every row says how many times the model was called for that turn (a retry is still one turn), and the panel adds that count when it is higher than the number of turns. A turn that ran is on the ledger even when a later step of the same turn fails to write.

The note section of the group panel reads the note's limits (6 entries and 1200 characters) from the server, so the numbers it shows are the numbers the plugin uses.

In the usage view an `aborted` row is a turn that was cut off: it counts as a turn and it shows the characters and tool calls it did make, but it has no duration, so it is left out of the average. A turn that was never metered at all is not on the ledger; the panel's turn count is the number of rows.

## 0.7.18 An unconfirmed outcome still closes its batch

An unconfirmed outcome is still never replayed, but it no longer leaves its batch open forever: the batch closes, its report says the outcome is unknown, and it is trimmed like any settled batch. Finished batches no longer pile up in the state file either: the batches that still owe something stay, the newest 30 settled ones stay, and older ones leave a small record without the reply. The reply of a batch that was trimmed is read back from the chat message that holds it, page by page, and a reply whose chat message is gone is reported as truncated instead of silently shortened. Clearing a chat therefore takes the full replies of its older tasks with it: only the trimmed window is left in the task record.

Two bounds are worth knowing. The archive keeps at most 1,000 records, so a `request_id` older than that is no longer known and its work would start again. A build older than this one does not read the archive at all, so after a downgrade an archived `request_id` can run again.

## 0.7.19 The mention rule, read by the script that writes the word

0.7.16 started to read the character in front of the `@` as a word of any script, so a letter of a script that writes with spaces (`josé@alice`) makes an address and calls nobody. This release completes that: a full-width IME writes full-width letters and digits (`ＯＫ@某人`), and Thai, Lao, Khmer and Myanmar write a word right up against the `@` as Chinese does, so those characters do not swallow the mention either.

## 0.7.20 The queue of a group is built from its member list

A group created before 0.7.8 can hold an admin that is not on its member list. Queueing that admin hands the group a speaker it then skips, so every message without an `@` went quiet: the reply was marked cancelled and nothing explained it. The queue is now built from the member list only — the admin speaks first when it is on the list, the first member takes over when it is not, and in the `all` mode only real members are queued. An `@` still beats every reply mode.

## 0.7.21 The mention sign, the admin's seat, the queued work and the clock

The mention rule of the section above left one sign out, and three more corners are fixed. A full-width keyboard writes the full-width `＠`, which is the same sign as the ASCII `@`: a mention that starts with one now reaches the member like any other (`＠某人` calls that member), and a Bot or group name may no longer carry the sign.

Only the main Bot or the operator may hand a group's admin over. A group admin who patched the member list and left themselves out used to move the admin to the first member left, while the very same change through the group's admin field was refused. Both doors now ask the same question, and the refused one says why.

A shutdown no longer throws away work that never started. Such a task stays queued and runs again after a restart, as the section on reliable delegation says; before, it was written down as `unknown`, a state that cannot be cancelled, so the work was lost. Work the Host had already taken is not replayed either: it stays `unknown`. A task the user cancelled stays cancelled, a task whose result is already there settles by that result instead of being marked `unknown`, and a turn that ended in a question stays answerable instead of being written off as unknown.

The usage ledger counts the time the model really ran. A retried turn waits between the attempts, and that wait was counted as the model's time: a turn that waited half a minute between two attempts was written down as a turn of half a minute, and the panel averaged that up. The duration is now the time the model ran and the panel's average follows it; the wait between the attempts is kept beside it in the ledger (`usage.jsonl`), not inside the duration. A turn the model never ran has no duration to report, so it is left out of the average instead of counting as zero seconds.

## 0.7.23 The hand-over carries the conclusions of the round

The hand-over between two Bots of a group carried the tail of the previous reply: the last thing one Bot said, not what the round had concluded — and a discussion concludes over several replies, not in the closing line of one of them. The hand-over now carries the conclusions of the round so far, one entry per hop and each with the Bot that said it, the way a seminar hands its conclusion to the next speaker instead of the last sentence that was said. A round with a single hop hands over exactly what it handed over before, byte for byte. The note setting does not change any of this: the hand-over reads the round itself, and a round is built whether or not the group keeps a note. The note stays what it always was, a record of the earlier rounds that lives in the standing brief of every Bot.

## 0.7.24 A file that cannot be read, and a ledger that cannot be written

- A `state.json` or a chat file that cannot be parsed no longer keeps the Mini App from starting. The unreadable file is kept as `*.corrupt-<time>` instead of being thrown away, and the store starts from the defaults: an unreadable chat starts empty, the other chats still load. The file was written with a rename, but nothing was flushed before it, so a power loss could leave an empty file behind; the bytes are flushed before the rename now, and the directory after it where the platform allows it.
- A failed ledger write no longer fails the turn that already ran. The reply keeps its outcome, a group round goes on to the next member, and a finished background job still saves its status and delivers its report. The miss goes to the log.

## 0.7.25 A failed turn that says what happened

- A turn whose Agent never started says so, says that the turn did not run, and names the next step: try again, or restart MiniMax Code. It used to say only that the Agent was temporarily unavailable, which read the same as a busy model. The server and the page carry the same sentence for it, so a chat and a stored message say the same thing in both languages.
- A failure whose cause the plugin cannot read — a Host error it has no sentence for — now has a sentence of its own: the turn did not finish and the reason was not identified. Where the Host throws that error, the text it came with stays out of the chat, so a session id or a service name is not shown to the user. A Host that reports the failure as a result keeps showing the text it sent.
- The errors the plugin raises itself keep the message they were built with, and every code it knows keeps its own sentence. No code was added or renamed, and nothing is retried differently: only the words a failed turn shows changed.

## 0.7.26 The approval claim names the Host condition it depends on

- The approval claim in **Agent turns** mixed the plugin's own behaviour with the Host's. The plugin never approves a call by itself — that part was true and stays true — but whether approval is asked for at all is decided by the Host's permission mode, and a Host that never asks for approval never shows the card. The old sentence stated the first half as if it also settled the second, so it read as a promise about an outcome the plugin does not control. It now names the Host condition, and keeps the plugin's own side: when approval is needed, the plugin never approves it by itself.

## 0.7.28 A reset that cannot be saved keeps the transcript

- **Start new chat**, deleting a Bot and deleting a group all empty the transcript and then write the state that forgets the chat. When that state write failed, the empty transcript was already on disk: the request reported a failure, the chat was still listed, and its history was gone for good.
- The state is now written first, and the in-memory session entry is dropped only after that write succeeded. A failure leaves the chat, its messages and its session cursor as they were, so the same action can simply be tried again.

## 0.7.30 A create that fails does not leave the thing behind

- Creating a Bot, a group or a scheduled task writes into the live state and then saves it. When that save failed, the new object stayed in memory: the request reported a failure while the Bot, group or task was already there, and the next unrelated save — changing a setting, any other write — published it to disk. After a restart the thing the user was told had failed was in the team.
- A failed save now puts the state back: a new object is removed and a changed schedule returns to the values still on disk, so a refusal leaves nothing for a later save to publish. This is the rule `updateBot` already followed; the three create paths now do the same.

## 0.7.31 A request the plugin already accepted is still sendable after a restart

- MiniMax Code may stop the plugin's Node process while no page is visible, and it does so without a callback. A request that was already accepted and had produced no reply used to come back as waiting for a queue that no longer existed: it stayed in the chat with no answer, the page offered no way to send it again, and the resume route refused it. The request was unreachable for good.
- The page now offers the same **Continue with follow-ups** button for it, and the resume route accepts it, so the request can be sent again. Nothing is replayed on its own: the turn may already have run tools before the process stopped, so sending it again stays the user's decision.
- A request whose reply had already started is unchanged, and a request this page has just sent never offers to resume itself.

## 0.7.32 A failed write is reported instead of taking the process down

- Two writes the plugin fires and forgets had nothing to catch their failure: the session id recorded when a turn starts, and the scheduled-task scan that runs every 30 seconds. A failed write there became an unhandled rejection, and the Host fails the whole Mini App process on one of those — so a disk that would not take a write took every running turn with it, and the scheduled task kept retrying every 30 seconds.
- Both now report the failure through the plugin log, the way the task save next to one of them already did. The turn carries on, and the scan keeps running.

## 0.7.33 Stopping a queued background task actually stops it

- The Stop button is offered for a background task that is still queued, but the request only found a run to abort once that task had started: pressed before then, it answered `stopped: false`, left the task queued, and the task started anyway. A queued task could not be stopped at all.
- Stopping before the run exists now marks the task stopped and saves that, and a task already marked stopped no longer starts a background turn.
- A task that had already started is unchanged: it is stopped by aborting its run, as before.

## 0.7.34 A retry that succeeds clears the "not delivered" line it answers

- When a turn failed, the user's message kept the failed delivery state even after the reply was retried successfully: the chat showed a reply next to an input still marked as not delivered, and the line stayed that way for good.
- A retry that reaches the Host now marks the request it answered as delivered, so the badge matches what happened. Only a line still carrying the first attempt's verdict is changed; anything a later action wrote stays as it is.

## 0.7.35 A round of passes does not hand [PASS] back as its outcome

- When a member of a group has nothing to add it replies `[PASS]` and is skipped. That turn was still kept as the round's result, so a discussion that ended on a pass reported `[PASS]` as what it produced. A group task opened from a private chat showed exactly that in its result line.
- It was worse when an earlier member had said something real: the last pass replaced the round's text with `[PASS]`, so the work that was actually done was dropped from the result and only the chat still had it.
- A pass is no longer kept as the round's result, so a round that ends on a pass keeps the last thing that was really said. The pass itself is still marked and still skipped: nothing changes about who speaks.
- A round in which every member passed still finished, so it ends as a finished round with an empty reply — not as a turn that never reached the Agent. Before this section, such a round settled its task as `cancelled`; it settles as `done` now.

## 0.7.36 A shortened task result says that it was shortened

- The report a finished task batch hands back was trimmed to 4,000 characters per task without saying so. The task record already carries a marker when it had to shorten a result itself, and the report did not consult it, so a reader had no way to tell "this is the whole answer" from "this is the first part of it".
- A result that was cut now ends with the same truncation mark the rest of the plugin uses. A result that fits is unchanged, and the full text is still read back with `get_tasks`.

## 0.7.37 An uploaded file whose name carries `..` can be attached

- An upload kept the file name as given apart from a few forbidden characters, so a name containing `..` reached the stored id. The attachment reader refuses any id with `..` in it, and the file could never be attached again — the upload looked fine and the message that tried to use it failed.
- The stored name now replaces a run of dots, and a long name is cut on a whole character so an emoji is never left half-written.
- The extension is kept apart from the rest of the name and survives that cleaning, because it decides how the file is served: `photo..png` was stored as `photo_png`, so it went out as `application/octet-stream` and the Bot received a plain file instead of an image. It is stored as `photo.png` now and stays a PNG end to end.

## 0.7.38 The page tells the user when a chat is stuck and when a job was stopped

- A turn whose outcome cannot be confirmed — the process stopped while it was running, or the Host took it and never said — leaves the request marked as unknown. Every later message of that chat waits for it, on purpose: a correction must not act on a state nobody can vouch for.
- But the way out was not reachable. The page draws its continuation button on a held message and on a request a restart left stranded; a message with an unknown outcome got no button, and the continuation route answered `busy` when the chat held nothing but that one message. So a chat with a single unknown outcome had no way out at all: the user could not confirm it, could not send it again under the same id, and every new request joined the queue behind it. Restarting did not help, because the state is on disk — and a restart in the middle of a turn is what produces it.
- A message with an unknown outcome now carries the same button, and the continuation route accepts a chat that holds nothing but such a message. Confirming it does not send that turn again: the request stays marked as unknown, and the chat goes on. The requests that were waiting behind it are sent. Once confirmed, the button is gone and the line says the later messages may go on.
- The stop button of a background job had the same trouble from the other side. It asked the Host to end the turn, but the job kept the `running` state until that turn actually came back. The Host ends a turn between its steps, so a job inside a long tool call kept reading as running for a while — and to a user pressing the button, nothing had happened at all. The only thing left to try was quitting the whole app.
- The job is marked stopped the moment the stop is asked for, so the page stops reading it as running. The turn still winds down in the background; what changes is that the page tells the truth about it. The abort still goes to the same turn, and a job that was already stopped or already finished is left alone.
- Asking to let a stuck chat go now shows on the page that it took: the message says the later messages may go on, and the button is gone. A message that arrives while that is being written goes out with it, instead of waiting for a second press of the button.
- A job that was stopped and then killed by the process still leaves its turn in the usage ledger. The row is written under the job's own id, so a job that did finish is not counted twice.
- Nothing else moves: a request with an unknown outcome is still never replayed on its own, and the order of the messages around it is unchanged.
## 0.7.39 A mark hidden behind a character outside the Basic Multilingual Plane is a mark

- The text that rides into the next Bot's prompt is cleaned of the marks a reply may not forge. The cleaning walked the text one code unit at a time, so a character that needs two units — one of the tag characters or the variation selectors in the Supplementary Multilingual Plane — was never recognised as the character that takes no space, and a mark split by one stayed a mark.
- `</minimax-bot` followed by U+E0020 and `-context>` reached the next Bot whole: the closing tag of the block the plugin writes around the context. The words around it were kept, as they are for every other spelling.
- The text is now walked by code point, so a character outside the Basic Multilingual Plane is read as the one character it is. The tag characters are named as well, because some of the slots in that block are not assigned in every Unicode version and are therefore not caught by the general categories.

## 0.7.40 A value that is not there is left out, not refused

- The reply mode of a group and the kind of a scheduled task are checked against the values the catalogue offers, so a value that is not one of them is refused instead of quietly becoming another one. A value that is not there at all was refused too, when it arrived as null: many models write an optional field they did not fill in as null, and the call failed with "reply_mode must be one of: admin, all".
- A null is now read as what it is — a field that was left out — so the default applies, the same as when the field is absent. A value that is there but is not one of the allowed ones is still refused, and so is the text "null".
## 0.7.41 A finished background job is not left reading as running

- A background job publishes its status to the page through one broadcast, and that broadcast came after the write that closed the job out. A write that fails there — no space, a read-only disk — skipped the broadcast, so the page kept the last status it had been told, which is `running`. The job is already final in memory, and it never runs again, so nothing else would ever correct the row: the spinner stayed for good, and the only thing left to do was restart.
- The status is now published before that write, and the write's failure is logged instead of ending the turn. The report that posts the job's outcome into its chat had the same shape and is fixed the same way, so a disk that fails once no longer costs the page the job's ending or the chat its note.
- What is on disk is unchanged: the write still happens before the report, and the status it writes is the same one. Only the order of that one broadcast and the handling of a failed write changed.

## 0.7.42 A Bot that is busy says what it is doing, not just that it is busy

- When another Bot is occupied, the work queues behind it. The brief said so and stopped there, so the answer a user got was a restatement of that line — 「这个 Bot 正在忙别的任务，已排队，轮到后自动发送」 — which says nothing that can be acted on, and is not what the plugin said: the plugin had no such string.
- What the brief may ask for is bounded by what the tools can do. `get_tasks` takes exactly one of `task_id` or `batch_id` and reports the work in the caller's own hands. Nothing lists the work the other Bot is busy with — `list_helpers` covers background helpers, not delegated work. A brief that says "look up what he is busy with" asks for a call that does not exist, and the model answers with the one thing it can see: the piece of work it just handed over, still queued.
- `brief.tool.tasks` and `brief.tool.message` now point at what the receipt carries: the top-level `from` is the display name of the Bot that took the work, `bot_id` is its id, and `status` is the state of that piece of work. The Bot tells the user it is queued behind that name, and stops it with `cancel_tasks` when asked. The line says plainly that `get_tasks` reports the work in its own hands and that the other Bot's batch cannot be queried, so the answer is not dressed up as more than it is.
- The rule that the task ids are not read out to the user stays, with the part that was missing: the ids are for the tools, and the state that was found is told to the user.
- `mcp.t.message_bot` carries the same instruction in both languages — the receipt names the Bot that took the work and the state of that work, report that, and stop this work if the user asks. The name is the receipt's own `from`; the wording does not carry a name of its own, because the Bot that took the work is not the same one every time.
- `brief.tool.schedule` answers the other half of the same question. A user who asks whether something is running on a timer, or why their usage keeps going, gets an answer from `list_schedules`, and `delete_schedule` stops it. The line also states the limit: only this team's scheduled tasks are in that list. A schedule the Host runs elsewhere is not in it and is not under the Bot's control — a cron attached to a session from the host side showed as zero rows in the Bot's own list while it kept spending the session's quota.
- Only the wording changed. No tool, no state and no limit moved: the same calls with the same arguments do the same things.

## 0.7.43 A delegated task cannot forge a mark in the receiving Bot's prompt

- The text of a task rides into the receiving Bot's prompt, and it is written by whichever Bot handed it over. A protocol mark in it would let the words after it read as if the plugin had written them — the same problem the dependency report had on the way back, in the other direction. Any Bot may message any other Bot, the main Bot included, so this crosses a Bot-to-Bot trust boundary.
- The marks were removed everywhere else the text of one Bot reaches another: a dependency report, a helper's report, a group's messages. The text of a task was the one path that did not. `<system-reminder>` and `<minimax-bot-context>` written by the sending Bot reached the receiving Bot whole, with the instructions between them intact.
- The text of a task is neutralised before it is admitted, so it is stored without the mark as well and a restart does not bring it back. The words around a mark are kept, the way they are for every other spelling.
- Nothing else moves: the same task with the same text is still the same task, and the same `request_id` still finds it.

## 0.7.44 A cancelled child batch closes instead of staying pending for good

- A parent task may wait for a child batch. Cancelling the parent cancels the child's tasks, but the child batch itself was left with its notification still `pending`. A pending batch counts as active, so it was never trimmed: every cancelled delegation left another live batch in the state file, and a lookup answered `pending` for work that was already over.
- The parent's dependency on the child stayed pending too, and that is a second reason the batch could never be trimmed: the parent was cancelled and would never consume it.
- Cancelling a dependency now closes the child batch through the same delivery path that marks a batch whose parent was cancelled as `posted`, and marks the dependency as consumed. The batch stops being active, the normal trim can archive it, and a lookup no longer contradicts itself.
- Forty cancelled delegations used to leave seventy live batches, forty of them stuck in `pending`; after the fix the same probe leaves thirty live batches, none stuck, and the child lookup says `posted` with `complete: true`.

## 0.7.45 A refused schedule delete leaves the schedule where it was

- Deleting a scheduled task removed it from memory before the write. If the write failed, the caller saw the failure, but the schedule was already gone from memory; the next unrelated save then wrote that absence to disk, and the task disappeared for good.
- The delete now puts back only the schedule it removed when the write fails. It does not restore the old array, so another change made while the write was in flight is kept. The state is broadcast again after the rollback, and in the single-delete case a later save or restart still finds the schedule.
- The successful path is unchanged: the schedule is removed, the write lands, and the page hears the change.
- Deletes of the same task now run one after the other rather than at the same time. A delete takes the task out of memory before it writes, so another delete arriving in that window used to be told the task was already gone — even though the earlier write was still in flight and the task would still be there if that write then failed. Each delete now waits for the delete ahead of it and then decides for itself: it deletes the task, or it reports the task as gone only once it really is.

## 0.7.46 A finished reply is not left uncertain after a restart

- A request is marked `processing` before its turn runs. If the process stops after the reply is written but before the inbox writes the delivery verdict, restart used to see the reply and mark the request `uncertain` — without looking at the reply's status. A finished reply therefore left the chat held, and every later request waited behind it.
- Restart recovery now reads the reply's own status, and it decides the same way the live path does. A reply that finished — or that only passed, which is a finished turn with nothing to add — means the request was delivered. A reply that failed after the Host had taken the turn means nobody can say whether it was answered, so it stays uncertain and the later requests wait. A reply that failed before the Host took the turn at all carries the words to send again, so the request stays the user's to send, and no reply still means it never reached the Host.
- A failure the Host vouches for is the exception: the turn certainly did not happen. Those are the codes the live path lets the chat continue after, and the recovery reads the same list. A timeout is not one of them — the turn may have run anyway — so a timed-out reply leaves the request uncertain even when it carries the words to send again.
- When one request has several replies, a reply nobody can vouch for decides: the request may not be called delivered while a turn of it is unaccounted for.
- The rules live in exported predicates, so the retry path and restart recovery cannot drift apart again.

## 0.7.10 Optional group notes

- A group can keep a note of what it said. After every round the group records the closing lines of the replies, and every Bot of the group gets that record in its standing brief.
- The note is kept with the group settings, not with the messages. It is still there after the chat was cleared (**Start new chat**), and a Bot that joins the group later reads it too, so a group that was reset does not start from nothing.
- It is prompt text: the note is written from the replies the round already produced, so it costs no extra Agent turn, no extra tool call and no memory write.
- The note is a record, not an agreement. It says what the Bots said at the end of earlier rounds, and every Bot of the group is told exactly that in the prompt.
- The note is off unless you switch it on in the group settings, and a group without a note gets exactly the prompt it got before. Only you can set it: a Bot cannot switch it on, and the record itself is written by the plugin — a Bot cannot write into it.
- The note holds the most recent rounds and stays within a small size limit. The group settings show what was recorded, and you can clear it there. Switching the note off stops the recording and stops handing the record to the Bots, but what was already recorded stays until you clear it.

## 0.7.12 The group note, again, and background jobs that count

- A recorded line keeps its Chinese text. Cutting a line to its closing part used to trim up to the first space, and Chinese has no spaces, so a Chinese entry could lose almost all of itself. The trim now only drops a half Latin word, and never more than 20 characters.
- The protocol marks are matched in any spelling: a tag with spaces, with an attribute of any length, in another case, with a dash that looks like a hyphen, or with a character that takes no space inside it is removed as well. An attribute is read as one — the characters a tag attribute is made of — so a mark's name written inside a sentence does not take the rest of the sentence with it. The text around it is left alone, and Chinese punctuation is not rewritten.
- The group settings state the limits the plugin actually uses. The panel reads them from the server instead of writing down numbers of its own.
- A background job is an Agent turn like any other, so the usage panel counts it. Before, the panel showed fewer turns than the model actually ran: the job's own turn never reached the ledger, only the turn that relayed its report back.
- The job's row carries the time it took, the tools it called and the reply it produced, and it says how the job ended: a job that failed is an error, one that was stopped or cut off is aborted.

## 0.7.13 A mention that reads like Chinese, and marks that stay out

- A mention works right after a Chinese word. The character in front of the `@` used to end the mention whenever it was a letter of any script, and Chinese has no spaces between words, so `请@某人` and `好的@某人` reached nobody. Any letter, digit, underscore or combining mark in front of the `@` ends it now, in every script that writes with spaces: `josé@alice` and `Привет@alice` reach nobody, the way `mail@alice.com` does. Chinese, Japanese and Korean write a word right against the `@`, so their characters do not swallow the mention and `请@某人` still calls that member. A name that runs into more words (`@Alicex`) still is not a mention either, and English is unchanged: `mail@alice.com` and `ok@alice` reach nobody, while `@alice`, `@alice.` and `@Alice Smith` do.
- The side after a name stays closed: a character that could still be part of the name keeps the name open. `@某人帮忙` calls nobody, while `@某人 帮忙` and `@某人，帮忙` call 某人. The same boundary is what keeps `@设计师傅` from calling 设计师. Put a space or punctuation after the name when more text follows it.
- A name, a role, a notice, an instruction or a memory entry cannot close a block of the plugin's own. Those travel into the standing brief of every Bot of the group and into the memory block, and a protocol mark in one of them used to close the block early and let the text after it read as if the plugin had written it. A reply in a group travels into the next Bot's prompt the same way, so a mark in it cannot open a block of its own there either. The marks go the way they go in a reply: out of the text, the words around them untouched.
- The brief of a background job gets the same treatment. The Bot's name and role are written into that brief's block, so a protocol mark in either of them used to close it early as well; both are now cleaned the same way before they go in.

## 0.7.11 The group note, cleaned up

- Switching the note off no longer hides what was recorded. The group settings keep showing the record and its **Clear** button while the record exists, and say that the switch is off. The record itself is kept until you clear it, so switching the note back on hands the same record to the Bots again.
- The panel shows the same list the Bots read: the cleaned and bounded entries, not whatever the state file happens to hold.
- The protocol marks are now matched case-insensitively, and the marks of the standing-context block join the list of marks a reply may not forge. A reply that ends with such a tag can no longer close the context block early.
- A recorded line is cut on a word boundary, so it no longer starts in the middle of a word.

## 0.7.9 Optional relay guardrails for groups

- A group can set a hop limit in the group settings: how many Bots may speak in one relay chain. `0` (the default) means no limit, exactly as before; the largest limit is 20.
- When the limit is reached the chain stops there. The group gets a notice saying so, and the Bot that just spoke is asked to summarise instead of calling the next one. The blocked hand-off does not run, but the wrap-up is a turn of its own: a round that reaches the limit runs `limit + 1` Agent turns, the last one being the wrap-up.
- The limit counts every Bot that speaks in the round. In a group where every member replies (`reply_mode: all`), the first replies of the members already in the queue count towards it.
- A group can also hand the previous conclusion over to the next Bot: the next prompt carries the conclusion of the previous reply, so the next Bot does not have to dig the same ground out of the tools again. The previous reply is listed in the new messages anyway — the hand-over repeats its conclusion on purpose. It is prompt text — no extra turn, no extra tool call, no memory write.
- Both settings belong to the group and only you can set them. A Bot cannot change them: the MCP catalogue does not offer them, and a call that smuggles them in is ignored.

## 0.7.8 Safer automatic retries

- A failed turn is still retried automatically at most twice, after 8 s and 20 s.
- A failure marked `retryable: false` is never retried automatically, whether it was thrown or returned, and whatever its message says.
- A turn whose outcome is unknown (`AGENT_OUTCOME_UNKNOWN`) is never resent automatically: it may already have run, and resending it could repeat a reply or an action.

## 0.7.0 Reliable delegation and result delivery

Chat with your Bot as usual. It can ask other Bots for help while you keep chatting; completed results return here, and you can stop the work at any time.

- `message_bot` and `dispatch_tasks` both return durable admission receipts immediately. They use the same asynchronous execution path, without requiring a short/long-task classification. `start_helper` provides an isolated execution context when needed, without a tool-count rule.
- Reuse a stable `request_id` on retry: identical requests from the same caller return the original task; changed content conflicts. Batch dispatch requires the ID. Legacy `message_bot` and `post_group` calls may omit it, but then retries cannot be deduplicated. Task and deduplication records persist in `state.json`.
- Results return to the source chat for verification by the caller Bot. Only task outputs are forwarded, never full private-chat history. There are no custom result destinations, summarizers, user time budgets or separate resume controls. External host chats have no callback and must query `get_tasks`.
- A task that delegates to a helper or child task releases its execution slot and waits for the output. Verification and follow-up work retain the original task ID; an admission acknowledgment is not completion. Cancelling the parent also cancels linked work and verification turns. Existing side effects are not rolled back.
- Different Bots may run concurrently, while each private chat stays serial. Background dispatch uses at most two scheduler slots; chats, tasks and helpers share three Host slots. Queued work can be cancelled, and Host limits still apply.
- Group discussions have no fixed speaking-turn cap. Exact repeated handoffs without tool progress pause the discussion. Continue by sending an ordinary group message or asking the originating Bot to send more instructions; no task ID or resume action is required. `post_group` remains private-chat-only and retains membership checks.
- The task page is an auxiliary view for progress, opening the relevant chat/result, and stopping work. Safe group interruptions preserve the task and its result route. Waiting for local persistence also respects Stop. Pending members are persisted before a questionnaire or verification turn can report completion.
- After a restart, work that never started stays queued. Interrupted executions become `unknown` and are not replayed automatically. Persisted dependency results can be verified, but missing execution outcomes remain unknown. Stable result-message IDs prevent duplicate delivery; unconfirmed verification and summary turns are not automatically repeated.
- MCP SSE sends headers immediately and a keepalive every 15 seconds. Disconnecting does not cancel admitted work; `cancel_tasks` explicitly stops it. `get_tasks` can wait up to 20,000 ms for a state change and paginate full task results. `create_group` uses `name`, not `group`.

## 0.6.4 Custom avatars and batch import

- Custom avatars fit their containers in the chat list, chat header, details and settings.
- Import several images at once, reuse them across Bots, and scroll through a large saved library.
- Creating a Bot preserves its selected custom avatar when the preview is rendered.

Avatars are stored in the Mini App's `dataDir/avatars/`. `GET /api/avatars` lists reusable file names; `POST /api/avatars` accepts one resized image data URL and saves it atomically. Batch import sends one request per file. A Bot's `avatar` accepts a library file name, a data URL or a local image path; `null` / `default` clears its selection without deleting the library file.

## Follow-ups adjust the current reply

- While a Bot is replying, just send a follow-up and it adjusts the current task; no extra button is needed. Follow-ups sent while the old reply is winding down are merged in order into the next turn (up to 20 messages and 60,000 characters per batch; larger amounts are split in order). Attachments and original messages are kept individually. Group chats run user turns in order with the same mention rules.
- The follow-up is saved first; then the current reply is cancelled, and once the host confirms that turn has ended, the follow-up is handled in the same session. A request already submitted to the host is never sent again; if cancellation wins before the original request was submitted, its content is included in the next turn.
- This is "interrupt and continue", not a native steer that injects input into a running turn. Actions already taken are not rolled back, and background jobs keep running.
- If cancellation or the outcome cannot be confirmed, the follow-up is held with "Not yet confirmed safe to continue" and is not resent automatically. After checking the full session and answering any pending questionnaire, click "Continue with follow-ups"; this submits only the unprocessed follow-ups and never replays a request whose outcome is unknown.
- Delivery states are saved with each message and synced across windows. After an unexpected restart, a message that was processing with a reply placeholder is marked as uncertain, and a follow-up that was being adjusted is kept for confirmation.

## Reliability

- Full history is kept locally. The page loads the latest 200 messages first and can page back through older ones; Copy as Markdown covers the whole history.
- Messages carry stable increasing sequence numbers. A group member only advances past the snapshot that was actually submitted to the host, so messages arriving during its reply are not skipped.
- Sending is de-duplicated per chat, and retries of the same content and attachments reuse the same submission ID. After a crash, only requests that clearly never started are recovered; when a reply placeholder exists but the host outcome is unknown, the request is reported as `delivery_uncertain` and the draft is kept, so tasks with side effects are not run twice.
- Failed turns are retried automatically (after 8 s and 20 s), and a retry button is shown afterwards; if a message never reached the Bot, retry resends it.
- Memory writes use a recoverable transaction covering the entry and its journal; an interrupted write returns `memory_pending` and is completed by a read, retry or restart without double counting. Before the first change to an existing scope, the original file is backed up to `dataDir/memory/backups/`.

## 0.6.5 Execution records and outcome notices

- Open **Execution records** from the chat header to inspect tool calls and turn errors in the details drawer. Calls are grouped by reply and tool name, with each failed, successful or unconfirmed attempt retained. Older records can be loaded, group replies identify their Bot, and the full-session link opens that reply's own session.
- Individual tool errors no longer interrupt the conversation or produce toasts. A failed turn keeps one short outcome notice and its safe retry action. Settled replies with unconfirmed memory saves keep one notice, details and memory management. Approvals, questionnaires and message delivery actions remain available where needed.
- Only a receipt for the same scope and memory topic clears its notice. Another successful call with the same tool name does not prove recovery. Historical failures remain in records; the subtle header indicator only reflects each participant's latest reply.
- Bot reply guidance asks for the final delivery impact and any action needed from the user, without narrating recovered intermediate failures. Missing evidence stays unconfirmed, and the UI does not automatically replay side-effecting operations. This guidance is not real-model acceptance evidence.
- Streaming updates retain expanded records, keyboard focus, scroll position, media and input drafts. Narrow windows reuse the existing full-width drawer; close it with its controls or Escape.

## How it runs

- The Node service (`miniapp/node/server.mjs`) uses only Node built-in modules, runs Bot turns through `context.agent`, and stores data in the host-assigned `dataDir`.
- The page (`miniapp/client/`) is build-free native ES modules and loads no remote resources.
- The same Node process serves Streamable HTTP MCP at `/mcp/minimax-bot`, exposing `list_team`, `message_bot`, `dispatch_tasks`, `get_tasks`, `cancel_tasks`, `post_group`, `start_helper`, `list_helpers`, `stop_helper`, `remember`, `forget`, `recall`, `create_bot`, `update_bot`, `delete_bot`, `create_group`, `update_group`, `delete_group`, `create_schedule`, `list_schedules` and `delete_schedule` to Bots.
- `miniapp.json` declares `agentAccess: ["session.run"]`. Tool approvals and questionnaires from Bots are rendered in the page, and the full session can be opened in the MiniMax Code sidebar.

## Tested environment

- MiniMax Code 3.1.2 on macOS and Windows, and MiniMax Code 3.1.4 on Linux. Earlier versions cannot install this package, because it declares `agentAccess` and `surface.window`.

## Data & access

- **Agent turns**: every Bot reply, scheduled task and background job is an Agent turn run through `context.agent`, with the Agent's full capabilities (files, shell, Skills and MCP, including this plugin's own MCP tools). A tool call that needs approval is shown in the page or in the session's sidebar tab; it runs only after you choose **Allow once**. Whether a call needs approval at all is decided by the Host's permission mode; when it is needed, the plugin never approves it by itself. A group with a relay limit spends one more Agent turn on the round that reaches the limit: the wrap-up, which replaces the blocked hand-off. A group note spends no turn at all: it is written from the replies the round already produced. Every turn is counted once in the usage panel, background jobs included.
- **Files written**: only inside the Mini App's `dataDir`: `state.json`, `messages/`, `usage.jsonl` (one row per Agent turn), `memory/` (including its journal, archive and backups), `uploads/` (your attachments) and `avatars/`. A group's note is part of that group's record in `state.json`, so it is removed with the group.
- **Files read outside `dataDir`**:
  - `/api/media` serves a local file (up to 1 GiB) only when its absolute path appears in a Bot message of that same chat.
  - An avatar given as a local image path (by you or by Chief through `update_bot`) is read once and copied into `avatars/`.
- **Processes**: on macOS, runs `id -F` once (1.5 s timeout) to read your account's full name as the default display name. No other processes are started by the plugin itself.
- **Network**: the Node service makes no outbound requests, and the page loads no remote resources. HTML previews may load the HTTP(S) styles and resources that the previewed document references, inside an isolated sandbox.
- **Environment**: reads `LC_ALL`, `LC_MESSAGES` and `LANG` to choose the default language.

## Tests

The `tests/` directory holds unit and integration tests that use a mock Agent, isolated temporary data, jsdom and local HTTP/SSE. Run them from this plugin's directory with Node.js 22 or later:

```bash
npm ci --prefix tests --ignore-scripts --no-audit --no-fund
node --test tests/*.test.mjs
```

They do not replace testing in the MiniMax Code desktop app with a real model.

## Known limitations

- The host Agent API cannot filter the MCP catalog per conversation. Group context omits the `post_group` usage prompt and explicitly disables it, while the server continues to reject group-origin calls. The tool may still appear in the shared catalog, where its description marks it as private chat only. Existing group sessions receive the updated context on their next `agent.run`.

- The host does not provide token counts to Mini Apps, so usage is measured in turns and characters.
- `caller_bot_id` in MCP calls is self-reported by the Bot; permission checks are behavioral constraints, not a security boundary.
- The plugin manifest (name, description, example queries) does not support multiple languages, so the marketplace shows English only.

## Acknowledgements

The interaction and product design draw on the team, group chat, Chief Bot and memory design of the community project [DeepSeek Bot](https://github.com/FeiZhuLulu/DeepSeek-Bot) (Apache-2.0). This plugin is an independent implementation and contains none of its code.

## License

[MIT](./LICENSE)
