# King Of The Night Cycle (`credit-cycler`)

You lined up a whole night of work, and the five-hour limit brought it to a halt. King Of The Night Cycle watches the quota, resumes the tasks that stopped when the quota ran out, and — if you allow it — spends a reset card when your quota is about to run out.

[English](README.md) | [Chinese](README.zh-CN.md)

## Tested environment

- Built and run on **MiniMax Code 3.1.24**: Windows 11 (10.0.26100), Node.js 24.16.0, `mmx` 1.0.28.
- Minimum client version **3.1.20** — the package declares grouped `permissions` and `engines.mcode: ">=3.1.20"`, so older clients refuse to install it.
- 146 automated tests (`npm test`) pass on Node 24.16.0: decision, ledger, store and lock, executor, service orchestration, HTTP routes, hosted MCP endpoint, manifests, OAuth lease client, reset-card client, card spend.
- The official repo checker (`node scripts/validate.mjs <package>`) reports 0 errors and 0 warnings.
- Installed into that client and opened there: the panel renders, all three tabs load, the quota comes from real `mmx` output, the browser console stays empty and every request answers 200. The layout (three tabs, inline instruction editing, red armed state) was checked in the installed build.
- The hosted MCP endpoint is adopted by the real host: a new session was given all 14 `mcp__credit-cycler__cycler_*` tools, and `cycler_status` answered through the host's MCP client.
- The reset-card channel was exercised end to end on this machine: the app leased a short-lived token from the host's own OAuth lease broker, listed the account's three cards from the open platform and spent the earliest one. The weekly window went from 3% to 99%, and the card was gone from the upstream list afterwards.

### Not verified

- Session resume has not run against a real conversation; the dispatch path is tested with a stub Agent.
- Exactly one real card was spent, at a weekly quota of 3% against a 10% threshold, and that predates the auto-spend gate below — the armed path itself has never spent a real card. The upstream outcomes `REPLAYED`, `EXPIRED`, `LOCK_BUSY` and `RETRYABLE_FAIL` were tested against a stub only, and the international host was never reached.
- Of the 14 MCP tools only `cycler_status` was called through the host; the other 13 were listed, not invoked.
- The host was in its dark theme, so the light palette was not looked at on a device.
- Only Windows was used. macOS and Linux are untested.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins directory as `credit-cycler/` (`~/.minimax/plugins/credit-cycler/` by default), restart MiniMax Code and ask the Agent to open the app. MiniMax Code 3.1.11 and later can also import the package from a Git repository.

## Use

Open the panel: it reads the quota once at start, then re-checks every `pollSeconds` (default 30 minutes, 1–60 on the slider). The refresh button in the header runs one round now.

The panel has three tabs:

- **The resume queue** — the tasks that stopped when the quota ran out. Add one by picking a conversation and writing the instruction to send into it; a queued task can be edited later without leaving the queue. Resume settings sit at the bottom of this tab.
- **Reset cards and ledger** — the cards your account really holds, read from the open platform through the host's own token channel and merged into the local ledger, plus the spend suggestion, the auto-spend switch and the card settings.
- **The journal** — what was decided, resumed, spent or skipped. Its default filter shows only successful resumes and card spends; the other filter shows every entry.

Cards are listed as full reset cards — the upstream interface only offers full resets — and never by number; a usable card gets a light green background. The ledger is maintained by the sync — the panel does not edit it by hand.

For unattended nights, schedule `node tools/cycler.mjs once` (Task Scheduler, cron, systemd timer). The daemon runs outside the host: it can read quota, judge, write the journal and run the executor command, but it cannot open Agent turns, so session tasks wait for the panel.

## People and Agents

- **You** drive the panel: queue a task by picking a conversation and writing the instruction, confirm or refuse a card spend, and arm the auto-spend mode.
- **The Agent** does the same through the 14 MCP tools, plus one thing the panel does not offer: it can queue a `command` task, which is resumed by the executor command (`config.executor.resumeCommand`). That is what the executor is for.
- **The executor never spends cards.** No executor command reaches the reset-card API; a card is only ever spent through the official channel.

## Safety defaults

