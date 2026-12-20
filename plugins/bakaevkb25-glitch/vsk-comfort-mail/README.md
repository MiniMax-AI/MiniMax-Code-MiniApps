# VSK Comfort Mail (`vsk-comfort-mail`)

A corporate web mail client for a company domain: three role mailboxes, the usual folders,
search, drafts, and composing. The app runs entirely on the user's machine — the Node entry
serves the page and a small JSON mail store, and nothing leaves the loopback interface.

Everything in it is sample data: the senders, clients, and messages are fictional, and the
company name and domain are used as sample branding for the demo.

## What it does

- **Three role mailboxes** on one company domain: `info@` (front desk), `sales` (sales), and
  `service` (contracts and claims). Each mailbox keeps its own folders, unread counts, and
  signature.
- **Six folders** per mailbox: Inbox, Sent, Drafts, Archive, Spam, and Trash. Deleting moves a
  message to Trash; deleting a message that is already in Trash removes it.
- **Reading view** with sender, recipients, date, body, attachment list with sizes, and a
  signature block on messages sent from the mailbox.
- **Composing** with To, Cc, Bcc, subject, body, file attachments, and a draft action. Reply and
  Forward pre-fill the composer with the original message quoted.
- **Delivery inside the company**: a message addressed to another local mailbox lands in that
  mailbox's Inbox and is unread there. Addresses outside the local domain are reported as queued
  for an SMTP relay; no SMTP server is bundled.
- **Search** across the current mailbox by subject, body, sender, and recipient.
- **Per-mailbox settings**: a signature and the list density.
- **Theme** follows the system setting and can be switched between system, light, and dark. The
  choice is stored on the server together with the other preferences.
- **Responsive layout**: three columns on a wide window; on a narrow panel the sidebar moves to a
  horizontal band and the message list and reader stack vertically.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `vsk-comfort-mail/` (`~/.minimax/plugins/vsk-comfort-mail/` by default; the root
README's Install section explains where that directory is). Restart MiniMax Code and ask the
Agent to "Open ВСК Комфорт — почта".

## Tested environment

- MiniMax Code 3.1.26 on Windows 11 (x64). Installed from this directory, opened through the
  Agent, and driven through the client: the initial view rendered, a message was opened and
  marked read, search returned matches, a message was sent from one company mailbox and received
  in another, a draft was saved, a message was deleted from Trash, and the layout was checked at
  1224 px, 640 px, and 420 px widths in both light and dark themes. The page console reported no
  errors and no request failed.
- Minimum client version: **3.1.2**, the release that introduced `surface.window` in
  `miniapp/miniapp.json`.
- The Node entry was additionally exercised outside the client: the domain service was covered by
  a 24-check functional test and the HTTP surface by a 24-check integration test (both against a
  temporary data directory).

## Data & access

- **Files**: reads its own `miniapp/client/` assets. Writes one file, `mailbox.json`, into the
  Host-provided `context.dataDir`; it is the only durable store. The page keeps view state
  (selected mailbox, folder, search text, theme, density) in the browser's local storage and sends
  theme and density to the server as preferences.
- **Network**: none. The page and the Node service talk over the Host-assigned loopback port with
  same-origin relative URLs only; no external host is contacted.
- **Processes**: none. The Node entry starts no child process.
- **Agent turns**: none. The app never calls the Agent.
- **Conversations read**: none.
- **Tools and Connectors called**: none.
- **Microphone, camera, notifications**: none.
- **Host navigation read**: none.
- **File extensions handled**: none. The composer accepts attachments through the browser file
  input (up to 2 MB each, up to five per message) and stores them with the message.
- **Permissions**: the manifest declares no switchable grant, because the app uses none.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Catalog entry for the repository README tables
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     Page markup
miniapp/client/styles.css     Theme variables and layout
miniapp/client/app.js         Client logic: state, rendering, API calls
miniapp/node/server.mjs       Node entry: start(context) → { dispose }, HTTP API
miniapp/node/store.mjs        Mail domain service: folders, messages, validation, persistence
miniapp/node/seed.mjs         Sample mailboxes and messages
miniapp/node/miniapp-api.ts   Type declarations for the runtime context
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
