# 2FA Authenticator (`miniapp-def027df-a79f-4912-b6f1-7fa8fcf9b901`)

English | [简体中文](README.zh-CN.md)

A local TOTP authenticator for two-factor sign-in on GitHub and other services. Enter the Base32
setup key or paste an `otpauth://` link, and the page shows the current 6-digit code with a live
countdown and a copy button. Codes are computed by a small Python backend that uses only the
standard library. Codes can be saved as named accounts on this computer and reopened later.

## Requirements

- MiniMax Code 3.1.20 or later (the package declares `engines.mcode` and uses
  `window.miniapp.host.ui` to follow the Host theme).
- Python 3 on the same computer. The Node entry looks for a Python 3 executable in the standard
  install locations (`%LOCALAPPDATA%\Programs\Python`, `%ProgramFiles%\Python`, `C:\Python3xx`,
  `C:\Users\*\AppData\Local\Programs\Python`) and on `PATH` (`py -3`, `python`, `python3`).
  Only the Python standard library is used.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `miniapp-def027df-a79f-4912-b6f1-7fa8fcf9b901/` (`~/.minimax/plugins/miniapp-def027df-a79f-4912-b6f1-7fa8fcf9b901/` by default), restart MiniMax Code, and ask
the Agent to open "2FA 验证器". The package can also be installed as a plugin ZIP.

## Usage

1. On GitHub, open **Settings → Password and authentication → Two-factor authentication** and copy
   the **Setup key** (Base32), or paste the `otpauth://totp/...` link decoded from the QR code.
2. Paste it into the input box and choose **生成验证码** (Generate code).
3. Read the 6-digit code, optionally press **复制验证码** (Copy code), and enter it on GitHub.
4. The code refreshes automatically when the time step ends (30 seconds for GitHub).
5. **保存到本机** (Save locally) stores the account on this computer; saved accounts appear under
   **已保存的账户** and can be viewed or removed (two-step confirmation) later.

## Tested environment

- MiniMax Code 3.1.26 on Windows 11 x64 (OS build 10.0.26300), with Python 3.12.10 installed
  per-user. The package targets MiniMax Code 3.1.20 or later.
- Published, opened in the in-app Browser and rendered in the dark theme with no console errors
  and no failed requests.
- Exercised in the page: manual Base32 secret and `otpauth://` link input; validation errors for
  empty, invalid-character and too-short input; the generated code cross-checked against an
  independent Python TOTP computation; RFC 6238 test vectors for SHA1, SHA256 and SHA512 in Python;
  copy status; saving an account; account list persisting across reload; auto-restore of the
  selected account after reload; two-step delete; automatic refresh at the 30-second boundary;
  keyboard submit (Ctrl+Enter) and clear.
- Not verified in the UI: light theme appearance (the Host reported dark theme during testing).

## Data & access

- Files: reads its own files under `miniapp/client/` and `miniapp/node/`; reads and writes
  `accounts.json` in the Mini App's private `dataDir` (saved accounts, including their Base32
  secrets). No other files are read or written.
- Network: no outbound requests. The Node entry calls the Python child process on `127.0.0.1` with
  a random per-process port and a random token.
- Processes: starts one Python child process (`python -B -u miniapp/node/totp_service.py`) for TOTP
  computation; it is terminated in `dispose()`.
- Agent turns: none. Conversations read: none. Tools or Connectors called: none.
- Microphone, camera, notifications: none. Host navigation read: none. File extensions handled: none.
- State: saved accounts (name, secret, digits, period, algorithm, issuer, account, timestamps) are
  stored in `accounts.json` under `context.dataDir`. Browser `localStorage` holds only the
  selected account id as a view preference.
- Page APIs: calls `window.miniapp.host.ui.getState()` and `host.ui.subscribe()` when available to
  follow the Host theme; nothing else from `window.miniapp`.

## Files

```text
.minimax-plugin/plugin.json    Plugin manifest
package.json                   Mini App declaration
miniapp/miniapp.json           Payload roots, Node entry, page route, engines bound
miniapp/client/index.html      Page served at /totp
miniapp/client/styles.css      Theme variables and layout
miniapp/client/app.js          Page logic: input, countdown, copy, saved accounts
miniapp/node/server.mjs        Node entry: HTTP server, account store, Python proxy
miniapp/node/totp_service.py   Local Python HTTP service (stdlib only)
miniapp/node/totp_core.py      RFC 6238 TOTP and otpauth:// parsing (stdlib only)
icon.png                       Plugin icon
catalog.json                   Catalog metadata
README.md / README.zh-CN.md    Documentation
LICENSE                        MIT License
```

## License

[MIT](./LICENSE)
