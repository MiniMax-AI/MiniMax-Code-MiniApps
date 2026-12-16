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
  - **WASM (default)** — the RDP stack (IronRDP) runs in the page as WebAssembly. No external process, no guacd, works on a fresh machine. The server certificate is pinned on first connection (see *Server identity* below), and **no credential is filled in**: the session lands on the remote logon screen and you type the password there.
  - **guacd (fallback)** — for hosts the built-in engine cannot reach, the Node side opens a Guacamole protocol connection to a guacd endpoint you configure and relays the screen, keyboard, mouse and clipboard. guacd authenticates inside the Node process, so this engine can log in to a host that requires NLA; it also validates the server certificate unless you allow untrusted certificates for that host.
- **VNC** — noVNC in the page, with a small RFB relay in Node (VNC authentication, including the None/VeNCrypt-free cases the page cannot do itself).
- **Host inventory** — add, edit, favourite, duplicate and delete hosts; per-type default ports (22 / 3389 / 5900); last-connected timestamp.
- **Credential vault** — passwords and private keys encrypted with AES-256-GCM under a key file in the plugin's own data directory.
- **Ask Agent** — select terminal output or pick a failed session, and send it to an Agent turn with an optional model picker; the reply can be copied out. A second button puts the prompt into the chat composer so you send it yourself.
- **Clipboard** — in-app paste/copy, plus remote clipboard over the RDP and VNC channels.
- Light/dark theme that follows the Host appearance, with a manual override.

## Requirements

- MiniMax Code **3.1.20 or later** (the package declares `permissions` and `engines.mcode >= 3.1.20`; older clients reject the package).
- SSH and VNC need nothing else. The WASM RDP engine needs nothing else either.
- The **guacd** engine needs a reachable `guacd` (Guacamole proxy) — for example `guacd` 1.6.0 on `127.0.0.1:4822`, which is the default. The app does not install or start guacd. **guacd 1.6.0** (with FreeRDP 2.11.7) is the version tested end to end; older 1.5.x releases were not verified (a 1.5.5 package crashed in libguac during frame encoding in our test VM).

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
- **RDP, Windows 11 target over guacd (NLA required)**: a real Windows 11 host on a private LAN whose RDP requires NLA (`TLS`-only X.224 negotiation is refused with `HYBRID_REQUIRED_BY_SERVER`; `TLS|CredSSP` negotiates `CredSSP/HYBRID`), with a self-signed RDP certificate (CN = computer name, no SAN). guacd 1.6.0 + FreeRDP 2.11.7 in a Linux VM, `ignore-cert=false`. With that certificate installed in the guacd host's system CA store and the host addressed by its certificate name, the session logs in over NLA and shows the Windows desktop. With the certificate not trusted the connection is refused (guacd: `Certificate validation failed`, `SSL/TLS connection failed (untrusted/self-signed certificate?)`; the app shows "RDP 服务端证书校验未通过"). With the certificate trusted but the host addressed by IP it is refused for name mismatch (guacd: `CERTIFICATE NAME MISMATCH`). With the per-host untrusted-certificate switch on it connects and shows the warning band (`ignore-cert=true` is sent only then).
- **RDP, Windows target with the built-in WASM engine**: a **manual test by the project owner** (2026-12-16, Windows 11, NLA off) reached the Windows logon screen; it was not an automated run. Against the NLA-required host above the built-in engine fails before any logon screen or certificate prompt: the server refuses the TLS-only negotiation and resets the connection, and the app shows "连接被对端重置" (raw: "内建引擎连接失败：TLS 握手失败：read ECONNRESET").
- **VNC**: x11vnc on Linux, VNC password authentication, keyboard and mouse.

Not verified:

- **Other Windows targets.** One Windows 11 host was tested (NLA required via guacd; a manual logon-screen test with NLA off via the built-in engine). Windows Server, Windows 10 and other builds were not tested; the tested host's edition/build was not read (connection-side testing only).
- **guacd 1.5.x and other guacd builds.** Only guacd 1.6.0 with FreeRDP 2.11.7 was exercised.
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
| `known-hosts.json` | Pinned server identities: for each `host:port`, the algorithm and SHA-256 fingerprint of the SSH host key or RDP certificate the user accepted. No secrets |

