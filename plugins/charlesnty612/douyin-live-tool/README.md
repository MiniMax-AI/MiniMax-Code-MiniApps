# Douyin Live Control (`douyin-live-tool`)

A live-room control desk for Douyin (抖音) e-commerce streams, running as a Mini App inside
MiniMax Code. After a QR-code sign-in it drives the Douyin live control console on your behalf:
product explainer pop-ups, timed chat messages, comment listening with AI replies, adding products
to the explainer slots, and red-packet drops.

Tasks run only while the Mini App is running. When the Host stops the process or reclaims the page
the tasks stop, and they never resume on their own.

## What it does

| Entry | What it does |
| --- | --- |
| Open console | Opens the Douyin live control console in a controlled browser window |
| Product pop-up | Rotates the selected products into the explainer slot at a chosen interval and order |
| Auto message | Sends prepared messages on an interval, with variants and optional random spacing |
| Auto add to slots | Adds or removes the selected products in the explainer slots in bulk |
| AI reply | Reads live chat text, and on a keyword hit asks the Host's built-in model for a reply; either sends it automatically or leaves it for you to confirm |
| Red packet | Drops a red packet with an amount, a number of shares and a duration tier |
| Auto start / stop | Watches the live status and starts or stops the tasks above when the room goes live or ends |

Two identities are supported and they never share a session: a creator account (巨量百应 / buyin) and
a merchant account (抖店 / fxg). Only one runs at a time.

## Requirements

- **Windows only.** The browser lookup covers Windows install paths only. Other platforms are
  refused at the authorize and connect step.
- Google Chrome or Microsoft Edge installed (the app drives it as a real browser with a persistent
  profile; it does not bundle a browser).
- MiniMax Code 3.1.20 or later (`engines.mcode`).
- No build step and no `npm install`. Third-party runtime code is vendored at
  `miniapp/node/vendor/playwright-core`; deleting that directory leaves a package that cannot start.

## Install and open

1. In MiniMax Code, open the plugin panel and install the complete `douyin-live-tool` directory as a
   local Plugin, keeping its hidden `.minimax-plugin/` folder. The directory root is the package, so
   do not point the importer at a subdirectory.
2. Open "Douyin Live Control" from the Mini App launcher, or ask the Agent to open it. The plugin ID
   is `douyin-live-tool` and the page route is `/dashboard`.

Upstream development repository: https://github.com/charlesnty612/douyin-live-tool

The first run may spend a few minutes downloading the roughly 12 MB vendored browser driver.

## First use

1. Choose the identity (creator or merchant). One at a time.
2. Press **Authorize**. A browser window opens on the Douyin sign-in page; scan the QR code with the
   Douyin app.
3. The console opens in that window once the sign-in completes. Start the tasks you need from the
   Mini App page; each task has its own enable switch and interval.
4. To switch identity, stop the running tasks and disconnect first.

## Tested environment

- MiniMax Code **3.1.21** and **3.1.20** on Windows 11 (build 26200, x64); Node.js 24.22.0 as the
  runtime that executes `miniapp/node/server.mjs`.
- Chrome and Edge on the same machine, each with its own persistent profile per identity.
- Verified at that version:
  - publishing the package from a local directory and loading it from the plugin panel;
  - the page at `/dashboard` rendering all seven entries and the state snapshot pushed over
    server-sent events;
  - the authorize step opening the right console URL for each identity, and the two identities
    keeping separate browser profiles;
  - saving each panel's configuration and restoring it after a page reload;
  - starting and stopping the scheduled tasks and the live-status watcher;
  - the local HTTP boundary: loopback host only, same-origin, JSON body, custom request header,
    1 MB body cap.

## Data & access

### Files

Everything durable lives in the plugin data directory the Host hands to the Node entry
(`context.dataDir`), whose location is owned by the Host.

| Path | Content | Written |
| --- | --- | --- |
| `state.json` | Chosen identity, account list, AI reply configuration (model, prompt, trigger and exclude keywords, rate limit), task and live-watch state | On every change, atomically (temp file in the same directory, fsync, rename), serialized; an unreadable file is renamed to `state.json.corrupt-<timestamp>` and rebuilt instead of being overwritten silently |
| `browser-profiles/<name>__<hash>/` | The Chromium profile for one identity and account: cookies, login state, local storage, cache | By the browser while a session is open |

