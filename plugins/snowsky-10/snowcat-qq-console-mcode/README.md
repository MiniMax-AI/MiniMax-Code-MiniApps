# SnowCat QQ Console

A MiniMax Code Mini App that controls a **SnowCatQQ** portable QQ runtime and its OneBot/MCP endpoint on Windows: start/stop the service, scan a QR code to log in, keep several QQ accounts, browse and manage friends/groups, apply allow/deny rules per contact or group, and configure an AI auto-reply mode that answers QQ messages through a MiniMax Code Agent.

SnowCatQQ is a separate third-party project (`DandanLLab/SnowCatQQ` on GitHub). It is **not bundled** with this package; the bundled `snowcat-qq-setup` Skill installs it for you. Using a third-party injected QQ client carries account risk.

## Requirements

- Windows 10/11 x64.
- MiniMax Code 3.1.20 or later (the package uses `permissions.agent: ["run"]` and an `engines.mcode >=3.1.20` bound).
- The SnowCatQQ service, prepared with the bundled `snowcat-qq-setup` Skill (needs Git, Node.js 22+, npm, and the official QQ **9.9.37-54395** runtime or its installer with 7-Zip).
- The service is expected under `%USERPROFILE%\SnowCatQQ\portable`; set the `SNOWCAT_QQ_HOME` environment variable for MiniMax Code to use another folder.

## Install and open

1. Copy this package folder into MiniMax Code's local plugin location (or install the plugin package from the community repository), then enable **SnowCat QQ Console** in Plugins.
2. Ask the Agent to install the SnowCatQQ service (it uses the bundled `snowcat-qq-setup` Skill and its `setup-snowcat.ps1` script), or run that script yourself:
   `powershell -NoProfile -ExecutionPolicy Bypass -File "<plugin-root>\skills\snowcat-qq-setup\scripts\setup-snowcat.ps1"`
3. Open the Mini App (for example ask "Open SnowCat QQ Console"). On the **Overview** tab click **Start**, then in the **Account** tab scan the QR code with mobile QQ and confirm. The service logs in and the OneBot MCP endpoint comes up on `127.0.0.1:3002`.

## What you can do

- **Overview**: service status, QQ account, MCP endpoint/tool count, process count, auto-reply status, inject log, Restart/Start/Stop.
- **Contacts** (after QQ login): friends and groups lists with search and refresh; per-contact/group policy **Default** (follow reply strategy), **Allow** (always trigger auto-reply even if the strategy would skip it), **Deny** (never auto-reply); edit friend remark; delete friend; list group members; set member card; ban member for N seconds or lift the ban. Requires the QQ account to have the needed permissions for group operations.
- **Account**: current account and login phase; QR login card with **Refresh QR code**; saved account list (QQ number + optional label, add/remove, **Switch login** restarts SnowCatQQ with `-q <uin>`; if no saved quick login exists on this PC the QR card appears); **Log out** stops SnowCatQQ and disconnects the session.
- **Reply mode**: two presets. **Simple** configures only the auto-reply strategy. **Custom** adds reply style (brief / normal / detailed), reply format (plain text / quote original message) and an **extra prompt** appended to the auto-reply prompt. Strategies: off, all messages, private chats only, group @-mentions only. A per-contact **Allow** overrides the strategy; **Deny** blocks the contact.
- **Auto-reply engine**: while the service is running, the Node service listens to the OneBot event stream on the local MCP endpoint. Each eligible message gets one Agent turn with a prompt that contains the sender/chat info, the message text clearly marked as untrusted data, and (in custom mode) the style instruction and extra prompt. The Agent's final text is sent back to the chat through OneBot. Agent tool permission requests appear at the top of the page for the user to **Allow once** or **Deny**; unanswered requests are denied after 180 seconds. A turn that ends with a pending questionnaire is skipped. The first Agent call asks for the Mini App's `agent:run` grant while the page is open (choose **Always allow** to keep auto-reply working after closing the page).

## Limitations

