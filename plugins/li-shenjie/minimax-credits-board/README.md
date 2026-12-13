# Credits Expiry Board (`minimax-credits-board`)

Shows your MiniMax Code credits on one board: the current balance, the expiry date of every
credit grant, and today's check-in status.

[简体中文](README.zh-CN.md)

## What it shows

- **Three summary cards**: credits remaining, credits granted and consumed, and a countdown to the
  next grant that still has credits on it.
- **An expiry notice** when grants expire within the next seven days.
- **The check-in cycle**: day 1 to day 7 with the points for each day and whether it is already
  claimed, with today highlighted.
- **A table of every grant**: when it was granted, when it expires, how many days are left with a
  progress bar, and how much of it is still unspent. Filter by "all", "expiring within 7 days", or
  "expiring within 30 days", and sort by expiry date or remaining credits.
- A refresh button, plus an automatic refresh once a minute while the page is visible.

Credits are read live on every refresh, so the board follows your current balance instead of
showing a stored snapshot. If a refresh fails, the board keeps showing the last successful reading
and says so in the status line.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `minimax-credits-board/` (`~/.minimax/plugins/minimax-credits-board/` by default;
the root README's Install section explains where that directory is). Restart MiniMax Code and ask
the Agent to "Open my MiniMax credits board".

You must be signed in to MiniMax Code on this machine: the board reads the credits of the account
that is already logged in, and shows nothing until you sign in.

## Tested environment

- MiniMax Code 3.1.24 on Windows 11 (x64). Installed from this directory, published to the Host,
  opened in the File Panel, and the page rendered live account data.
- Client acceptance exercised: the page loaded a real account (29 credit grants with expiry dates),
  the "expiring within 7 days" filter narrowed the table to the grants that still had credits on
  them, and the page logged no console errors or warnings.
- Not verified: macOS and Linux, the international site (`agent.minimax.io`), an account without a
  check-in history, and the behaviour after the local login token expires.

## Data & access

- **Files read**: `<user home>/.minimax/auth/prod/<region>/mcode-public/auth.json`, the MiniMax Code
  sign-in state, to obtain the access token used for the request. The board searches the `auth/prod`
  directory for that file and uses the region folder name to pick the matching API host. There is no
  supported Host API for reading this file, so this relies on an unspecified on-disk layout: if a
  future client version changes that path, the board stops with a message asking you to sign in
  again instead of showing wrong numbers. The token itself never leaves the Node process and is
  never sent to the page, logged, or included in an error response.
- **Files written**: only `context.dataDir/credits-snapshot.json`, the last successful reading,
  written to a temporary file and renamed into place. Nothing else on the machine is written.
- **Network**: `https://agent.minimax.cn/minimax-cloud/api/v1/credit/details` and
  `https://agent.minimax.cn/minimax-cloud/api/v1/signin/status` (the international site uses
  `https://agent.minimax.io/...`). Both are read-only account endpoints of your own MiniMax Code
  account. No other host is contacted.
- **Processes**: none. The board spawns no child process.
- **Agent turns**: none. The board never asks the Agent to do anything.
- **Conversations read**: none.
- **Tools and Connectors called**: none.
- **Microphone, camera, notifications**: not used.
- **Host navigation read**: not used.
- **File extensions handled**: none.
- **State**: the last reading is stored in `context.dataDir` as described above. The page keeps only
  your filter and sort choice in browser storage, which the Host owns.
- **Permissions declared**: none. The board needs no Agent, session, tool, device, Host, or
  Connector grant.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Catalog entry used to generate the root README tables
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     The page served at /dashboard
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
