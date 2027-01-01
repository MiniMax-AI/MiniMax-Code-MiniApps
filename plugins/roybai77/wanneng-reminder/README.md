# Wanneng Reminder

> [中文](README.zh-CN.md) · English

A locally running reminder tool for dates and habits. It tracks four kinds of reminders: documents (ID cards, passports, driver licenses), general obligations (annual inspections, renewals, membership expiry), health check-ins (water, standing up, running), and countdowns toward a deadline. Each reminder fires at the times and frequency you choose; when a date lands on a weekend or a public holiday it is moved aside according to your adjustment rules; and a background sender pushes the reminder through a Feishu (Lark) group bot when it comes due.

The interface is bilingual: English by default, with a **中文 / EN** switch at the top right. The choice is remembered — locally, and in the `uiLang` setting.

Photos (for example the front and back of an ID card) can be attached to a reminder and are stored encrypted on your own machine. A reminder can also carry a data table (xlsx / csv / json) whose columns are referenced from the note with `[column]` and computed with `{formula}`.

All data stays on your own machine.

## Install and open

1. In the MiniMax Code plugin marketplace, click **Create** → **Mini App** → **Import from Git repository**.
2. Paste the package address. If the repository holds more than one package, point at the plugin directory:
   `https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/tree/main/plugins/roybai77/wanneng-reminder`
3. Click **Preview** and check the package name, version and source directory, then **Import** and make sure the plugin is enabled.
4. Ask the Agent to "open Wanneng Reminder", or launch it from the plugin list.

You can also install manually: copy the whole plugin directory (including the hidden `.minimax-plugin/`) to `~/.minimax/plugins/wanneng-reminder/` and restart MiniMax Code.

> A locally installed copy may carry a different plugin ID than the community repository. The two are functionally identical and do not interfere with each other.

## What it does

- **Four reminder kinds**: documents (ID card, passport, driver license, …), general obligations (annual inspection, insurance renewal, membership expiry, …), health check-ins (water, standing up, running, …) with a cadence and a quota, and countdowns that start reminding N days before a due date and ask on the due date whether it is done.
- **Multiple reminder times**: every reminder can carry several rules, each with its own lead time in days and send time of day.
- **Weekend and holiday adjustment**: when a due date falls on a weekend or a public holiday, it can be moved earlier or later to the nearest working day; documents can also keep the weekday ("Advance to same weekday" / "Delay to same weekday").
- **Custom weekend days**: in Settings you can tick which days of the week count as the weekend (Saturday and Sunday by default; at least one working day must remain). Weekend avoidance and working-day checks both follow that setting.
- **Holiday preset library**: built-in presets for Chinese Mainland, Hong Kong SAR, Taiwan, and Singapore, each covering 2026 and 2027 and compiled from the official announcements (gov.cn / gov.hk / dgpa.gov.tw / mom.gov.sg). Apply a preset, then rename, add or remove entries as you like; each year has a Country/Region field that decides which holiday rules apply. More countries and regions are welcome through a PR to `miniapp/node/holiday-presets.json`.
- **Recurring reminders**: monthly or yearly cycles; each period automatically picks the next row of the attached table.
- **Photo archive**: attach the front and back of a document; stored encrypted locally.
- **Data tables**: attach an xlsx / csv / json file and reference fields from the note with `[column]`, compute values with `{formula}` (addition, subtraction, multiplication, division, rounding, ceiling, floor).
- **Feishu push**: a background sender delivers the reminder card to your group bot.
- **Batch creation workbooks**: fill in a workbook template and let the Agent create many reminders at once (see "Batch creation workbooks" below).

## Configure the Feishu webhook

1. Add a **group bot** to your Feishu chat and copy its webhook address.
2. Open the Mini App's **Settings**, paste the webhook address, and enter the signing secret if the bot uses signature verification.
3. Click **Send test** to verify.

The webhook address and secret are encrypted with a local master key before they are saved. They never appear in logs and are never echoed back to the page in clear text.

## Background sender (Windows only)

Push delivery relies on the Windows Task Scheduler. Installing it creates a per-user scheduled task named `万能提醒-后台发送器` that runs the sender every 10 minutes and on every logon.

On macOS and Linux the Mini App itself works, but **background push is unavailable** — installing the scheduled task reports that only Windows is supported — so you have to trigger a send manually from the interface.

## Talk to it (MCP)

The Mini App exposes 22 MCP tools to the Agent:

- **Reminders**: `list_reminders`, `get_reminder`, `create_reminder`, `update_reminder`, `create_reminders_batch`, `archive_reminder`
- **Notes and data tables**: `preview_note`, `set_reminder_data_file`, `set_reminder_data_source`
- **Photos**: `list_reminder_photos`, `get_reminder_photo`, `attach_reminder_photo`
- **Delivery, check-ins and completion**: `list_due_reminders`, `ack_delivery`, `check_in`, `complete_reminder`, `get_health_progress`, `list_incomplete`
- **Holidays**: `get_holidays`, `import_holidays`
- **Connection and UI launch**: `get_ui_launch_info`, `set_remote_connection`

