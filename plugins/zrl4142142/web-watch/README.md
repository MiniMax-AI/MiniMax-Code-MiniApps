# Web Change Watch

English | [简体中文](README.zh-CN.md)

A resident Mini App that keeps watching web pages for you. It polls price pages, stock pages, announcement pages, competitor pages and job pages on a schedule you set; when the text of a page changes it records the change, keeps the full before and after snapshots, and pushes the change to the open page. The same data is exposed to the Agent through a hosted MCP server, so you can simply ask *what changed today*.

Author: [ZRL4142142](https://github.com/ZRL4142142) · Version: `1.0.0`

## What it does

- **Background polling** — each monitored target has its own interval (15 s to 24 h). The Node service checks up to three targets concurrently, with a 25 s timeout and a 4 MB response cap per page.
- **Change detection** — the page HTML is reduced to normalised text lines and fingerprinted. Only a changed fingerprint counts as a change, so re-renders that keep the text identical stay quiet. A response that is not 2xx is an error state, never a change: the previous snapshot and fingerprint are kept, so a 502 does not become a "the page changed" alert and the site recovering does not fire a second one.
- **Before and after snapshots** — every change keeps the raw HTML, the normalised text and the metadata of both versions. The detail view shows a line-by-line diff with additions and deletions marked, and either snapshot can be read on its own.
- **Five categories** — price, stock, announcement, competitor and job. The sidebar filters the change feed by category, and each target carries the category it belongs to.
- **Push, not polling** — a change reaches the open page over Server-Sent Events the moment it is detected. It can also raise a desktop notification and post to a group-bot webhook you configure.
- **Agent access** — the Node service hosts an MCP server, so the Agent can list targets, list changes, read a change with its snapshots, read a snapshot, and ask for a written summary of the last 24 hours.
- **Built-in demo pages** — five offline demo pages ship with the app so the whole chain can be seen working without touching the network.

## Install and use

Copy this whole directory, including the hidden `.minimax-plugin` directory, into `.minimax/plugins/` inside your home folder:

| System | Target path |
| --- | --- |
| Windows | `C:\Users\<username>\.minimax\plugins\web-watch` |
| macOS | `/Users/<username>/.minimax/plugins/web-watch` |
| Linux | `/home/<username>/.minimax/plugins/web-watch` |

`.minimax` is hidden: enable "Show hidden items" in File Explorer, or press `Cmd + Shift + .` in Finder. If MiniMax Code has run before, the folder already exists. If you use a custom data directory (`MINIMAX_DATA_DIR`), put the plugin under `plugins/` there instead.

Restart MiniMax Code, confirm the plugin is enabled, then open the app. The plugin is listed under the display name `网页变更监控台`, which is also the name its example queries use.

You can also import it from Git: open the plugin market, choose **Create → Mini App → Import from a Git repository**, and paste

```
https://github.com/ZRL4142142/MiniMax-Code-MiniApps/tree/main/plugins/zrl4142142/web-watch
```

then preview and import. The import uses the commit shown in the preview and does not follow the branch.

### First run

Six targets are seeded on first start: five offline demo pages, one per category, plus one real public page. The demo pages change every 30–60 seconds, so the change feed is alive as soon as the page opens; each of them has a **Make a change** button that forces the next check to differ. Delete them from the sidebar when you have targets of your own.

To watch a real page, press **＋ Add target**, give it a name, pick a category, paste the URL, and choose the interval and what to watch for:

| Watch for | What it does |
| --- | --- |
| Auto | Detect prices, stock wording and dates, plus any text change |
| Price only | Highlight price-like values |
| Stock only | Highlight in-stock / out-of-stock wording |
| Text only | Report every text change, without price or stock tagging |

### Asking the Agent

The MCP tools are `list_targets`, `list_changes`, `get_change_detail`, `get_snapshot_text` and `summarize_changes`; a Skill in the package tells the Agent how to use them. Questions like *what changed on the price and competitor pages today?* or *summarise today's changes* are answered from the recorded changes.

The **Summarise today with the Agent** button in the page does the same thing on demand: it hands the recorded changes to an Agent turn and shows the written summary. **Hand to Agent** puts a prepared question into the chat input box so you can edit it before sending.

## Tested environment

Built against the MiniMax Code **3.1.20** package contract (`permissions`, `window.miniapp`, `agent.run`, `host.composer.append`) and declares `"engines": { "mcode": ">=3.1.20" }`.

Verified in this repository's own harness, with MiniMax Code **3.1.20** as the contract version:

- `npm run check` in this repository reports no errors and no warnings for this package.
- `node --test tests/smoke.test.mjs` passes (12 cases): the page is served, targets are seeded, a first check establishes a baseline without a change, a later check records a change with a line diff, the before and after snapshots are written to the data directory, an SSE client receives the change event, all five MCP tools answer over Streamable HTTP, target create/update/delete works, an unknown category is refused with 400, and the summary endpoint returns an Agent summary. Four further cases lock down the issues found in review: a raw request whose path contains a dot segment is refused, the MCP snapshot tool refuses an unsafe target id, a non-2xx response never becomes a change, snapshot pruning removes the metadata file as well, `dispose()` closes open SSE connections and returns promptly, and only `http`, `https` and `fixture:` are accepted as target URLs.
- The MCP endpoint was additionally driven by the official `@modelcontextprotocol/sdk` 1.32.3 Streamable HTTP client: `initialize`, `tools/list`, every `tools/call`, and the error path all behave as expected.
- The page was exercised at the DOM level with jsdom: category filtering, change cards, diff rows with additions and deletions marked, the before-snapshot tab, the scan button and the settings panel.

**Unverified:** the desktop client itself. The environment this package was built in has no MiniMax Code desktop build and no browser engine, so the app has not been installed, opened or clicked through in the client, and the desktop notification, the `host.composer.append` hand-off and the Agent turn have not been exercised against a live host. Those paths are written to the documented API and degrade with a visible message when the host does not offer them, but a reviewer should open it in the client before this is merged. No screenshot is attached for the same reason.

## Data & access

- **Files read** — the web pages you configure as targets (one HTTP GET per check), and the package's own `miniapp/client/` files, which the Node service reads to serve the page. Nothing else on disk is read: no Host files, no browser profile, no user documents. Snapshot paths are checked before they are opened: a target or snapshot id has to be a plain ASCII name, and a raw request path that contains a dot segment is refused before routing, so a snapshot read can only ever reach `<dataDir>/snapshots/<targetId>/`.
- **Files written** — only under the directory the Host passes as `context.dataDir`:
  - `targets.json` — monitored targets and settings
  - `changes.json` — the change records
  - `settings.json` — push settings
  - `snapshots/<targetId>/<snapshotId>.{html,txt,json}` — the kept snapshots

  The path comes from `context.dataDir` alone; nothing is hardcoded and nothing outside that directory is written. Each JSON write goes to a temporary file and is renamed over the target, so a reader never sees a half-written file. The most recent 800 changes and 40 snapshots per target are kept; older ones are deleted.
- **Browser storage** — none. The page keeps no state in local storage or cookies.
- **Network** — the target URLs you configure, one GET each per interval, with a 25 s timeout and a 4 MB cap. Only `http`, `https` and `fixture:` are accepted as target URLs and only `http` or `https` as a webhook; anything else is refused when it is saved, so a `file:` URL can never point the fetcher at the local disk. If you set a group-bot webhook in the settings, one POST is sent per change to that address. There is no telemetry, no analytics and no other host contacted. The five built-in demo pages are generated inside the process and never touch the network.
- **Subprocesses** — none.
- **Agent turns** — `permissions.agent: ["run"]` is declared. An Agent turn is started when you press **Summarise today with the Agent**, when the optional auto-summary is on and a change arrives, or when the Agent calls the `summarize_changes` MCP tool. The turn runs in this Mini App's own Agent session with the runtime's default model; the prompt contains the recorded changes and instructs the Agent to answer from them alone.
- **Conversations read** — none. `permissions.session` is not declared, so the app cannot read your chat history. The Agent sessions it creates belong to the Mini App and do not appear in your session list.
- **Tools and Connectors called** — none. `permissions.tool` and `permissions.connector` are not declared, so the app calls no host tool and no Connector. The MCP server it hosts exposes its own five tools to the Agent; those read the app's own state.
- **Microphone and camera** — not used.
- **Notifications** — `permissions.device: ["notifications"]` is declared. The page raises a desktop notification when a change arrives while the page is open. The permission can be switched off in the plugin details, and the app keeps working without it.
- **Host navigation read** — not used. The page reads the Host theme and interface language through `host.ui.subscribe`, which needs no permission.
- **File extensions handled** — none; the package declares no `fileHandlers`.
- **Credentials** — none. There is no account, no API key and no token. The webhook address, if you enter one, is stored only in the data directory described above and never leaves the machine except as the request target.

## Source and verification

The page and the Node service share nothing but the HTTP interface: the page only calls the business routes the Node service exposes, and the Node service never asks the page for credentials.

The package has no third-party dependencies; the Node service uses only Node built-ins, and the page uses only browser APIs. A failed check is recorded against the target with its reason (`timeout`, `fetch_failed`, or the HTTP status) and shown as an error state — it is never reported as "no change". Pages that need JavaScript to render their content, or that refuse plain requests, will show that error state.

The tests live in `tests/smoke.test.mjs` and run with `node --test tests/smoke.test.mjs` from the package directory.
