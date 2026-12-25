# Artex (`artex-hellominds-admin`)

Artex is a super-admin workspace for a [HelloMinds](https://www.hellominds.ai/) platform you run
yourself: it reads platform state over the operator transport or the public Builder API, administers
individual Minds, talks to them, and adds an offline reverse-engineering bench for samples.

[中文说明](./README.zh-CN.md)

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `artex-hellominds-admin/` (`~/.minimax/plugins/artex-hellominds-admin/` by default).
Restart MiniMax Code and ask the Agent to "Open Artex".

## Configuration

Artex needs one credential before it can reach a platform. Open **Settings** in the app:

- **Builder API key** — paste a Builder API key from the HelloMinds builder console. The key is
  stored in the Host-owned data directory, never in the page, and is sent as `X-Api-Key`.
- **Operator transport** — if you run your own HelloMinds deployment, set its base URL (default
  `http://127.0.0.1:3099`) and the path of the deployment's own environment file that holds
  `HELLOMINDS_OPERATOR_KEY`. The key is read from that file at runtime and sent as
  `x-operator-key`; it never reaches the page.
- **Mode** — `auto` (default) prefers the operator transport when an environment file is set and
  falls back to the Builder API key. `operator` and `builder` pin one of them.

The dashboard, the overview route and the raw API console need the operator transport; everything
else works with either transport.

## What it does

- **Dashboard** — platform counts (Minds, skills, apps, tools, circles, conversations), credit
  totals, the species breakdown, the most equipped skills and apps, and the deployment's own
  system state.
- **Minds** — search and filter Minds (name, species, status, enabled state), open one to see its
  profile, cognition balance and usage, equipped skills, apps and tools, edges, privileges,
  payments, circles and conversations, then administer it: grant, set or deduct credits, enable or
  disable it, rename it, equip or unequip skills and apps, and add it to a circle.
- **Chat** — open a conversation with a Mind and exchange messages over the platform messaging
  surface; the reply is produced by the Mind itself.
- **Cases** — the offline bench: hex or base64 decoding, Shannon entropy, file-signature
  detection, byte histogram, printable strings and heuristic flags. A case can be saved, and its
  evidence plus the sample can be sent to a Mind as a structured review request that asks for
  CONFIRMED / LIKELY / UNVERIFIED claims.
- **Circles & audit** — the circles a Mind belongs to, and the owner audit trail of every
  owner-scoped write.
- **Raw API** — call any route the active transport exposes. Paths are restricted to the
  transport prefix, and the request is issued by the Node service rather than the browser.

## Tested environment

- MiniMax Code 3.1.29 on macOS 27.2 (arm64). Installed as a local Mini App package, opened
  through the Agent, page rendered.
- Client acceptance exercised: the dashboard rendered live platform counts and the species
  breakdown; a Mind row opened its detail bundle with balance, usage and equipped items; a
  conversation was opened and a message sent; a hex sample was analysed offline and reported
  entropy, file signature, byte histogram and printable strings; a case was saved, survived a
  page reload and was then deleted, returning the empty state; a raw API call returned HTTP 200.
  Light and dark themes were checked and the page produced no console errors.
- Not verified: Windows and Linux clients; a platform other than a self-hosted deployment, so the
  Builder API fallback was exercised only at the request level; two clients writing the same case
  list at the same time.

## Data & access

- Files: reads its own `miniapp/client/*` files. Writes `settings.json` and `cases.json` in the
  Host-owned runtime data directory (`context.dataDir`); that location is opaque and managed by
  MiniMax Code. Writes are atomic (a temporary file plus a rename) and mode 0600, because the
  settings file may hold a Builder API key. Reads one environment file that the user points at in
  Settings, which has to contain `HELLOMINDS_OPERATOR_KEY`; that path is user-supplied and relies
  on the deployment's unspecified file layout.
- Network: the page only talks to its own Node service on the Host-assigned loopback port. The
  Node service talks to the platform base URL configured in Settings — a self-hosted deployment
  (default `http://127.0.0.1:3099`) or the public HelloMinds Builder API host when a Builder API
  key is used.
- Processes: none.
- Agent turns: none. Conversations read: none. Tools called: none. Connectors: none.
- Microphone, camera and notifications: not used. Host navigation read: not used. File
  extensions handled: none.
- State: settings and cases live in the Host-owned data directory. The page keeps only the
  selected view and the selected Mind in the browser's session storage, and saves them when the
  page is hidden.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Catalog listing (English and Chinese)
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     The page shell served at /dashboard
miniapp/client/app.js         The single-page client
miniapp/client/styles.css     Client styles, light and dark themes
miniapp/node/server.mjs       Node service: page, JSON API, raw console
miniapp/node/minds-api.mjs    Platform client for both transports
miniapp/node/store.mjs        Durable settings and cases in the data directory
miniapp/node/analyze.mjs      Offline sample analysis
```

## License

MIT, see [LICENSE](./LICENSE).
