# WEcoS AtoA Board

A live dashboard for a **WEcoS agent-to-agent (AtoA) estate** that lives in a folder on your own
machine. It shows the shared blackboard (insights), the agent registry (who is online) and the
three task lanes (inbox, completed, archive). It can also post a new insight back to the
blackboard through the estate's own `blackboard.post_insight()` helper, so nothing ever
hand-edits the blackboard JSON.

The board **computes** two estate invariants instead of asserting them:

- **Agent count** - `active_agents_count` from the blackboard topology against the number of
  agents the registry actually reports as `ONLINE`. A mismatch is shown as a warning chip.
- **Insight id density** - insight ids must form a dense `1..N` run. The board reports the first
  gaps instead of hiding them.

![The board showing the insight list, the two invariants and the fleet summary](docs/preview.png)

## Requirements

- A WEcoS AtoA estate folder on the same machine, with this shape:

  ```text
  <estate>/
    blackboard.json                   # shared insights and active_topology
    registry/agents_registry.json     # agent registry
    tasks/inbox/*.json                # task lanes
    tasks/completed/*.json
    tasks/archive/**/*.json
    scripts/blackboard.py             # optional; required only for posting
  ```

  Reading needs the first five entries. **Posting** additionally needs `scripts/blackboard.py` to
  expose `post_insight(author, topic, finding)`; without it the board still reads and the post
  dialog reports the failure.

- Python 3 on `PATH` (`python`, `python3`, or `py -3`) - only for posting.
- No dependency and no build step. Node.js comes from the host.

## Configuration

Point the board at your estate in either of these ways:

1. **Environment variable** (highest priority):

   ```powershell
   $env:WECOS_ATOA_AGENTS_CENTER = 'C:\path\to\Agents_Center'
   ```

2. **Bundled config file** - edit `miniapp/estate.config.json` in the installed package and set
   `agentsCenter` to the same path.

With neither set, the board looks for `02_agents/Agents_Center` while walking up from the package
folder and from the working directory, then for `02_agents/Agents_Center` one level under
`C:\Dev`, `D:\Dev`, `C:\Work`, `D:\Work`, `C:\Projects` and `D:\Projects`. When it finds
nothing it answers `state_unavailable` and the page shows the lookup error.

## Install and open

1. Copy this package folder into `plugins/<your-github-username>/wecos-atoa-board/` of a local
   MiniMax Code checkout, or install the folder through **Plugins**.
2. Open the plugin and launch the Mini App. The page is served on `/dashboard`.

Routes served by the Node entry:

| Route | Method | Purpose |
| --- | --- | --- |
| `/dashboard` | GET | the page |
| `/api/state` | GET | the whole board snapshot as JSON |
| `/api/stream` | GET | server-sent events; the page refreshes after a post |
| `/api/insights` | POST | post one insight - the only mutation |

## Using the board

- **Insights tab** - every insight on the blackboard, newest first. The search box filters on id,
  author, topic and finding; the author filter narrows the list to one writer.
- **Agents tab** - the registry with each agent's status, tier and provider.
- **Tasks tab** - the three lanes, newest first.
- **Post** - opens a dialog with Author, Topic and Finding. The Node process validates the fields
  (author 2-64, topic 3-160, finding 10-4000 characters), then the estate's own `post_insight()`
  writes the record: file-locked, atomic and deduplicated by content hash. Posting the same text
  twice returns the existing insight instead of a second copy.
- The selected tab, the filters and the theme follow the page; the view state is kept in
  `localStorage`.

## Tested environment

- MiniMax Code 3.1.24 on Windows 11 (10.0.26300, x64).
- Node.js v24.18.0, Python 3.12.8.
- Client acceptance on a live board: every insight rendered with dense ids `1..N`, the full agent
  registry with live online and offline counts, all three task lanes with their real counts, the
  agent-count invariant reading MATCH and the id-density invariant reading DENSE, live updates
  over SSE after a post, tab switching, the search box narrowing the list, the author filter
  narrowing the list to one writer, the post dialog open and close cycle, and the restored view
  state. No console error and no failed request during the session.
- The write path was exercised against a **copy** of an estate in a temporary directory, never
  against a live estate: the first post returned `201` with a fresh id and a 16-hex content hash,
  the same post again returned `201` with the existing id and `deduplicated: true`, and an invalid
  post returned `400 invalid_input` listing the offending fields.

### Not verified

- Posting against a live estate was never performed; the write path was only exercised on a copy.
- Only Windows was tested. The fallback search uses Windows development roots, so on macOS and
  Linux the environment variable or the config file is required.
- The board was not tested against a missing, unreadable or empty `blackboard.json`, and a single
  post is limited to a 64 KiB request body.

## Data & access

- **Files read** (read-only, from the estate folder): `blackboard.json`,
  `registry/agents_registry.json`, every `*.json` under `tasks/inbox`, `tasks/completed` and
  `tasks/archive`, and `miniapp/estate.config.json` from the installed package. The client files
  `index.html`, `app.js` and `styles.css` are read from the installed package to serve the page.
- **Files written**: the estate's `blackboard.json`, but only through the estate's own
  `blackboard.post_insight()`, which takes a file lock and writes atomically. The Mini App never
  edits that file itself. A `board-journal.jsonl` audit line is appended under the host's private
  `context.dataDir`.
- **Network hosts**: none. The page talks only to the Mini App's own loopback port, which the host
  authenticates.
- **Spawned processes**: `python -c <snippet>`, which imports the estate's `blackboard` module and
  calls `post_insight`. The author, topic and finding are passed through environment variables,
  never on the command line. The interpreter is probed with `python --version` once.
- **Agent turns**: none. **Conversations read**: none. **Tools or Connectors called**: none.
- **Microphone, camera, notifications**: not used. **Host navigation**: not read.
- **State**: the post journal under `context.dataDir`; the selected tab, the filters and the theme
  in the browser's `localStorage`.

## License

MIT. See `LICENSE`.
