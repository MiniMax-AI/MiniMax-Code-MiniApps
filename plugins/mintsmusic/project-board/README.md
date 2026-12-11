# Project Status Board (`project-board`)

A read-only board over one GitHub Projects v2 board: columns follow the project's `Status` field,
each card shows its type (Issue / PR / draft), repository, title and GitHub link, and a separate
section lists the open pull requests of the repositories you choose. Data is read through the
locally installed GitHub CLI and only when you press **Обновить данные** (Refresh); there is no
background polling and the app never writes to GitHub.

The page text is in Russian.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `project-board/` (`~/.minimax/plugins/project-board/` by default; the root README's
Install section explains where that directory is). Restart MiniMax Code and ask the Agent to
"Open the project status board".

## Configure

The board reads its target from environment variables of the MiniMax Code process:

| Variable | Required | Meaning |
| --- | --- | --- |
| `PROJECT_BOARD_OWNER` | yes | GitHub login that owns the Projects v2 board |
| `PROJECT_BOARD_NUMBER` | no | Board number (default `1`) |
| `PROJECT_BOARD_REPOS` | no | Comma-separated repository names of the same owner whose open pull requests are listed |
| `PROJECT_BOARD_GH_PATH` | no | Absolute path to the `gh` executable when it is not on `PATH` |

Requirements: the GitHub CLI `gh` must be installed and signed in (`gh auth login`) with the
`read:project` scope for a Projects v2 board, and `repo` (or `public_repo`) for the listed
repositories. Without `PROJECT_BOARD_OWNER` the page shows a configuration message instead of data.

## Tested environment

- MiniMax Code 3.1.24 on macOS, with `gh` 2.103.3 signed in with the `read:project` scope.
- Installed from the workspace package, published, opened through the Agent, and checked in the
  Mini App Browser tab: live read of a real board and its open pull requests, filters, sorting,
  refresh button, empty states, view state restored after a page reload, and a readable dark theme.
- Not verified: Windows, a board owned by an organization, and writing to GitHub (the app is
  read-only by design).

## Data & access

- Files: reads only its own `miniapp/client/index.html`. Writes one file, `view-state.json`, in the
  Host-provided `context.dataDir`, atomically (temporary file, then rename). It holds the view
  state only: search text, repository filter, card type filter, sort order, and the "hide draft
  pull requests" switch. No board data is stored.
- Network: no direct requests from the app. The spawned `gh` process talks to GitHub
  (`api.github.com`) with the user's own `gh` login.
- Processes: the Node entry spawns the `gh` executable with argument arrays and no shell, only
  these read-only commands, with a 25 second timeout each:
  - `gh project view <number> --owner <owner> --format json`
  - `gh project field-list <number> --owner <owner> --format json`
  - `gh project item-list <number> --owner <owner> --limit 200 --format json`
  - `gh api graphql -f query=…` (reads the project's `Repository` field values)
  - `gh pr list -R <owner>/<repo> --state open --limit 100 --json number,title,url,isDraft,updatedAt,headRefName,author`
- Agent turns: none. Conversations read: none. Tools and Connectors called: none.
- Microphone, camera, notifications: none. Host navigation read: none. File extensions handled:
  none.
- Permissions: none declared in `miniapp/miniapp.json`.
- Secrets: the app never reads, stores, logs or forwards the GitHub token; `gh` output errors are
  mapped to plain messages and `gh` standard error never reaches the page.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Catalog entry for the root README tables
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     The page served at /dashboard
miniapp/node/server.mjs       Node entry: start(context) → { dispose }, gh reads, view state
miniapp/node/miniapp-api.ts   Type declarations for the runtime context
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