**The vault has no master password and no lock state.** The key sits next to the ciphertext, so anyone who can read the data directory can decrypt the stored credentials. It only stops the secrets from being readable as plain text in a backup, a sync folder, or a screenshot of the directory. Treat the data directory as being as sensitive as the credentials themselves.

Host inventory export is served as a normal HTTP download from the page, so the file only appears where you choose to save it.

### Server identity (host keys and certificates)

Both remote protocols identify the machine they reached, and the decision is made **in the Node process**, before any credential is offered.

- **SSH** — the ssh2 client runs with `hostVerifier`, so `ssh-ed25519` / `rsa-sha2-*` host keys (whatever the server offers) are checked on every connection. The first time a host is reached, the key exchange is **paused** and the page asks you to confirm the algorithm and the `SHA256:…` fingerprint; nothing is authenticated until you answer.
- **RDP, built-in engine** — this side terminates TLS, so it reads the server certificate and pins it the same way: first use asks, a later change is refused.
- The answer is stored in `known-hosts.json` per `host:port`. A later connection must present the same fingerprint:
  - **same fingerprint** — connects, no question;
  - **different fingerprint** — refused, with the recorded and the presented fingerprint in the message, and the pin is not overwritten. This is what a man-in-the-middle looks like; it is also what a reinstalled server or a renewed certificate looks like.
- **Replacing a pin is a separate, deliberate action**: host editor → *已钉住的主机身份* → **重置指纹**. Only after you confirm the machine really changed does the next connection ask again.
- Refusing a question (or letting it time out after 150 s) ends that connection and stores nothing.
- **RDP, guacd engine** — guacd performs the TLS handshake, so the certificate policy is the `ignore-cert` parameter. It is **off by default**, i.e. guacd validates the certificate and a self-signed one fails the connection. Per host there is an explicit switch, **允许不受信任的服务端证书（仅 guacd 引擎）** (`allowUntrustedCert`), and while it is on the RDP panel shows a warning band saying the server identity is unconfirmed. It does not affect the built-in engine, which pins instead. When validation is on, guacd checks the certificate against the OS trust store of the machine running guacd and compares the address dialled with the certificate name: a Windows RDP certificate is self-signed with only `CN = computer name` (no SAN), so the connection fails until the certificate is trusted there **and** the host is addressed by that name (see *Using guacd with a Windows host that requires NLA*). A certificate failure aborts the TLS handshake before credentials are sent to the RDP server; guacd does not read `known-hosts.json`.
- A certificate chain that Node trusts against the system store (i.e. CA-signed) is accepted and pinned without a prompt. Self-signed RDP certificates, which is what Windows and xrdp ship, always ask.

### Using guacd with a Windows host that requires NLA

Windows RDP hosts that require NLA must use the **guacd** engine. The built-in engine connects with no credential (CredSSP stays off) and, against such a host, fails before the logon screen without asking for a certificate confirmation.

With the per-host **允许不受信任的服务端证书（仅 guacd 引擎）** switch off (the default), the gateway sends `ignore-cert=false`: guacd validates the RDP server certificate against the OS trust store of the machine running guacd and compares the address dialled with the certificate. Windows RDP hosts use a self-signed certificate (`CN = computer name`, no SAN) that no trust store knows, so the connection fails with a certificate error until you trust that one certificate and address the host by its name:

1. **On the Windows host**, read the RDP certificate and export its public part: `Get-ChildItem 'Cert:\LocalMachine\Remote Desktop'` → `Export-Certificate -Cert <cert> -FilePath rdp-host.cer`; note its SHA-256 fingerprint.
2. **On the guacd host** (Debian/Ubuntu): `sudo install -m 0644 rdp-host.cer /usr/local/share/ca-certificates/rdp-host.crt`, then `sudo update-ca-certificates`. Check `openssl x509 -in /etc/ssl/certs/rdp-host.pem -noout -fingerprint -sha256` against step 1 and `openssl verify -CAfile /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/rdp-host.pem`. RHEL/Fedora: copy to `/etc/pki/ca-trust/source/anchors/` and run `update-ca-trust extract`. In a container, do this in the image — files copied into a container are lost when it is recreated. To undo: remove the file and run `update-ca-certificates --fresh`.
3. **Address the host by the certificate name**: set the AirTerm host address to the computer name in the certificate's CN (not the IP address) and map it on the guacd host, e.g. add `<host-ip> <computer-name>` to `/etc/hosts`. An IP address does not match this certificate (no SAN) — the connection is refused with `CERTIFICATE NAME MISMATCH` even when the certificate is trusted.

