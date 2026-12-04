# Work Group (`miniapp-af37075b-6a0d-41c1-bc4e-8817be9656b8`)

English | [简体中文](./README.zh-CN.md)

A chat-style work group inside MiniMax Code. Several Agents sit in one thread with you: mention the
ones you need, each replies from its own session, and a member can mention another member to hand
work over. Tool approvals and questions from an Agent arrive as cards in the group instead of in a
separate chat.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `miniapp-af37075b-6a0d-41c1-bc4e-8817be9656b8/` (`~/.minimax/plugins/` by default; the
root README's Install section explains where that directory is). Restart MiniMax Code and ask the
Agent to "打开工作群" or "Open Work Group".

## Use

- The group starts with four members bound to your configured Agents: 协调者 (coordinator, your
  default Agent), 调研 (Explore), 执行 (Worker) and 评审 (Verifier). Add, edit or remove members at
  any time; a member can be bound to a real Agent or defined as a custom role with its own
  instructions.
- Mention members with `@name` (or the chips above the input). Mentioned members reply; with no
  mention the coordinator replies. A member's reply that mentions another member queues that member
  next, up to 3 levels deep and 6 turns per message.
- When a member needs a tool, the group shows an approval card with the tool name, reason and input.
  Nothing runs until you choose "允许一次" (allow once) or "拒绝" (deny). When a member asks you a
  question, the group shows the questionnaire and continues the turn after you submit it.
- Each member keeps its own session, so it remembers what it did earlier. "重置会话" starts it over,
  "在会话中查看" opens that session in the chat side panel.
- "停止" cancels a member's running turn, "全部停止" cancels everything queued, and "清空对话"
  deletes the transcript and resets every session.
- Members, messages, approvals and questions are stored by the Node service, so a restart or a
  reclaimed page restores the group. A pending approval that was interrupted by a restart is shown
  as expired rather than left waiting.

## Tested environment

- MiniMax Code 3.1.19 on Windows 11 (x64), installed from the workspace package and opened through
  the Agent. Client acceptance exercised: initial view and empty state, member panel, add a member →
  reload → still present → delete with confirmation, send a message → a real Agent turn completed
  and rendered, clear the conversation. Console: no errors. Network: no failed requests.
- Not exercised in a live turn: the tool approval card, the questionnaire card, the stop control,
  and opening a member session in the side panel. Those paths were exercised against a mocked Agent
  runtime, together with mention chaining, session continuation, member validation and restart
  recovery.
- The package uses the legacy `agentAccess` and `window.mcode.miniapp` spellings on purpose so it
  also loads on clients before 3.1.20. With `agentAccess` and `agentConcurrency` declared, the
  minimum client is MiniMax Code 3.1.2.

## Data & access

- Files: reads its own `miniapp/client/*` assets. Writes one JSON state file, `group-state.json`, in
  the Host-provided `context.dataDir`.
- Network: none beyond the Host-assigned loopback port.
- Processes: none.
- Agent turns: yes. `agentAccess: ["session.run"]` lets each member run Agent turns with that
  Agent's full capabilities (files, shell, Skills, MCP), up to 4 turns at once. A Node-initiated
  turn works in this Mini App's own Agent directory; a turn started from a page opened in a chat
  uses that chat's project directory.
- Conversations read: none of your own conversations. Only the sessions this Mini App creates.
- Tools and Connectors called: none directly. An Agent may call its own tools; every
  `permission.requested` is shown in the page and answered with `allowOnce` or `deny` only after
  you choose.
- Microphone, camera, notifications: none.
- Host navigation read: none.
- File extensions handled: none.
- State: members, messages, approvals and questionnaires in `context.dataDir`; the unsent draft and
  scroll position in the page's `sessionStorage`.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route, agentAccess
miniapp/client/index.html     The page served at /group
miniapp/client/styles.css     Page styles
miniapp/client/app.js         Page logic: polling, rendering, cards, member form
miniapp/node/server.mjs       Node entry: start(context) → { dispose }
miniapp/node/miniapp-api.ts   Type declarations for the runtime context; not loaded at runtime
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
