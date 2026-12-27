# Agent Roundtable (`agent-roundtable`)

A MiniMax Code Mini App that seats several Agents around one table. They take turns in a shared
room, split the work on a task board, correct each other's output, and a moderator decides when the
goal is actually met — or forces a conclusion when the rounds run out.

[简体中文](README.zh-CN.md)

The interface is in Chinese; the Agents answer in the language of your goal.

## What it does

- **Four built-in roles.** A moderator (hosts, arbitrates, closes), a planner (breaks the goal into
  subtasks and assigns them), a builder (does the actual work), and a reviewer (looks for gaps,
  weak claims, and wording that does not hold up). Each role is bound to an installed Agent when one
  exists — `explore`, `worker`, `verifier` — and falls back to your default Agent.
- **Bring your own Agents.** The left column lists every Agent installed on this machine; add any
  of them to the room as an extra participant.
- **Free negotiation, not a fixed pipeline.** Nobody follows a script. Each turn every participant
  sees the goal, the transcript so far, the current task board, and their own assignments.
- **A shared task board.** An Agent's `assign` entries become numbered tasks (`T1`, `T2`, …) with
  an owner; an Agent marks the ones it finished with `finished`, and the moderator's `done` closes
  the board.
- **You keep the permissions.** An Agent that wants to touch a file, run a command, or use a tool
  raises an authorization card inside the room. You answer allow-once or deny; the package never
  answers on your behalf.
- **Rooms persist.** Every room is saved as JSON and comes back when you reopen the app.
- **Stopping really stops.** The 停止 button aborts the turn that is running right now, and a turn
  that runs out of time is aborted in the Host as well, so the session is released and the next
  turn starts clean instead of failing with a busy session.

## How a run works

1. You write a goal and press 开始协商.
2. The room runs up to **2 rounds**; in each round the roles speak in order and the moderator speaks
   last. At most **10 turns** per run.
3. Each participant replies with one small JSON object:

   ```json
   {
     "say": "发言：结论、进展或要指出的问题",
     "assign": [{ "to": "参与者名字", "task": "要对方做的事" }],
     "finished": ["T1"],
     "progress": 0.6,
     "needs": ["需要谁补充什么"],
     "done": true
   }
   ```

   `done` is the moderator's alone; the other roles never set it.
4. The moderator sets `"done": true` → the room turns **converged** and the conclusion is archived
   in the room and shown above the task board.
5. If the rounds run out first, the moderator is asked for a final summary. If that call fails or
   times out, the room falls back to the moderator's last message, so a room always ends with a
   conclusion instead of an empty state.

Turns are bounded by a 90-second timeout. When a turn runs out, it is aborted in the Host: the
session is released and the pending authorization request dies with it, so the next turn starts on a
free session instead of failing with a busy one. An authorization nobody answered turns into an
expired card in the room rather than a button that does nothing. The 停止 button aborts the running
turn too, and a late reply can no longer change or save a stopped room.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `agent-roundtable/` (`~/.minimax/plugins/agent-roundtable/` by default; the root
README's Install section explains where that directory is). Restart MiniMax Code and ask the Agent
to "Open the Agent Roundtable".

## Tested environment

- MiniMax Code 3.1.29 on Windows 11 (10.0.26200, 64-bit). The package was published to the Host
  runtime and opened in the app.
- Client acceptance exercised: creating rooms and switching between them, the goal field, the
  participant list and the agent picker, the room list surviving a reopen, and the task board
  rendering `T`-numbered tasks with their owner.
- A full negotiation ran to convergence in 2 rounds: the planner split the goal into three
  directions, the builder produced six candidates, the reviewer rejected specific wording with
  word-level corrections, and the moderator fixed the tone and the word limit and closed the room
  with three final candidates and a recommendation. The room ended `converged` with
  `progress: 1` and the conclusion rendered in the room.
- The authorization path was exercised on a run whose Agents tried to write a file: two
  authorization cards appeared, each bound to its own request, both answered with **deny**, and the
  affected turns were skipped after the timeout without breaking the room.
- The failure paths were exercised as well: the forced summary after the round limit produced the
  conclusion, and a temporarily unavailable model was retried once before the room fell back to the
  moderator's last message.
- The page console reported no errors and no network request failed during that acceptance.
- Not verified: macOS and Linux clients, clients older than 3.1.20, and goals that genuinely need
  file writes or online research — those need you to approve an authorization request first.

## Data & access

- Files: the Node entry reads only its own `miniapp/client/index.html` at startup. It writes the
  room state as one JSON file per room into `context.dataDir` (a temporary file is renamed into
  place, so a write is atomic) and reads back only those files. It never reads a file outside this
  package and its own data directory.
- Network: the package makes no outbound request. Its Node server binds the loopback address the
  Host assigns (`context.listen`), and the page loads no external resource — all markup, styles,
  scripts, and the icon ship inside the package.
- Processes: none. The package starts no child process.
- Agent turns: yes. One Agent session per participant (the moderator uses your default Agent, the
  other roles use `explore`, `worker`, and `verifier` when installed), and each turn is one
  `context.agent.run` call — at most 10 turns plus one forced-summary call per run. The package
  declares `permissions.agent: ["run"]`, so those sessions carry your own Agent toolset (files,
  shell, MCP) and their activity is your Agent's, not the package's.
- Conversations read: none. The package declares no `permissions.session` grant and cannot read
  your conversations. It only creates its own Agent sessions and keeps its own copy of that room's
  transcript.
- Tools and Connectors called: none by the package itself — it declares no `permissions.tool` or
  `permissions.connector` grant. The Agents it starts may call tools of their own; every
  `permission.requested` event is shown to you in the room and your decision is sent back verbatim,
  so an action only proceeds after you allow it once.
- Microphone, camera, and notifications: not used.
- Host navigation read: not used.
- File extensions handled: `.json` only — the room state this package writes in
  `context.dataDir`.
- State: the room transcripts, task boards, participants, and conclusions live in
  `context.dataDir/<room-id>.json`; treat that location as opaque and owned by the Host. The page
  itself stores only the light/dark theme in the browser's `localStorage` under
  `agent-roundtable.theme`.
- Permissions: `miniapp/miniapp.json` declares `permissions.agent: ["run"]` and
  `"engines": { "mcode": ">=3.1.20" }`, because it starts Agent sessions and uses the current
  permission model.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Catalog entry for the repository README tables
miniapp/miniapp.json          Payload roots, Node entry, page route, permissions
miniapp/client/index.html     The page served at /dashboard
miniapp/client/client-api.ts  Type declarations for the page APIs; not loaded at runtime
miniapp/node/server.mjs       Node entry: start(context) → { dispose }
miniapp/node/miniapp-api.ts   Type declarations for the runtime context
icon.png                      Plugin icon
LICENSE                       MIT
```

## License

[MIT](./LICENSE)