- Windows only; SnowCatQQ v6.0.0 and QQ **9.9.37-54395** are pinned together. A newer QQ build or a different SnowCatQQ version may break the bundled setup script; it fails loudly when its patch anchors do not match.
- Do not save OneBot network settings from the SnowCat WebUI: in v6.0.0 that form drops `mcpServers`. Edit `config/onebot11_<uin>.json` directly on disk and restart the service.
- The setup script copies the installed QQ runtime into the portable folder under `%USERPROFILE%\SnowCatQQ\portable`; the system QQ installation is untouched. QQ's own account data under `Documents\Tencent Files` is shared with the normal QQ client and is not modified by this Mini App.

## Tested environment

- MiniMax Code 3.1.27 on Windows 11 x64 (10.0.26300), Node.js 26.14.0, SnowCatQQ v6.0.0, QQ 9.9.37-54395.
- Acceptance exercised: publish/install and open of the Mini App; Node runtime checks of `/api/status`, `/api/settings` (read/write/persist across restart), `/api/accounts` add/list/remove, `/api/contacts/policy` validation, `/api/qr` (PNG served to the page via fetch); Browser checks of the four tabs, starting the service into the QR-login state, QR image rendering and its refresh button, Reply mode switching between Simple and Custom (custom block shows/hides), strategy left at "off", Contacts tab not-logged-in notice, and no console errors or failed requests.
- Not verified in acceptance (need a QQ account logged in by QR scan, skipped in the test environment): live friend/group lists and contact mutations (remark, delete friend, card, ban), multi-account switching, and an end-to-end auto-reply turn.

## Data & access

- **Files read**: inside the SnowCatQQ root (`%USERPROFILE%\SnowCatQQ\portable` or `SNOWCAT_QQ_HOME`): `SnowCat.9.9.37-54395.Shell/config/webui.json` (local WebUI token; read in Node only and never sent to the page or logs), `SnowCat.9.9.37-54395.Shell/cache/qrcode.png` (login QR image), `SnowCat.9.9.37-54395.Shell/nc-boot.log` (inject log lines shown in the app).
- **Files written**: `settings.json` in the Host-provided `context.dataDir`: reply mode, strategy, style, reply format, extra prompt, per-contact allow/deny policies, saved accounts (QQ number and optional label), last used account, and per-chat Agent session IDs. The setup script additionally writes under the SnowCatQQ root: `SnowCatQQ-src/`, `SnowCat.9.9.37-54395.Shell/` (copied QQ runtime, patched `napcat.mjs`, runtime `node_modules`, default `config/onebot11.json`), and `tools/build/`.
- **Network hosts**: loopback only from the Mini App runtime — `http://127.0.0.1:6099` (SnowCat WebUI API for login state and QR refresh) and `http://127.0.0.1:3002/mcp` (OneBot MCP endpoint for actions and the SSE event stream). The setup script uses `https://github.com/DandanLLab/SnowCatQQ.git` and the npm registry for `express@5.1.0` and `ws@8.18.3`.
- **Spawned processes**: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File <root>\tools\build\snowcat-run.ps1 [-QqUin <uin>]` starts the portable QQ; status and stop use PowerShell `Get-Process QQ | Where-Object { $_.Path -like '*SnowCatQQ*' }` (`Stop-Process -Force` on stop). Arguments are fixed strings or validated digits, never user text through a shell. The setup script runs `git`, `robocopy` or 7-Zip, `node`, and `npm.cmd`.
- **Agent turns**: only when auto-reply is enabled and an eligible QQ message arrives; one `context.agent.run` per message, see above. `permission.requested` events are shown in the page for the user to decide; no permission is approved automatically.
- **Conversations read**: none (no `permissions.session`).
- **Tools / Connectors**: none declared or called by the Mini App; Agent turns run with the Agent's own capabilities, and tool permission requests go to the user.
- **Device**: none (no microphone, camera, or notifications).
- **Host navigation**: not read.

## License

MIT. See `LICENSE`. SnowCatQQ, NapCat, QQ, and MiniMax Code are separate projects with their own licenses; SnowCatQQ is downloaded from its repository at setup time and is not included in this package.
