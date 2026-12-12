# AirTerm

A terminal and remote-desktop console that runs inside MiniMax Code: keep SSH, RDP and VNC hosts in one list, connect to any of them, and use the terminal or the remote desktop without leaving the conversation. When a connection fails or an error is hard to read, **Ask Agent** hands the relevant text to a MiniMax Code Agent turn so the Agent can explain it.

## Screenshots

All screenshots use synthetic data: hosts sit on documentation-range addresses (RFC 5737) or a loopback demo target, accounts are `demo`, and no real host, account or credential appears in any of them.

![Host inventory: SSH, RDP and VNC entries, with the engine each RDP host will use](docs/screenshots/01-hosts.png)

![SSH session: the in-page terminal with its PTY size and a session tab above the workspace](docs/screenshots/02-ssh-terminal.png)

![RDP through the built-in WASM engine: the remote desktop renders in the page and reaches a Windows logon screen, with no guacd and no external process](docs/screenshots/03-rdp-wasm.jpg)

![VNC session: noVNC in the page, above the permanent plaintext-transport warning and the clipboard panel](docs/screenshots/04-vnc.png)

![Ask Agent: the request text you can edit before sending, and the model picker filled from agent.models()](docs/screenshots/05-ask-agent-models.png)

![Ask Agent: the run timeline, one row per event - turn start, each tool with its duration and outcome, the committed message and the turn result](docs/screenshots/06-ask-agent-trace.png)

## What it does

- **SSH** — full terminal in the page (xterm.js), password or private key (with optional passphrase), PTY resize, per-session tabs.
- **RDP** — two interchangeable engines:
  - **WASM (default)** — the RDP stack (IronRDP) runs in the page as WebAssembly. No external process, no guacd, works on a fresh machine.
  - **guacd (fallback)** — for hosts the built-in engine cannot reach, the Node side opens a Guacamole protocol connection to a guacd endpoint you configure and relays the screen, keyboard, mouse and clipboard.
- **VNC** — noVNC in the page, with a small RFB relay in Node (VNC authentication, including the None/VeNCrypt-free cases the page cannot do itself).
- **Host inventory** — add, edit, favourite, duplicate and delete hosts; per-type default ports (22 / 3389 / 5900); last-connected timestamp.
- **Credential vault** — passwords and private keys encrypted with AES-256-GCM under a key file in the plugin's own data directory.
- **Ask Agent** — select terminal output or pick a failed session, and send it to an Agent turn with an optional model picker; the reply can be copied out. A second button puts the prompt into the chat composer so you send it yourself.
- **Clipboard** — in-app paste/copy, plus remote clipboard over the RDP and VNC channels.
- Light/dark theme that follows the Host appearance, with a manual override.

## Requirements

- MiniMax Code **3.1.20 or later** (the package declares `permissions` and `engines.mcode >= 3.1.20`; older clients reject the package).
- SSH and VNC need nothing else. The WASM RDP engine needs nothing else either.
- The **guacd** engine needs a reachable `guacd` (Guacamole proxy) — for example `guacd` 1.6.0 on `127.0.0.1:4822`, which is the default. The app does not install or start guacd.

## Install and open

1. Install the package in MiniMax Code (plugin marketplace / local install), then open **AirTerm** from the plugin list or ask the Agent to open it.
2. Add a host: name, type (SSH / RDP / VNC), address and port, username, and a credential (password or private key).
3. Press **Connect**. Sessions open as tabs above the workspace.
4. RDP: if the built-in engine fails against your host, switch **Settings → RDP engine** to `guacd` and set the guacd address and port.

## Tested environment

Tested by the author on:

- **MiniMax Code 3.1.24.185** on **Windows 10.0.26300** (x64, Electron 42) — the package installs, opens and runs.
- **SSH**: an OpenSSH server on Linux, password authentication and private-key authentication (with and without passphrase), PTY resize, disconnect/reconnect.
- **RDP, WASM engine**: a Linux **xrdp** session — the desktop renders, keyboard and mouse work, the session resizes.
- **RDP, guacd engine**: guacd 1.6.0 (built from source) → xrdp, including the "reconnect" resize method.
- **VNC**: x11vnc on Linux, VNC password authentication, keyboard and mouse.

Not verified:

- **Windows as the RDP target.** Every RDP test ran against a Linux xrdp host; a Windows Server / Windows 10 RDP target was not available. NLA/CredSSP against a real Windows host is therefore untested.
- **macOS** as the host operating system.
- **guacd on a remote machine** (all guacd runs used a local endpoint), and **guacd with TLS**.
- **Agent tool approvals**: on 3.1.24 the `agent:run` grant is on by default and no approval request is produced, so the allow-once / deny path in the Ask Agent overlay has not been exercised.

