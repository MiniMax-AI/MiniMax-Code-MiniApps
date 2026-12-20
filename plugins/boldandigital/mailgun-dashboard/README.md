# Mailgun Dashboard (`mailgun-dashboard`)

A small operations dashboard for one or more Mailgun sending domains. It shows delivery, open,
click and failure totals for the last 7 or 30 days, a daily volume chart with a data table, DNS
record health for each domain and a list of recent delivery events. All Mailgun requests are made
by the Node runtime; the page only receives the parsed summary.

## Configuration

The Node runtime reads your Mailgun credentials from a local account store. By default the store
is `~/.minimax/mailgun/`; set the `MAILGUN_DATA_DIR` environment variable to use another
directory.

`accounts.json` lists your sending domains and the default account:

```json
{
  "accounts": [
    {
      "id": "example",
      "label": "Example",
      "domain": "mg.example.com",
      "region": "us",
      "from": "hello@example.com",
      "senderName": "Example"
    }
  ],
  "defaultAccount": "example"
}
```

`keys.json` maps each account `id` to its Mailgun API key. Restrict it to your user
(`chmod 600 keys.json`):

```json
{
  "example": "<your-mailgun-api-key>"
}
```

`region` is `us` (requests go to `https://api.mailgun.net`) or `eu` (requests go to
`https://api.eu.mailgun.net`). The key is read only by the Node process and is never sent to the
page, logged, or returned in an error message.

## Install and open

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `mailgun-dashboard/` (`~/.minimax/plugins/mailgun-dashboard/` by default). Enable
the plugin, then ask the Agent to "Open my Mailgun dashboard." or open it from the Mini Apps list.
The page is served at `/dashboard`.

## Usage

- Switch between configured accounts with the account buttons.
- Choose `7 days` or `30 days`; `Refresh` bypasses the 60-second server cache.
- Expand `Show data table` under the chart to read the daily numbers in a table.
- `Domain health` lists the sending and receiving DNS records Mailgun expects and marks each one
  valid or invalid.
- `Recent events` lists up to 20 recent delivered, failed, opened, clicked, complained or
  unsubscribed events.
- The selected account and range are remembered in browser storage; the page follows the system
  light or dark color scheme.

## Tested environment

- MiniMax Code 3.1.24 on macOS 27.2.1 (arm64), Node.js 26.12.1.
- Installed through the local workspace publish flow and opened in the in-app Browser.
- Client acceptance exercised the live read path from the Node runtime: account switching across
  three configured accounts, 7-day and 30-day range switching, Refresh, expanding the daily data
  table, view persistence after a page reload, and both dark and light themes. Console and network
  diagnostics showed no errors. All configured accounts used the US region.

## Data & access

- Files: reads `accounts.json` and `keys.json` from the Mailgun account store (default
  `~/.minimax/mailgun/`, overridable with `MAILGUN_DATA_DIR`). Writes no files.
- Network: the Node process makes outbound HTTPS GET requests to `https://api.mailgun.net` (US) or
  `https://api.eu.mailgun.net` (EU): `/v3/<domain>/stats/total`, `/v3/domains/<domain>?extended=true`
  and `/v3/<domain>/events`. The page itself calls only the Mini App's own Node routes
  (`/api/accounts`, `/api/overview`).
- Processes: none spawned.
- Agent turns: none. The manifest declares no `permissions`; no Agent, session, tool or Connector
  APIs are called.
- Conversations read: none.
- Microphone, camera, notifications: not used.
- Host navigation read: none.
- File extensions handled: none.
- State: the page stores only its view preference (selected account and range) in
  `localStorage`; the Node runtime keeps a short in-memory cache and stores nothing durably.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route, window options
miniapp/client/index.html     Dashboard page served at /dashboard
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }
icon.png                      Plugin icon
README.md                     This file
LICENSE                       MIT license
catalog.json                  Repository catalog listing
```

## License

[MIT](./LICENSE)
