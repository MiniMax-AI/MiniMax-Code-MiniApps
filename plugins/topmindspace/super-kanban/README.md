# Super Kanban for MiniMax Code

[简体中文](README.zh-CN.md) · **English** · [Install](#install) · [Upgrade](#upgrade-or-remove) · [Permissions](#data--access)

Turn unfinished work from a chat into a task you can pick up tomorrow. You can manage tasks without chat access or a model.

Mini App `0.2.1` for MiniMax Code desktop `>=3.1.20`. DSH is optional.

## Install

📦 **Install**　Open **Mini Apps**, click the arrow next to **Create** and select **Import from a Git repository**. Paste this link, preview the permissions and choose **Import**.

```text
https://github.com/topmindspace/dsh-super-kanban/tree/minimax-dist/super-kanban
```

🚀 **Open**　Mini Apps → Installed → Super Kanban → Use.

🤖 **Prefer to ask your agent?** Send this in a local MiniMax Code chat.

```text
Find the latest stable minimax-v release at https://github.com/topmindspace/dsh-super-kanban/releases and download the Super Kanban Mini App ZIP and checksum. Verify the ZIP, show me the version and permissions, then wait for my approval before installing. Stop if already installed.
```

<details>
<summary>Want in-app updates? Install from the author’s marketplace</summary>

If **Add plugin marketplace** is missing, use the Git import above.

Under **Add plugin marketplace**, enter `topmindspace/dsh-super-kanban` and set the Git ref to `minimax-dist`. Leave the checkout paths blank. Verify the marketplace name `topmindspace-super-kanban` and install Super Kanban.

The author maintains this third-party marketplace. Auto-sync may update unmodified plugins automatically. Use one installation method to avoid duplicates.

</details>

## Upgrade or remove

🔄 **Author’s marketplace**　Choose **Manage → Marketplaces → Check for updates** and follow the update prompt.

**Git or manual install**　[Direct Git import](https://code.minimax.cn/docs/miniapp/authors/share) pins one commit. Back up, then replace the old build with the new ZIP. Re-importing may cause a name conflict.

Before upgrading, pause sync and choose **Maintenance & backup → Back up to a file → Back up records and saved files**. Reopen the board and verify an existing card and its files before resuming sync.

<details>
<summary>ZIP download, manual installation, rollback or removal</summary>

[Download ZIP](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.1/super-kanban.zip) · [Checksum](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.1/super-kanban.zip.sha256) · [Install with an agent](https://code.minimax.cn/docs/miniapp/authors/quickstart#finished)

1. Keep both files together. On macOS, run `shasum -a 256 -c super-kanban.zip.sha256` in their folder and look for `OK`. On Windows, compare the result of `Get-FileHash -Algorithm SHA256 .\super-kanban.zip` in PowerShell with the checksum. Stop if they differ.
2. Quit the client. If upgrading, move the old `super-kanban/` folder outside `plugins/` and keep it. Stop if you cannot find the old build.
3. Place the entire extracted `super-kanban/` folder in `plugins/` under your client data directory, including hidden files. The default manifest is `~/.minimax/plugins/super-kanban/.minimax-plugin/plugin.json`. Restart, sign in and enable it.
4. To remove a manual install, quit the client and move the plugin folder out. To roll back, keep a fresh backup, then restore the old build and pre-upgrade backup.

</details>

## From one reply to acceptance

Consider this fictional reply. “Fixed the sign-in button. The English interface still needs testing.”

1. In an existing local chat, select **Add tab → Mini Apps → My Mini Apps → Super Kanban → Use**.
2. Open **Today → Session inbox → Extract current chat**, select “Retest the English interface” and save it to a new or existing card.
3. Choose **Continue this task → Add to chat** and review the draft before sending it. When done, check the file version in **Deliverables** and confirm the task separately.

[Import from other tools](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md) · [Planning, focus and reviews](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md)

## Tracking and AI permissions

| Action | What it reads or sends |
| --- | --- |
| Track this chat | Off by default. Listens for that chat’s updates while the Mini App runs, even when the inbox closes |
| Start auto-discovery | Off by default. Events across chats may include replies. Only tracked chats and those linked to open tasks get local suggestions. Others contribute metadata only |
| Pause tracking | Stops events but keeps suggestions. Unloading the page also stops tracking. Unlinking a task leaves separate tracking active |
| Check linked chats for updates | Compares timestamps with up to 50 recent chats. Select a chat to read its latest reply. Intermediate offline turns cannot be replayed |
| Refine with AI → Confirm refinement | Sends the extracted title and up to 4,000 characters of the latest final reply once. Manual edits and pasted earlier replies stay out of this request |

Tracking never calls AI, changes cards or accepts work automatically. Select **Clear and stop** in the list to clear unsaved suggestions and chat titles.

## Data & access

- **Chats.** `session:read` covers every user chat, even when you pick one. Check access under **Mini Apps → Installed → App actions → View details**. Some versions use permission switches. After revocation the app may learn of a denial on its next read. Saved cards remain.
- **Agent.** Confirm each request for refinement, ranking, planning or review. The host agent runs through `agent:run` and may use remote models, credits, files, shell commands and tools. The board requests text only, denies tool requests and tries to cancel when a tool starts. Preauthorized actions may still run. Stopped or timed-out requests may still incur charges.
- **Local access.** The host starts a Node service on `127.0.0.1`. The board and saved files live under `context.dataDir/super-kanban/`. Imports can read selected files, logs or local tool histories. The app does not directly launch external programs, invoke installed tools or Connectors, use the microphone or camera, send system notifications, handle file extensions or monitor your active host page.

**Pairing on this computer is off by default.** To sync with DSH, choose **Maintenance & backup → Keep both apps in sync → Background sync → Allow pairing on this computer**. Confirm the scope in both apps for a new pairing. Turning it on after an upgrade resumes any existing pairing.

The switch is stored in `context.dataDir/super-kanban/paired-exchange.json`. When enabled, the Mini App can create, read, update and remove encrypted exchange files outside its data directory in `~/.super-kanban-exchange/`. Switching it off stops access and keeps the pairing. To disconnect permanently, unlink in both apps before switching it off.

## Backups and transfers

DSH and MiniMax Code keep separate boards by default. Choose **More board actions → Maintenance & backup**.

| Goal | Steps |
| --- | --- |
| Restore this app | Use a full backup with saved files. Restoring replaces this board. JSON only contains unencrypted records |
| Copy to DSH | Both apps must support migration. Export under **Copy to another app** and preview before appending in DSH |
| Stay in sync | Under **Keep both apps in sync**, pair the boards with a code to enable automatic sync on one computer and OS account. Between devices, transfer files in order. The first transfer covers the whole portable board |

Chat links, settings and deletions stay local. Backups exclude schedules and brief history. Only import trusted files. Manual `.skpack` exports support optional passphrase encryption. Lost passphrases cannot be recovered. [Transfer guide](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.en.md)

## Build from source

From the root of [this release’s source](https://github.com/topmindspace/dsh-super-kanban/tree/minimax-v0.2.1), use Node.js `>=22.19.0`.

```sh
npm ci --prefix platform --ignore-scripts
npm run build:minimax --prefix platform
node platform/scripts/check-minimax.mjs
```

Use `dist/minimax/super-kanban/` or the ZIP with its checksum beside it. React and ReactDOM MIT notices are in `miniapp/client/`.

## Tested environment

**0.2.0 on MiniMax Code 3.1.30, macOS arm64.** Upgraded the manual installation from beta.13. Verified the version and permission prompts, existing task count, a draft in Today, refresh, stop and restart. Both permissions stayed on Ask next time. This account had no third-party marketplace menu. Windows desktop and live model testing are pending.

Earlier builds

- **MiniMax Code 3.1.30 on macOS arm64.** Tested startup, granting and revoking chat access, two-way task sync with DSH, a 512 MiB transfer to DSH, rollback and upgrade. The test account’s recent chat list was empty. Tests with replies used synthetic data. No live model ran.
- **MiniMax Code 3.1.29 on macOS arm64.** Tested the standalone window, chat panel, single-chat tracking, refinement and JSON restore.

The host must support `node:sqlite` and [loopback authentication](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/blob/main/docs/runtime.md#loopback-authentication). The service closes if the host accepts unauthenticated local requests at startup. [Troubleshooting](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md)
