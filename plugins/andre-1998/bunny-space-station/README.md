# Bunny Space Station (`bunny-space-station`)

English | [简体中文](README.zh-CN.md)

A read-only command deck for the records a local agent already keeps on your machine: its task
board, its conversation store, and the mirror of things it is working on. The panel opens on four
coarse buckets — to handle, in progress, handled, stuck — with a search box right there for the
thing you remember by one sentence instead of by ID.

**Read-only by construction.** The panel opens its two SQLite databases with `readOnly` and
`PRAGMA query_only`, and the bundled tests assert that every route leaves both databases and the
mirror byte-for-byte unchanged.

## What you get

- **A Mini App.** Overview buckets, per-bucket lists, task detail with the original reply it came
  from, deliverables you can preview, open in the side panel, reveal in the file manager, or hand
  to the system default program, plus copyable links back to the task.
- **A skill** (`bunny-space-station`) that teaches the Agent when to check the ledger and how to
  write to it.
- **An MCP channel** (`bunny-station`) that appends hand-offs, facts, action items and deliverable
  registrations to a workspace ledger — the only path in the package that writes at all, and it
  only appends inside `<workspace>/.空间站/`.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `bunny-space-station/` (`~/.minimax/plugins/bunny-space-station/` by default).
Restart MiniMax Code, then open "Bunny 空间站" from the Mini App entry in the right panel, or ask
the Agent to open it by name.

Requires **MiniMax Code 3.1.20 or later** (`engines.mcode: ">=3.1.20"`), because the manifest uses
`permissions`. Node.js 18+ is enough for the runtime entry; the bundled test suite is run with
`node --test`.

## Where the data comes from

The panel reads the Host's **public session API** first and falls back to the Host's internal stores
only for what that API does not expose. Every record says which one it came from, and the settings
page shows the same table.

**Public API (`session.*`) — the contract:**

| What | API | Notes (measured on MiniMax Code 3.1.27) |
| --- | --- | --- |
| Conversation roster — title, status, agent, working directory, timestamps | `session.list()` | the 50 most recently updated visible conversations; hidden conversations and sub-agent conversations are not in it |
| One conversation, with its model and **its latest reply** | `session.get(id)` | the latest reply only — no history |
| What is happening right now | `session.observe()` | live events; no history |

**Not exposed by the public API today — read from the Host's internal stores as a fallback:**

| What | Store | Why it is still there |
| --- | --- | --- |
| Message history, per-turn breakdown, tool calls | `v2/sqlite/runtime-state.sqlite` | no public API returns a conversation's messages |
| Deliverable list | `v2/sqlite/runtime-state.sqlite` | no public API lists a conversation's assets |
| Pending questionnaires ("needs you") | `v2/sqlite/runtime-state.sqlite` | only the Mini App's own runs surface `question.requested` |
| Assigned tasks and task events | `bunny/data/bunny.sqlite` | no public API exposes the task store |
| Items ("my spaces") | `bunny/data/bunny.sqlite` | no public API exposes spaces |

Internal stores are the Host's own structures and may change in any release, so the panel never
depends on them where the public API works: the conversation roster, each conversation's metadata
and its latest reply come from `session.list()` / `session.get(id)`, and the **Conversations** tab
reads nothing else at all. When the public API cannot answer, the panel falls back and labels the
record `internal` — it never presents internal data as public, and it never pretends a missing
source is there.

Two SQLite files are opened read-only, plus one directory that is only listed:

| Source | Path (default) | Used for |
| --- | --- | --- |
| Task store | `<home>/bunny/data/bunny.sqlite` | tasks, events, groups |
| Session store | `<home>/v2/sqlite/runtime-state.sqlite` | message history, session assets, pending questionnaires |
| Mirror | `<home>/bunny/spaces/` | per-item `meta.json`, `context.md`, artifact links |

`<home>` defaults to `~/.minimax` and can be pointed elsewhere with the `BUNNY_STATION_HOME`
environment variable — useful if your data directory is not the default one.

The task store is the companion record of the agent this panel was built for; on a machine that
never created it, the panel says so instead of pretending: every data route answers `503` with
`SOURCE_UNAVAILABLE` and the settings page still shows which of the three sources is missing.
`bunny.sqlite` and `spaces/` are an optional companion format, not a MiniMax Code structure — the
session store is the standard one.

## Use it

- **Overview** — four buckets with counts, plus the search box. Typing a half-remembered phrase
  searches task titles, bodies, deliverable names and conversation replies; results open on a
  second-level page so the overview stays put.
- **Conversations** — the Host's conversation roster from `session.list()`: title, agent, status,
  working directory and when it last moved. This tab reads the public API only.
- **Task detail** — status, buckets, the reply it came from (jump back to that conversation, or
  carry the quoted sentence into the composer), deliverables, and a copyable link.
- **Deliverables** — preview markdown, images, PDF, HTML and text in the panel; open in the side
  panel; reveal in the folder; hand to the system default handler; copy the full path.
- **Settings** — theme, default view, the workspace directory, and a health line for each of the
  three data sources.
- **Onboarding** — first open offers to bind a workspace directory. The panel only inspects it
  (empty / messy / usable); it never creates the structure itself.

### How "hand it to Bunny" actually reaches him

The panel changes nothing itself; it only gets the sentence in front of Bunny. Which route it
takes depends on what the Host offers:

**Onboarding does not go through the model.** The setup code already lives in this package — the
ledger channel's `station_setup` tool. The panel's Node runtime calls it directly through
`context.tool`, so nothing queues, no quota is spent and no rate limit applies. The Host shows its
own confirmation the first time (**Always allow** is stored for this Mini App only and never touches
your global rules). On success the panel re-reads the binding and reports what it actually found.

