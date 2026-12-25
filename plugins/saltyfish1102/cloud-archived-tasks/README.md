# Cloud Archived Tasks

View the MiniMax Code cloud sessions that are **archived**, and restore any of them with one click.

The desktop sidebar never lists archived cloud tasks: it requests the cloud session list without an
archive filter, so an archived task simply disappears from the sidebar. This Mini App reads the
same account's cloud archive directly and shows it in a dedicated table, with a restore action that
puts the task back into the desktop sidebar.

## What it does

- Lists archived cloud sessions: title, session id, last update time.
- Lists the cloud sessions that are currently in use.
- **Restore** an archived task with one click — it returns to the desktop sidebar's cloud list.
- Archive a task from the "in use" table to undo a restore.
- Filter by title or session id, copy a session id, refresh on demand.
- Uses the signed-in MiniMax Code account already present on this machine.

## Install and open

1. Copy this directory into the MiniMax Code community plugin directory, or install the Mini App
   from the community app list.
2. Open **Cloud Archived Tasks** from the Mini App tab of the File Panel (or ask your agent to open
   it).
3. The page reads the signed-in account on first load. If the account is signed out, sign in to
   MiniMax Code on this machine and press **Refresh**.

## Tested environment

- MiniMax Code desktop 3.1.26, Windows 10 (x64) 19045.
- Client acceptance exercised: initial render with live data, the empty state after filtering to a
  non-matching keyword, clearing the filter, the restore action, and the archive action that undoes
  it. Console and network logs were clean.
- The restore and archive actions were exercised against the real account and the account state was
  returned to its original archived state afterwards.

## Data & access

| Item | Value |
| --- | --- |
| Files read | `~/.minimax/auth/prod/cn/mcode-public/auth.json` (the local MiniMax Code sign-in credential; read in the Node service only, never sent to the page) |
| Files written | None |
| Network hosts | `https://agent.minimax.cn` (MiniMax Code cloud API): read `/minimax-cloud/api/v1/sidebar/session` with and without `only_archived=true`; write `/minimax-cloud/api/v1/session/{id}/archive` |
| Processes spawned | None |
| Agent turns | None |
| Conversations read | None through the Host session API; only the account's own cloud session metadata |
| Tools called | None |
| Microphone / camera / notifications | Not used |
| Host navigation read | Not used |
| State stored | No durable server-side state. The page keeps the filter text in `localStorage` as a view preference |

### Requirements

The Mini App authenticates with the MiniMax Code account already signed in on the machine, and
reaches the MiniMax Cloud API directly. It therefore needs a signed-in MiniMax Code account and
network access to `agent.minimax.cn`. The account is read from the local credential file; nothing
is configured by hand and no credential is embedded in this package.

Reading that credential file is **not** a supported Host API. The Mini App locates it at
`~/.minimax/auth/prod/cn/mcode-public/auth.json`, which relies on the current on-disk layout of the
MiniMax Code data directory and is therefore unspecified: if that layout changes, the Mini App
stops working until it is updated.

### Notes

- Archiving hides a conversation; it does not delete it. Restoring is the exact inverse of archiving
  and can be repeated safely.
- The plugin id of the contribution may differ from the local Mini App id; see the install note in
  the repository README row.