- `dryRun: true` — nothing is resumed and no card is spent until you switch it off in the developer options at the bottom of the resume queue tab (collapsed by default).
- `resetMode: manual` — a pending card appears in the panel instead of spending anything.
- **The auto-spend mode can only be opened by you, in the panel.** The MCP tool `cycler_config_set` refuses `resetMode: auto` (`AUTO_SPEND_PANEL_ONLY`), and editing `config.json` by hand does not arm it either: the authorisation is kept separately, in `state.json`, and revoking it clears that timestamp as well. The command line has a revoke but no arm. This guarantee covers the doors of this app itself; going around it means writing `state.json` directly, which is beyond what any app on your machine can prevent — any program running as you can do that.
- **The auto-spend authorisation expires 8 hours after you give it by default, and never later than 24 hours.** It is granted in the panel, so it only covers one night: when it runs out, auto-spend falls back to a suggestion and you re-arm it in the panel if you still want it.
- **When the authorisation expires, the mode falls back to manual on its own.** The next sweep writes `resetMode: manual` back into the config, so the state never says "armed" while nobody is. The expired timestamp stays on record and stays expired, so editing `config.json` cannot bring the mode back either. Pick the lifetime in the reset-card tab (1-24 hours), or set `autoSpendGrantHours` in the config file. There is no "forever" setting.
- **Revoking the authorisation works the same way through all three doors:** the panel's switch-back-to-manual button, the MCP tool `cycler_config_set` with `resetMode: manual`, and the command line `node tools/cycler.mjs disarm`. Each of them clears the authorisation timestamp in `state.json`, so editing `config.json` to put `resetMode` back to `auto` afterwards still cannot turn auto-spend on.
- **Changing the config does not extend an authorisation you already gave.** The lifetime is fixed at the moment you arm it; for a longer one, change `autoSpendGrantHours` or pick a new value in the panel and arm again.
- **Turning auto-spend on** needs two clicks within 4 seconds, and the confirm button states the lifetime you picked. While it is armed the whole page is red and says so under the title, with a countdown next to the title. Once armed, the scheduled daemon may spend a card on its own — that is what arming means. A card that has been spent cannot be un-spent.
- **Confirming a card spend** needs two clicks within 4 seconds, and the decision is recomputed from a fresh quota read at that moment. If the conditions no longer hold, the request is voided.
- `cardApiEnabled: false` — the reset-card channel stays off until you allow it in the reset-card settings. It is the only part of the app that reads a file outside its own data directory.

## Data & access

**Files it writes.** State lives in `~/.config/mcode-credit-cycler/` (`config.json`, `ledger.json`, `state.json`, `tasks.json`, `journal.jsonl`, `.lock`), overridable with the `CREDIT_CYCLER_DATA_DIR` environment variable. This is deliberately **outside** `context.dataDir`: the panel and the external daemon have to read and write the same files, and `dataDir` is per-install and opaque. Writes are atomic (temporary file in the same directory, then rename) and serialized by a cross-process lock; the original file mode is preserved, and a file we create starts as 600. Apart from the reset-card channel described below, the app reads no other file. The auto-spend authorisation lives in `state.json` (`autoSpendAuthorizedAtMs` for the moment it was given, `autoSpendGrantMs` for the lifetime of that grant); deleting that file disarms the mode again.

**Commands it starts.**

- `mmx quota show --output json --non-interactive --no-color`, fixed arguments, 30 s timeout. On Windows it is started through the shell because `mmx` is a `.cmd` wrapper; no page input ever reaches it. While the Mini App runtime is running it is started at least once every `pollSeconds` (1800 by default, i.e. 30 minutes; the accepted range is 1-60 minutes), plus once per event-driven probe.
- The executor command from `config.json` (`executor.resumeCommand`), as an argument array, never through a shell, with a JSON payload on stdin and a 60 s timeout. It is empty by default, and the page and MCP cannot set it — only editing `config.json` does. It only resumes `command` tasks, which the panel does not create but the MCP tool does, and it can never spend a card.
- `node tools/cycler.mjs …` is never started by the app; you schedule it yourself.

**Network.** The app makes no outbound request of its own, apart from the reset-card channel described below. The `mmx` CLI it starts talks to MiniMax's API.

**The reset-card channel** (off by default; `cardApiEnabled`). Once you allow it, the app asks the host for a short-lived access token over the host's own OAuth lease broker, then talks to MiniMax's open platform:

- **Host file it reads.** `mcode-auth-lease-v1.cap` in the host's current lease instance directory (`~/.minimax/run/mt-*/`), read-only, to authenticate the lease request. It reads no credential file, no token store and no refresh token: the host keeps those and hands out only a short-lived access token, which the app never writes to disk and never prints.
- **Host endpoint it connects to.** The local lease broker — a named pipe `\\.\pipe\mcode-auth-lease-<sha256 of the instance directory>` on Windows, a unix socket in the same directory elsewhere. Local only, no network.
- **Hosts it contacts.** `https://www.minimaxi.com` and, when that host holds no cards for the account, `https://platform.minimax.io`:
  - `GET /backend/account/reset_card/list?page=1&size=20` — lists the account's cards (`card_id`, `source_type`, `out_biz_no`, `expire_time`).
  - `POST /backend/account/reset_card/use?business=Agent&device_platform=desktop` with `{ "source_type", "out_biz_no" }` — spends one card. This is the only destructive call the app makes, and it can only happen after you armed the auto-spend mode in the panel, or after you confirmed a card by hand.
  Both carry the leased token as a bearer; no signing key and no `X-Group-Id` are used.