You can simply ask "what is expiring soon" or "note my passport expiry date and lead time", and the Agent will drive these tools for you.

`get_reminder_photo` returns the original bytes of a stored photo, but only into the conversation that called it. Chat transports such as Feishu can carry text only, not images.

## Batch creation workbooks

For bulk entry there are three Chinese and three English workbook templates. They ship with the plugin in the `miniapp/templates/` folder (file names use hyphens only so the plugin package stays portable):

| Kind | Chinese template | English template |
| --- | --- | --- |
| Documents / general | `Add-Reminder-Template-zh-CN.xlsx` | `Add-Reminder-Template.xlsx` |
| Health check-ins | `Add-Health-Reminder-Template-zh-CN.xlsx` | `Add-Health-Reminder-Template.xlsx` |
| Countdowns | `Add-Countdown-Reminder-Template-zh-CN.xlsx` | `Add-Countdown-Reminder-Template.xlsx` |

The same six workbooks are also kept in the project's `doc/` folder under their original names: `新增提醒模板.xlsx`, `新增健康提醒模板.xlsx`, `新增倒计时提醒模板.xlsx`, `Add Reminder Template.xlsx`, `Add Health Reminder Template.xlsx`, `Add Countdown Reminder Template.xlsx`.

Fill in the workbook that matches the reminders you need and send it back to the Agent; it reads the blocks and calls `create_reminders_batch` to create them all. The language follows the interface language setting (`uiLang`): English interface → English template, Chinese interface → Chinese template.

## Privacy note

Photo originals are displayed directly in the conversation. Delete that conversation when you are done — on the phone and on the desktop both count. If you already downloaded an image to your phone, delete that copy too.

## Tested environment

- MiniMax Code 3.1.30 on Windows 11
- Node.js v24.13.1
- The client page was exercised in the MiniMax Code side panel and in a detached window: creating and editing reminders, setting avoidance and recurrence rules, uploading and deleting photos, attaching a data table, saving the Feishu webhook, sending a test card, and reading and writing reminders and photos through the MCP tools.
- The background sender was triggered by the Windows scheduled task and successfully delivered a Feishu card.

## Data & access

**Files read and written**

- Master key: `%LOCALAPPDATA%\万能提醒\master.key` on Windows; `~/.wanneng-tixing/万能提醒/master.key` elsewhere.
- Settings: `settings.json` (webhook configuration, `uiLang`, custom weekend days and the rest) and the cloud-connection details in `remote.json` sit next to the master key in the same local folder (`%LOCALAPPDATA%\万能提醒\` on Windows, `~/.wanneng-tixing/万能提醒/` elsewhere), so they stay on this machine and are not synced. A legacy `settings.json` left in the data directory is migrated there automatically on start-up.
- Data-root configuration: `%LOCALAPPDATA%\万能提醒\data-root.txt`. When this file exists and is not empty, the data root is taken from the path inside it, which lets you point the data at a synced folder.
- Under the data root (Windows default `Documents\万能提醒`, elsewhere `~/万能提醒`): the `data/` folder with the JSON data files `reminders.json`, `holidays.json`, `deliveries.json`, `checkins.json` and `completions.json`; `data/photos/` (encrypted photos); `data/files/` (data tables attached to reminders); `tools/` (a copy of the sender scripts and the scheduled-task launch scripts); `backups/` (automatic backups of the JSON data files).
- Read-only, bundled with the plugin: `miniapp/node/holiday-presets.json` (the holiday preset library).

**Written outside `context.dataDir`**: yes. Durable state is deliberately kept at the paths above rather than in the Mini App's `context.dataDir`, because the scheduled task has to reach the same data independently of the Mini App runtime, and `context.dataDir` has an opaque location that may change. Every JSON data file is written atomically, via a temporary file that is then renamed over the target. Backups are written into timestamped directories under `backups/`.

**Network hosts**: `open.feishu.cn` (the Feishu group-bot webhook, https only). No outbound request is made while no webhook is configured.

**Spawned processes**: `schtasks.exe` (create / query / delete the scheduled task), `wscript.exe` and `powershell.exe` (launch the sender without a console window), `node.exe` (the standalone sender script), and `where.exe` (locating the Node runtime).

**Agent turns**: none. The package declares no `permissions.agent`.

**Conversations read**: none. The package declares no `permissions.session`.

**Tools called**: the Mini App does not call other tools through `context.tool` and declares no `permissions.tool`. It exposes the 22 MCP tools listed above to the Agent through `mcpEndpoints`.

**Microphone / camera**: not used.

**System notifications**: not used.

**Host navigation read**: not used.

**File extensions handled**: tables `.xlsx`, `.csv`, `.json`; photos `.jpg`, `.png`, `.webp`, `.gif`, `.bmp`.

**Where state is stored**: see "Files read and written" above. Photos are encrypted with the master key under `data/photos/`; the Feishu webhook address and secret are encrypted into `settings.json`.

## License

MIT — see [LICENSE](LICENSE).