If guacd runs in WSL2, in Docker, or on another machine: from guacd, `127.0.0.1` is guacd itself. Point AirTerm's guacd address/port at the reachable endpoint (guacd listens on loopback by default; start it with `-b 0.0.0.0` or set `bind_host` in `guacd.conf`), give guacd a reachable address for the Windows host (the Windows host's vEthernet address for WSL2, `host.docker.internal` for Docker Desktop, the LAN address for a remote host), and allow that source subnet to TCP 3389 on Windows. With the switch on, `ignore-cert=true` is the only way the certificate check is skipped, and the RDP panel keeps the warning band visible.

### Credentials

**No credential reaches Client JavaScript.** The vault is read inside the Node process and used there:

- **VNC** — the relay completes the RFB security handshake itself and shows the page an already-authenticated stream.
- **RDP, guacd** — the password is passed to guacd over the local guacd connection.
- **RDP, built-in engine** — the credential is not used at all. CredSSP/NLA would have to be completed by the page, which means handing it the password, so instead the session connects with no credential and you type the password into the remote logon screen (it goes straight into the remote session and never through this app's API). The panel says so permanently. A host that requires NLA before showing a logon screen needs the guacd engine.
- **SSH** — the password or private key is decrypted into memory, handed to ssh2, and dropped from the session record as soon as the tunnel starts.
- Only once, and only for the built-in engine's username pre-fill, does the page receive a *username* (host inventory data, not a secret).

### Network

- The Node process opens **outbound TCP** to the address and port you entered for each host (defaults 22 for SSH, 3389 for RDP, 5900 for VNC), and — only when the `guacd` engine is selected — to the guacd endpoint you configured (default `127.0.0.1:4822`).
- For the built-in RDP engine the connection becomes **TLS to the RDP host itself** (`minVersion`/`maxVersion` TLS 1.2, because Windows' auto-generated RDP certificate is invalid for TLS 1.3). That is where the server certificate is read and the identity is decided; the connection only continues once it is accepted. The certificate then travels to the in-page engine in the RDCleanPath response (`certChain`), which uses it to continue this same RDP connection. Authentication does not happen there: the built-in engine fills in no credential and does not run CredSSP (`enable_credssp` stays off and the password field is empty), so you type the password on the remote logon screen. Nothing is sent to the RDP server before the identity is accepted.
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

- macOS hosting is unverified; Windows was tested on one Windows 11 host only (see above).
- The guacd engine requires a guacd you provide; there is no bundled proxy.
- Credentials are encrypted but not protected by a master password (see "Data & access").
- **The built-in RDP engine cannot do NLA/CredSSP.** It would need the password in the page, which this app does not do. It reaches hosts that present a logon screen (NLA off or "RDP Security Layer"); against a host that requires NLA it fails before the logon screen (the server refuses its TLS-only negotiation) and the host has to use the guacd engine, where the credential stays in Node.
- **Server identity is pinned per `host:port`, not per host record.** Renaming, duplicating, exporting or re-importing a host keeps its pin — that is deliberate — and deleting the host record leaves the pin behind. A changed fingerprint is always refused until the pin is reset in the host editor.
- **guacd's certificate check is guacd's own.** With `ignore-cert` off, the verdict comes from the CA store of the machine running guacd and the name check uses the address dialled, so a self-signed certificate (xrdp, Windows) fails there until you import that certificate into guacd's CA store and address the host by its certificate name, or turn the per-host switch on (see *Using guacd with a Windows host that requires NLA*).
- **A first connection waits for you**: up to 150 s. If the question is never answered the connection is dropped and nothing is pinned, so the next attempt asks again.
- **VNC is not covered by this**: RFB has no server identity to pin, and its stream is not encrypted (see the permanent warning in the app).
- Session restore brings back the tab list, not the connection: a reload reconnects, it does not resume a live session.