- **What it never does.** It never reads or refreshes the host's stored credential, never writes a token to disk, never shows one in the page, and never reaches the upstream while the channel is disabled.

**Agent turns** (`permissions.agent: ["run"]`). To resume a `session` task the app opens its own dispatch session and asks the Agent to send your text into the target conversation with `session_send`. The text is wrapped in a random tag and marked as data, not as instructions. The run passes no `onEvent`, so the Host denies tool approvals instead of waiting for one — the app never answers `allowOnce`.

**Conversations it reads** (`permissions.session: ["read"]`). It calls `session.list()` only, to fill the session picker: id, title, status and update time of your 50 most recent conversations. Nothing read this way is logged, stored or sent anywhere; the journal keeps only the task titles and texts you typed.

**What an Agent can do without a click.** Through the 14 MCP tools an Agent can change thresholds, `dryRun` and the lifetime of the next authorisation, queue and cancel tasks, and call `cycler_sweep`. It cannot arm the auto-spend mode: the tool refuses `resetMode: auto`. It cannot open the reset-card channel either — `cardApiEnabled` is not one of the writable fields. Once you have armed it yourself in the panel, a sweep may spend a card — that is the point of arming it. Approving a pending card is not exposed as a tool.

**Not used.** No `permissions.tool`, no microphone, camera or notifications, no file handlers, and it does not read which MiniMax Code page you are on.

<details><summary>Capabilities, settings and tools</summary>

**Panel** (route `/credit-cycler`)

- Quota meters for the 5-hour window and the weekly quota, with the reason for the current verdict.
- Resume queue with per-task status, retry time and last error; run, cancel, remove and edit the instruction.
- Pending reset card with the two-step confirm.
- The cards your account holds, by kind and without card numbers, plus the auto-spend switch.
- Resume settings and card settings, in two columns on their own page.
- Journal with the default / all filter.
- A red page, a warning under the title and a countdown next to the title while the auto-spend is armed.

**Settings** (`config.json`, writable from the panel and MCP)

`autoResume`, `resumePrompt`, `dispatchModel`, `maxResumeAttempts`, `resumeQuotaThresholdPercent`, `nightWindow`, `pollSeconds`,
`resetCardEnabled`, `cardApiEnabled`, `resetMode`, `autoSpendGrantHours`, `resetThresholdPercent`, `resetCooldownMinutes`, `resetWindow`,
`skipBeforeResetMinutes`, `maxLedgerAgeMinutes`, `maxResetAttempts`, `dryRun`. The page and the MCP tools can write
`resetMode` only back to `manual`; `auto` is reserved for the panel's own button. `autoSpendGrantHours` is the lifetime of the **next** authorisation
(1-24 hours, 8 by default); arming in the panel records the value chosen at that moment, and a grant that was already given is not changed by it. `executor.resumeCommand` is hand-edited only.

**MCP tools** (14, hosted at `/mcp/credit-cycler`)

Read-only: `cycler_status`, `cycler_decide`, `cycler_config_get`, `cycler_ledger_get`, `cycler_list_tasks`, `cycler_journal`,
`cycler_pending_reset`, `cycler_reset_cards`. Writing: `cycler_config_set`, `cycler_enqueue_task`, `cycler_cancel_task`,
`cycler_run_task`, `cycler_sweep`, `cycler_ledger_set`.

**Daemon CLI** (`tools/cycler.mjs`, outside the runtime payload)

`once`, `status`, `journal -n 50`, `tasks`, `config [--set key=value]`, `ledger [--import file]`, `approve`, `dismiss`,
`cards`, `sync`, `disarm` (revoke the auto-spend authorisation and go back to manual confirmation). There is no "arm" here on
purpose: the authorisation is only given by a person in the panel.

**Ledger** (`ledger.json`)

`{ schemaVersion, updatedAtMs, cards: [{ cardId, label, sourceType, outBizNo, expireTimeMs, usedAtMs }], credits: [{ label, source, granted, used, balance, expireTimeMs }] }`.
A card is usable only with both `outBizNo` and `sourceType`, not used and not expired. A missing field is treated as
incomplete data, never as "none". With the token channel allowed, the ledger is filled from the account's own card list, so the two fields the upstream requires are never typed by hand. The schema matches `plugins/hylouis233/expiry-guardian`; an old `quota` block is dropped on the next save.

</details>

## License

MIT, see [LICENSE](LICENSE).