- Each identity and account gets its own profile directory, named from a readable prefix plus a
  hash of the account id, so two accounts can never share login state.
- "Clear login data" in the page deletes the profile directory of the current identity and account
  only, then verifies that the directory is gone. It is not recoverable.
- Read: the package's own files under `miniapp/`, and `state.json`. The browser lookup checks these
  fixed paths for an executable: `%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe`,
  `%LOCALAPPDATA%\Microsoft\Edge\Application\msedge.exe`, and the matching
  `C:\Program Files` / `C:\Program Files (x86)` locations.
- Not read: workspace files, Host files, the user's conversations, the system credential store.

### Processes

The Node entry launches the installed browser and passes the arguments as an array:

```
<chrome.exe or msedge.exe> --no-sandbox --disable-blink-features=AutomationControlled
```

with a per-account persistent `--user-data-dir` inside `browser-profiles/` and a 1280x800 viewport.
No shell is involved, and no user input is placed in a command line. Nothing else is spawned.

### Network

The Mini App contacts these hosts only, and only through the page it drives:

| Host | Purpose |
| --- | --- |
| `buyin.jinritemai.com` | Creator (巨量百应) sign-in page, live control console |
| `fxg.jinritemai.com` | Merchant (抖店) sign-in page, live control console |
| `compass.jinritemai.com` | E-commerce compass screen, the data source for comment listening |

- The Node process makes no outbound request of its own; it drives the browser and reads the DOM and
  the responses those pages already make. Product and shelf actions use the console page's own
  relative endpoints, in the page context.
- No telemetry, no update check, no analytics, no third-party API keys. The package contains no API
  key, AppSecret, OAuth token or cookie.
- The loaded Douyin pages bring their own scripts and assets from Douyin's domains, as they would in
  any browser.

### Sign-in

Yes, sign-in is by QR code: the app opens the Douyin sign-in page in a visible browser window and you
scan it with the Douyin app. Login state stays in the browser profile on disk. The Node process never
reads cookies, tokens or passwords; the page talks to the console with its own
`fetch(..., { credentials: 'include' })`.

### Host Agent turns

The app declares `agentAccess: ["session.run"]` and uses it for AI replies:

- `context.agent.models()` lists the models available in the current MiniMax Code subscription, so
  the page can offer them as a choice. No external model provider and no API key are involved.
- `context.agent.run()` runs one turn per AI reply. The prompt contains the viewer's comment text
  and nickname, plus your instruction text and keywords. **Do not enable AI reply if you do not want
  chat text sent to that model.**
- If the permission switch is turned off in the plugin details, AI replies fail with
  `NOT_PERMITTED` and are reported in the page; the rest of the app keeps working.

Not used: the user's conversations are not listed or read (no `session.read`), and no MCP or
Connector tool is called (`toolAccess` is absent).

### Other access

No microphone, no camera, no system notifications, no reading of which Host page you are on. The page
does not call `window.mcode` at all; it talks to its own Node entry over the Host's loopback port.

## Known limitations

- **"Unconfirmed" is not "sent".** Douyin gives no provable "message sent" signal, so the app only
  trusts one: the input box is empty right after sending. Anything else is reported as *needs a manual
  check*; it is never shown as sent and never retried, because retrying could post twice.
- That check needs calibration on a real room. If the real console clears the box later than the
  2.5 s window, or not at all, messages will frequently end up as *needs a manual check*. This is a
  deliberate conservative choice.
- Red packets, adding products to the slots, and automatic AI sending all have real, visible effects on
  a live room and were not exercised end-to-end on a production account.
- Only one identity runs at a time. The two identities have separate browser partitions and never
  share login state.

## Credits

This Mini App was developed with the assistance of the MiniMax-M4 model in MiniMax Code.

## License

MIT. See `LICENSE`. The vendored `playwright-core` keeps its own Apache-2.0 license at
`miniapp/node/vendor/playwright-core/LICENSE`.
