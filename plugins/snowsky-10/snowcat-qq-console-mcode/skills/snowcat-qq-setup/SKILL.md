---
name: snowcat-qq-setup
description: Set up or repair the third-party SnowCatQQ service (portable QQ 9.9.37-54395 with an OneBot MCP endpoint on 127.0.0.1:3002) used by the SnowCat QQ Console Mini App on Windows. Use when the SnowCat QQ Console cannot find the service, the QQ runtime, or its MCP endpoint, or when the user asks to install, repair, or reinstall the SnowCat QQ backend.
---

# SnowCat QQ service setup

SnowCat QQ Console controls a **SnowCatQQ** portable QQ runtime: a community fork of NapCat that injects into the official QQ 9.9.37-54395 Windows client and exposes OneBot v11 plus an MCP server (Streamable HTTP, default `http://127.0.0.1:3002/mcp`). The Mini App does not bundle SnowCatQQ; this Skill installs it from its GitHub repository into a fixed folder.

## Before running

- **Get the user's explicit consent first.** SnowCatQQ is a third-party client that injects into QQ. Automating a personal QQ account violates Tencent's terms and may get the account restricted. Use only the user's own account, only on Windows 10/11 x64.
- QQ build **9.9.37-54395** is required. SnowCatQQ v6.0.0 is pinned to this build; a newer QQ build breaks it.
- Required tools: PowerShell 5.1+, Git, Node.js 22+, npm. Optional: 7-Zip (only when unpacking an official QQ installer).
- The target folder is `%USERPROFILE%\SnowCatQQ\portable` by default. The Mini App reads the `SNOWCAT_QQ_HOME` environment variable when set; if the user needs another folder, set that variable for MiniMax Code too.

## Install

Run the bundled setup script from the plugin root (quote paths that contain spaces):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<plugin-root>\skills\snowcat-qq-setup\scripts\setup-snowcat.ps1"
```

Useful parameters:

- `-Root <dir>`: install folder (default `%USERPROFILE%\SnowCatQQ\portable`).
- `-QqDir <dir>`: existing QQNT install to copy (default `C:\Program Files\Tencent\QQNT`).
- `-Installer <exe>`: official QQ 9.9.37 installer to unpack when no matching QQ install exists (needs 7-Zip); pass `-QqDir ""` with it if the installed QQ is a different version.
- `-SkipNpm`: skip installing `express@5.1.0` and `ws@8.18.3` into the runtime.

What the script changes (all under the install folder):

1. Clones `https://github.com/DandanLLab/SnowCatQQ` (`--depth 1`) into `<Root>\SnowCatQQ-src`.
2. Copies the QQ 9.9.37-54395 runtime to `<Root>\SnowCat.9.9.37-54395.Shell` (system QQ installation is not modified).
3. Copies SnowCatQQ's build tools to `<Root>\tools\build`, patches `snowcat-run.ps1` defaults to those paths and clears its placeholder QQ number.
4. Copies `napcat.mjs` into the runtime root and patches its startup loop so enabled `network.mcpServers` entries start with QQ. `patch-napcat-mcp.mjs` is pinned to SnowCatQQ v6.0.0's minified bundle and exits with an error if the layout differs.
5. Runs `npm install express@5.1.0 ws@8.18.3` into the runtime folder (`napcat.mjs` imports them at runtime).
6. Writes `config/onebot11.json` enabling the MCP server on `127.0.0.1:3002` if the file does not exist.

It does not start QQ, delete chat data, or uninstall anything.

## After install

1. Open the **SnowCat QQ Console** Mini App and click **Start** on the Overview tab.
2. Open the **Account** tab, scan the QR code with mobile QQ and confirm on the phone. The service logs in and the MCP endpoint starts on `127.0.0.1:3002`.
3. Optional: verify the endpoint by POSTing JSON-RPC `initialize` / `tools/list` to `http://127.0.0.1:3002/mcp`.

## Notes and limits

- **Do not save OneBot network settings from the SnowCat WebUI** (`http://127.0.0.1:6099/webui/`). In v6.0.0 its config form strips `mcpServers`, which disables the MCP endpoint after a restart. Edit `config/onebot11_<uin>.json` manually and restart from the Mini App instead.
- The Mini App's auto-reply feature calls the MiniMax Code Agent; its tool permission requests are shown in the app for the user to allow once or deny. Never approve them on the user's behalf.
- To remove SnowCatQQ: stop it from the Mini App first, then delete `<Root>`. The user's regular QQ data under `Documents\Tencent Files` is shared with normal QQ and is not removed.
- Setup script logs are printed to the console. Report failures with the failing step message.
