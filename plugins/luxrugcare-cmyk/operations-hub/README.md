# Operations Hub (`operations-hub`)

A small-business operations dashboard that is run by an AI assistant through a chat box or voice.
The page shows an overview (key numbers, a six-month cash-flow chart, today's bookings and
follow-ups, "Needs attention", recent activity) and modules for inbox, calendar, customers, quotes,
invoices, bookkeeping, stock and follow-ups. The assistant reads and changes the same records
through the package's own managed MCP tools; every change is saved to the app's data directory and
pushed to the open page live.

All dashboard data is local to the app. It does not connect to a live mailbox, WhatsApp or phone
system; inbox records and replies are logged inside the dashboard. Currency is South African rand
(ZAR).

## Install and open

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `operations-hub/` (`~/.minimax/plugins/operations-hub/` by default). Restart MiniMax
Code, then open Operations Hub from the Mini App list or ask the Agent to "Open Operations Hub".
MiniMax Code asks for the assistant permission (`agent:run`) when you send the first chat or voice
command. Both declared permissions can be switched in the plugin details.

## Using it

- Type in the Assistant box, or use **Hold to talk** (hold while speaking, release to send) or
  **Hands-free** (keeps listening and sends each sentence when you pause). **Read replies** speaks
  answers aloud with the browser's speech synthesis when it is available.
- Example requests: "What needs my attention today?", "Log an expense of R450 for fuel", "Quote
  Thabo R2,400 for 20 widgets and delivery", "Create an invoice from QT-1001", "Log an email from
  Thabo asking for a quote and mark it replied", "Book a site visit on Friday at 10:00".
- Every module has quick actions (mark replied, confirm booking, mark invoice paid, adjust stock,
  complete a follow-up, two-step delete) and quick-add forms for customers, bookkeeping entries,
  stock items and follow-ups.

## Tested environment

- MiniMax Code 3.1.26.245 on Windows 11 (x64). The package requires MiniMax Code 3.1.20 or newer
  (`engines.mcode: ">=3.1.20"`, for `permissions`, `window.miniapp` and the managed MCP endpoint).
- Exercised in the running app: UI quick-add, validation error, reload persistence, two-step
  delete, KPI and chart updates; assistant chat read and write turns and a continued conversation;
  Stop and a continued session; Hold to talk press and release; real hands-free voice turns
  transcribed and answered.
- Not verified live: the structured questionnaire card (the assistant asked its clarifying
  question in plain text instead), the tool-permission approval card and delegated child approvals,
  the New chat and Transcript buttons, light-theme screenshots, and audible speech output.

## Data & access

- Files: reads its own static Client files under `miniapp/client/`; reads and writes one JSON
  file, `ops-data.json`, inside its private `context.dataDir`. No other files are read or written.
- Network: no external hosts. The page talks only to the package's own loopback server (snapshot,
  small REST actions and an SSE change feed).
- Processes: none spawned.
- Agent turns: declares `permissions.agent: ["run"]`. The page starts assistant turns with
  `window.miniapp.agent.run` / `answer` for chat and voice requests and renders streamed replies,
  tool activity, permission requests and questionnaires. The prompt asks the Agent to use only this
  package's tools.
- Conversations read: none. `permissions.session` is not declared; `agent.open` only shows this
  package's own sessions in the side panel when the page is opened from a chat.
- Tools and Connectors: exposes one managed Streamable HTTP MCP server, `opsdesk` at
  `/mcp/opsdesk`, implemented in the Node entry (25 tools: `get_overview`, `search_records`,
  `list_*`, `save_*`, `set_*_status`, `update_message`, `complete_followup`, `adjust_stock`,
  `delete_record`). It does not call `context.tool` or `context.connector`.
- Microphone: declares `permissions.device: ["microphone"]` for Hold to talk and Hands-free
  (records 16 kHz mono PCM and sends each utterance to `window.miniapp.speech.transcribe`). Speech
  output uses `speechSynthesis` when available. Camera and notifications are not used.
- Host navigation read: none. File handler extensions: none.
- State: dashboard records and recent activity are stored in `context.dataDir/ops-data.json`;
  view preferences and the visible assistant transcript use localStorage and sessionStorage in the
  page.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Catalog entry for the community README tables
servers.mcp.json              Managed opsdesk MCP server identity
miniapp/miniapp.json          Payload roots, Node entry, surface, permissions, MCP endpoint
miniapp/client/index.html     Page shell served at /dashboard
miniapp/client/app.css        Styles (light/dark --mcode-* tokens)
miniapp/client/app.js         Page logic: views, chat, voice, live updates
miniapp/client/audio-capture.js  16 kHz mono PCM capture for speech.transcribe
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }
miniapp/node/domain.mjs       Validation, business rules, KPIs, mutation queue
miniapp/node/store.mjs        Durable JSON store (atomic write and rename)
miniapp/node/tools.mjs        MCP tool catalog
miniapp/node/mcp.mjs          Stateless Streamable HTTP MCP handler
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