## Data & access

### Files read and written

Everything lives in the plugin's own data directory (`context.dataDir`, managed by the Host). No file outside it is read or written, and the location is treated as opaque.

| File | Contents |
| --- | --- |
| `hosts.json` (+ `hosts.json.bak`) | Host inventory: name, type, address, port, username, credential reference, favourite flag, last-connected timestamp |
| `settings.json` | RDP engine choice, guacd address/port, RDP geometry and colour depth, resize method, reconnect backoff |
| `sessions.json` | Which session tabs were open, so a reload can restore the list (no terminal contents) |
| `credentials.enc.json` | Passwords and private keys, AES-256-GCM encrypted |
| `vault.key` | The 256-bit key for the file above, hex, mode `0600` |

**The vault has no master password and no lock state.** The key sits next to the ciphertext, so anyone who can read the data directory can decrypt the stored credentials. It only stops the secrets from being readable as plain text in a backup, a sync folder, or a screenshot of the directory. Treat the data directory as being as sensitive as the credentials themselves.

Host inventory export is served as a normal HTTP download from the page, so the file only appears where you choose to save it.

### Network

- The Node process opens **outbound TCP** to the address and port you entered for each host (defaults 22 for SSH, 3389 for RDP, 5900 for VNC), and — only when the `guacd` engine is selected — to the guacd endpoint you configured (default `127.0.0.1:4822`).
- The page never dials those hosts. It opens **same-origin WebSockets** (`/ws/ssh/…`, `/ws/vnc/…`, `/ws/rdp/…`, `/ws/rdp-wasm/…`) on the Mini App's own listener, and Node relays bytes.
- The local listener is a `node:http` server bound to `context.listen.host` / `context.listen.port`. It serves the page, the static payload, the `/api/*` routes and the WebSocket upgrade.
- No telemetry, no analytics, no update check, no request to any other host.

### Spawned processes

- **`icacls`** — Windows only, best effort, to remove ACL inheritance and grant the current user access to `vault.key` (`/inheritance:r /grant:r <user>:F`, 4 s timeout). Failures are ignored.
- Nothing else is spawned. SSH runs in-process from the bundled `ssh2` library; there is no `ssh` binary, no shell, and no `node_modules`.

### Agent turns

- The manifest declares `permissions.agent: ["run"]`.
- **Ask Agent** sends the text you selected (plus the host name and connection status) to one Agent turn in this Mini App's own session through `window.miniapp.agent.run`, with a model chosen in the picker (`agent.models()`); the reply streams into the overlay. A second button uses `host.composer.append` instead, so you send the prompt yourself.
- **No conversations are listed or read**: `permissions.session` is not declared. Agent turns spend the user's own model quota, and whatever the Agent is allowed to do by the user's rules applies to them.

### Nothing else is used

No microphone, camera or notifications (`navigator.mediaDevices`, `new Notification`); no Host navigation reads; no Connectors, MCP tools or `context.tool` calls; no `fileHandlers` and no file extensions claimed.

### Clipboard

Clipboard access is deliberately limited to what needs no browser permission:

- **Read**: only through a `paste` event, i.e. you press Ctrl+V in the app, and the app then fills the paste box.
- **Write**: only through `document.execCommand('copy')`, into an in-app text area or the remote clipboard channel.
- RDP and VNC clipboard channels relay plain text between the remote session and those in-app boxes.

### Client-side storage

One `localStorage` key, `airterm.theme`, holding the light/dark override. Nothing else is stored in the browser.

## Third-party components

Bundled inside the payload; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for the full attribution.

- **noVNC** — MPL-2.0 (core), with its BSD-2-Clause / BSD-3-Clause parts and bundled pako (MIT), plus OFL-1.1 font licences. MPL-2.0 file headers are kept intact.
- **Apache Guacamole client (`guacamole-common-js`)** — Apache-2.0.
- **IronRDP (`rdp_client.js` + `.wasm`)** — MIT.
- **xterm.js** (+ fit addon) — MIT.
- **ssh2** — MIT, bundled into one `.cjs` file.

## Limitations

- RDP against a real Windows host and macOS hosting are unverified (see above).
- The guacd engine requires a guacd you provide; there is no bundled proxy.
- Credentials are encrypted but not protected by a master password (see "Data & access").
- Session restore brings back the tab list, not the connection: a reload reconnects, it does not resume a live session.