Only when that route is unavailable does the panel fall back to these three:

1. **This window is bound to a conversation** — the sentence goes into the chat input and you
   confirm and send it. This is the first choice: you keep the send button.
2. **This window is not bound to a conversation** (a pop-out window, for instance, where the Host
   answers `target_unavailable`) — the panel runs one Agent turn locally instead. When Bunny wants
   to call a tool, a card in the panel asks you first and allows that one call only; your global
   rules are never touched. If that turn fails (rate limit, turn error) it steps down again instead
   of leaving you with a dead end.
3. **The Host does not offer the Agent either** — the sentence is shown as-is with a copy button,
   and you paste it into any conversation.

**Which model that turn runs on matters more than the route.** One model name can sit on more than
one provider: a plan-billed route and a route that uses your own key. A window with no host chat can
only be offered the runtime default, and while that default's plan allowance is used up every turn
fails — the Host then reports nothing but `The Agent turn failed.`, which reads like a broken panel
and is not one. So the panel asks `agent.models()` first and tries, in order: the model that worked
last time, the model the host chat is using, the runtime default, then the rest of the catalog — at
most four. The one that answers is remembered in the panel preferences, so the next attempt starts
there. An exhausted allowance is reported as exactly that, together with what to do about it. After
a successful turn **Open in the side panel** shows that conversation, where you can keep talking to
it.

Every failure ends in a sentence of plain language; the panel no longer puts a raw
`target_unavailable` in front of you. Quoting a task or an item into the composer follows the same
rule: with no conversation bound, the text is copied instead of pretended into the input.

The Node entry is started on demand by the Host. While the Mini App is not visible the Host may
stop the process and reload the page; all state the page needs is re-read from disk on the next
request.

## Access it declares and access it uses

| `miniapp.json` grant | Why |
| --- | --- |
| `permissions.agent: ["run"]` | The search box can ask the local agent to explain a hit (`context.agent.run`), when the Host exposes it. The same grant runs the "hand it to Bunny" turn when this window has no conversation bound. Without the grant the search falls back to local matching and that step falls back to copying. |
| `permissions.session: ["read"]` | `context.session.observe` / `list` fill the activity and conversation panes, and let a task show the reply it came from. |
| `permissions.tool: ["call"]` | The settings page lists the host tools the Agent has (`context.tool.list`), and onboarding calls this package's own `station_setup` through `context.tool.call`. That is the only place a tool is ever called, and it is this plugin's own tool. |

Nothing else is requested: no microphone, camera, notifications, connector or navigation grants.
The page calls `host.navigation.open` and `host.composer.append` only from a user click, which
needs no grant; it never subscribes to navigation state, so it does not learn which page you are
on.

**File extensions**: this package declares no `fileHandlers`, so it does not open files by
extension. It renders previews inside its own page and hands a file to the system default program
only when you click that action.

**Network**: the Node entry serves the page on loopback (`127.0.0.1`) only. The package makes no
outbound request, downloads no remote asset, and sends no usage data anywhere.

**Writes**: the MCP channel appends to `<workspace>/.空间站/` (hand-offs, facts, action items,
deliverable registrations, an append-only audit chain) and to its own preferences under the
plugin's data directory. It never writes the two databases or the mirror.

## The MCP channel

`bunny-station.mcp.json` declares one stdio server. Its tools, in the order the skill uses them:

```text
station_whoami            is the channel bound, how many items does the mirror hold
station_setup             bind a workspace once: record area skeleton, migrate old records
station_overview          the ledger at a glance
station_space_detail      one item's goal and brief
station_ledger            the ledger metrics
station_handoffs_list     what was handed over, optionally only what is still open
station_record_handoff    record what the person just asked for
station_handoff_ack       acknowledge, done or rejected, with a reason
station_revoke_handoff    withdraw one, keeping the original text
station_record_fact       what got done and how
station_record_action     an action item with a due date
station_review_action     review one action item
station_close_review      close a review pass
station_register_artifact register a deliverable path
station_space_classify    propose a bucket for one item
station_group_propose     propose a grouping
station_snapshot_push     push the latest ledger snapshot
```

## Tested environment

- Windows 11 (build 26200), Node.js 24.19.0.
- **MiniMax Code 3.1.26 (Electron, Windows 11)**: the package was loaded into a live Host — the
  runtime passed the Host readiness checks, the onboarding page rendered (workspace binding, the
  three health lines), and the overview rendered the day's summary, the four buckets, the "needs
  you" pane and the deliverable list with real file paths. No console error appeared in the page.
- `node --test` over the bundled suite: **140 tests, 140 pass** — covering the read-only boundary
  (both databases and the mirror are byte-identical after every route ran), the audit hash chain,
  path traversal and symlink escapes, route contracts, workspace health, the ledger's
  append-only rules, and the routing that decides how a request reaches Bunny when no conversation
  is bound.
- **Not verified here**: the pop-out window, the side-panel file preview, and the live
  `context.session` stream were not exercised in that run — treat them as implemented, not
  demonstrated.

## Layout

```text
.minimax-plugin/plugin.json   identity, icon, category, example queries
bunny-station.mcp.json        the ledger MCP server
package.json                  mcode.schemaVersion 2 → miniapp/miniapp.json
icon.png                      plugin icon
miniapp/
  miniapp.json                payload roots, process runtime, /dashboard, permissions
  client/                     index.html, app.js, ask.js, views.js, app.css, links.js, stack.js
  node/                       server.mjs plus tasks, pods, facts, files, activity, station, …
skills/bunny-space-station/SKILL.md
test/                         140 tests
```

## License

MIT
