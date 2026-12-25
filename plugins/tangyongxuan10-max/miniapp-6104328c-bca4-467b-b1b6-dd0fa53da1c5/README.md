# Desktop AI Agent Console (`miniapp-6104328c-bca4-467b-b1b6-dd0fa53da1c5`)

A Mini App that turns MiniMax Code into a console for the AI agents installed on this desktop:
chat with an agent, watch the tools it calls, answer the questionnaire it asks, decide the
permission requests it raises, and follow the conversations running on this machine.

## What it does

- **Agent chat.** Start a conversation with any installed agent, choose the model, thinking level and
  variant, and keep a standing instruction that is put in front of every message. Replies stream in
  as the agent writes them, and every tool call is listed with its result.
- **Stop and continue.** A running turn can be stopped from the page; the reply is kept up to the
  point where it was stopped and the turn is recorded as stopped. A later message queues in the
  session and runs as its own turn.
- **Questionnaires.** When the agent pauses on a questionnaire, it is rendered in the page and the
  answers are sent back to the paused turn.
- **Approvals.** When a tool asks for permission, the request is shown in the page with the tool
  name and the reason, and only the choice made there is sent back — once, never automatically.
- **Desktop conversations.** A second tab lists the conversations on this desktop with their agent,
  live status and latest reply.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `miniapp-6104328c-bca4-467b-b1b6-dd0fa53da1c5/` (`~/.minimax/plugins/` by default),
or install the package from the MiniMax Code plugin details. Restart MiniMax Code and ask the Agent
to open “Desktop AI Agent Console”.

The package declares the `session.run` and `session.read` agent grants. Both can be switched off in
the plugin details: the app keeps running and says what it cannot do while a grant is off.

## Tested environment

- MiniMax Code 3.1.19 on Windows 11 x64 (build 26300). Installed from this directory, opened through
  the Agent, page rendered.
- What the page was exercised against: a real agent turn that returned a streamed reply and three
  tool activity records; stopping a long turn from the page and keeping the partial reply; a
  three-step questionnaire rendered, answered and sent back to the paused turn; the desktop
  conversation board showing live status and the latest reply; the dark theme; a narrow panel at
  624 px; and state surviving both a page reload and the Host reclaiming and later waking the tab.
- Not verified in the browser: the permission-approval card. The agent rules in that session
  answered file reads on their own, so no real request ever reached the page. The approval path
  itself is covered by the Node-side test harness only.

## Data & access

- **Files**: reads only the files inside its own package. Writes `console-state.json` inside
  `context.dataDir`, the private state directory the Host gives this Mini App. Nothing else on disk
  is written, changed or deleted.
- **Network**: no outbound request. The Node entry binds only the loopback port the Host hands it
  and serves its own page and API routes.
- **Processes**: none. The package has no runtime dependency and no build step.
- **Agent turns**: yes. It runs Agent turns in its own sessions (`create`, `run`, `answer`, `reply`,
  `models`, `agents`). The agents keep their normal capabilities, so a turn may read and write
  files, run shell commands and call MCP tools on your behalf.
- **Conversations read**: yes, for the conversation board. It lists the conversations on this
  desktop, reads the details of the eight most recently updated ones, and observes their events to
  follow the live status. It reads conversation titles, agents, status and the final reply of a
  turn. Everything stays on this machine: nothing is sent to a network host and nothing is logged.
- **Tools called**: none directly. The agents it runs may call tools; every permission request they
  raise is shown in the page, and `allowOnce` is sent only after you choose it there.
- **Microphone, camera, notifications**: not used.
- **Host navigation**: not read. The page never asks which part of MiniMax Code is open.
- **State**: `context.dataDir/console-state.json` holds the conversation transcripts, the last
  request per session and any questionnaire still waiting for an answer. It is written atomically
  and stays in the Host's private state directory.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route, agent grants
miniapp/client/index.html     The page served at /console
miniapp/client/styles.css     Theme and layout
miniapp/client/app.js         Page logic: polling, streaming, questionnaires, approvals
miniapp/client/client-api.ts  Type declarations for the page APIs; not loaded at runtime
miniapp/node/server.mjs       Node entry: start(context) → { dispose }
miniapp/node/miniapp-api.ts   Type declarations for the runtime context
icon.png                      Plugin icon
catalog.json                  Catalog entry for the repository README tables
```

## License

[MIT](./LICENSE)
