# MiniApp Market (`miniapp-market`)

English | [简体中文](README.zh-CN.md)

MiniApp Market is a Mini App for the MiniMax Code desktop app. It lists the community MiniApps that
have already been merged into
[`MiniMax-AI/MiniMax-Code-MiniApps`](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps), shows what
each one asks for before you install it, and then installs, updates, uninstalls or rolls back those
plugins on your machine. Ask the Agent to open "MiniApp Market" and the page opens at `/market`.

## What it does

- **Discovers the merged community catalog.** It parses the two generated catalog tables — the
  Chinese one in `README.zh-CN.md` and the English one in `README.md`, each between the
  `<!-- miniapps-catalog:start -->` / `<!-- miniapps-catalog:end -->` markers — and merges them by
  plugin id: Chinese order first, entries that only the English table lists are appended. Every row
  is hydrated from that plugin's own `.minimax-plugin/plugin.json` and `miniapp/miniapp.json`, then
  cached for 15 minutes in `context.dataDir/cache/catalog.json` as an offline fallback and for
  secondary reads. Opening the page fetches the latest catalog live from the repository (and the
  **Sync Latest** button triggers a fresh fetch at any time); if the remote cannot be reached and a
  cached copy exists, it falls back to that cache with a warning. Icons are read from the plugin's
  own repository path only (`.png`, `.jpg`, `.jpeg`, `.webp`) and cached in `context.dataDir/cache/icons/`.
- **Shows what a plugin asks for before installing it.** The detail drawer lists every declared
  permission with a risk tag (high / medium / low), the minimum MiniMax Code version the package
  implies, the bundled capability counts (Skills, MCP servers, Agents, apps, hooks, Host bindings),
  and the plugin's own README in Chinese or English. The `Data & access` section of that README (along with aliases such as `数据与访问`, `数据与权限`, and `隐私与数据安全`) is pulled out of the text and repeated as a highlighted callout above it, and `Tested environment` / `测试环境` is shown the same way. Both callouts switch language with the active Chinese/English README tab and render Markdown cleanly, so the access disclosure is what you read first.
- **Downloads one plugin directory instead of the whole repository.** With git available it runs a
  blobless, single-commit, no-checkout sparse clone into `context.dataDir/repo-cache`, points
  `sparse-checkout` at `plugins/<author>/<plugin-id>` alone, checks that path out, and copies just
  that directory. When git is missing or its download fails, the same install falls back to the
  GitHub REST tree plus `raw.githubusercontent.com` file downloads. The page's Settings panel can pin
  the method to `auto`, `git` or `api`.
- **Manages the local installation.** Install, update and rollback stage the new content beside the
  target, validate it, and swap it in with directory renames; uninstall backs the plugin up, renames
  the directory aside and deletes it. Anything that replaces or removes an installed plugin first
  writes a backup to `context.dataDir/backups/<pluginId>/<backupId>/` (`payload/` plus `meta.json`),
  and rollback restores one of those backups — taking a safety backup of the current install first.
  The number of backups kept per plugin is configurable (1–20, default 5). Plugin mutations are
  restricted to the verified host configuration: MiniMax Code 3.1.26+ on Windows (`403
  HOST_UNSUPPORTED` on other platforms).
- **Protects itself and tracks recent changes.** `miniapp-market` refuses to install, overwrite,
  uninstall or roll back itself (`403 SELF_PROTECTED`), and every mutation records an entry in
  `context.dataDir/pending-restart.json` (filename kept for API compatibility) so the page can show a
  dismissible change-notice banner directing you to the MiniApps page — changes are saved locally
  and take effect immediately without restarting MiniMax Code (if an updated MiniApp is currently
  open, reopen it to load the new version). Confirmation is explicit on the server side: a request
  without `confirmPermissions: true` cannot install, one without `confirm: true` cannot uninstall,
  and a rollback has to name a concrete `backupId`.

Everything happens on one page at `/market`: **Discover** (the community catalog, with search,
category and permission filters), **Installed** (what is on disk, including plugins the catalog no
longer lists), **Updates** (installed versions that are behind the catalog) and **Backups** (every
stored backup, with restore and delete).

## Install

1. Copy the `miniapp-market/` directory — including the hidden `.minimax-plugin/` — into the MiniMax
   Code plugins directory as `miniapp-market/`, e.g. `~/.minimax/plugins/miniapp-market/`.
   (Or in MiniMax Code 3.1.11+, click **Create → Mini App → Import from Git repository** and paste `https://github.com/charlesnty612/miniapp-market`.)
2. Open the **MiniApps** page in MiniMax Code to use it (on older MiniMax Code versions, restart MiniMax Code if the newly copied plugin does not appear immediately).
3. Ask the Agent to open "MiniApp Market" (or "打开 MiniApp 市场").

The plugins directory MiniApp Market writes to is resolved in this order: the `customPluginsDir`
setting, then the Host's own layout around `pluginRoot`, then a `plugins/` folder found beside
`config.yaml` or `v2/` while walking up from `context.dataDir`, then `~/.minimax/plugins`. Settings
shows the resolved path, which rule chose it, and whether git was found; its `customPluginsDir` field
overrides the choice.

## How an install works

1. The page asks for the plugin detail, which carries the README, permissions and minimum version.
2. The confirmation dialog repeats the minimum version and the permission list; confirming sends
   `POST /api/install` with `confirmPermissions: true`.
3. The installer downloads into `<pluginsDir>/.miniapp-market-stage-<pluginId>-<random>/`, validates
   it (manifests, UTF-8, portable paths, no symlinks, at most 1024 files / 16 MiB per file / 64 MiB
   total), backs up the current install when there is one, and swaps directories with renames.
4. The result reports `restartRequired: false` (legacy field kept for API compatibility), and the dismissible change-notice banner points you to the MiniApps page — changes take effect immediately without restarting MiniMax Code (reopen the MiniApp if it is currently open).

## Tested environment

- **MiniMax Code 3.1.26 on Windows 11**, with Node.js 24.22.0 and git 2.55.0.windows.3.
- `miniapp/miniapp.json` declares `"engines": { "mcode": ">=3.1.26" }`, so the Host withholds the Mini App
  on older versions. Because the market writes the Host plugin directory directly, the floor is the
  oldest Host release on which the install/update/rollback flow was verified (3.1.26 on Windows 11),
  not the lower `surface.window` requirement. Plugin mutations also require Windows at runtime;
  other platforms receive `403 HOST_UNSUPPORTED` (browsing remains available).
- Upstream contract validation: `scripts/validate.mjs` (`npm run check`) from
  `MiniMax-AI/MiniMax-Code-MiniApps`, run against `plugins/charlesnty612/miniapp-market/`, passes
  with **0 errors and 0 warnings**.
- Automated test suite (`npm test` -> `node --test tests/*.test.mjs`, run on Node.js 24.22.0 / Windows 11): **214 tests across 31 suites — 213 passed, 0 failed, 1 skipped** (`validateStagedPackage` case-collision test skipped on case-insensitive NTFS):
  - `tests/catalog-parser.test.mjs` (76 tests): catalog table parsing, bilingual merge, permission normalisation and risk tags, minimum-version computation, fence-aware `Data & access` / `Tested environment` / `数据与访问` / `测试环境` extraction and per-language `readme.sections`, cache TTL, offline fallback, icon disk cache.
  - `tests/client-helpers.test.mjs` (7 tests): zero-DOM client permission normalization and risk parity with the backend, `en` / `zh-Hans` i18n key parity, MiniApps immediate-effect notice copy, backend error copy completeness.
  - `tests/config-and-local.test.mjs` (67 tests): URL validation, `fetchText` byte limits and BOM handling, JSON body limits, atomic writes, 4-tier plugins-dir resolution, settings sanitization and token redaction, `pending-restart.json`, SemVer comparison, local plugin scan, backup creation/listing/pruning/deletion, package host-requirement floor.
  - `tests/installer.test.mjs` (33 tests): staged-package validation, real `git` sparse-checkout (`--filter=blob:none --no-checkout --depth=1 --sparse`), GitHub API tree + raw fallback, rate-limit vs non-rate-limit 403 mapping, untrusted catalog URL rejection, self-protection, unverified-platform mutation guard (`403 HOST_UNSUPPORTED`), concurrency guard (`409 MUTATION_BUSY`) including `clearRepoCache`.
  - `tests/server-http.test.mjs` (31 tests): full loopback `start(context)` HTTP round trips across `/market`, allowlisted assets (including `permissions.js`), `HEAD` responses, `/api/bootstrap`, `/api/catalog`, `/api/plugin/:id`, `/api/install` confirmation, update -> backup -> rollback (`BACKUP_NOT_FOUND`) -> uninstall -> delete backup, unverified-platform mutation guard (`403 HOST_UNSUPPORTED`), settings/token scrubbing, cache clear, banner dismiss, and `dispose()` / `AbortSignal` shutdown.
- **Earlier manual desktop verification (Windows 11, MiniMax Code 3.1.25, before the 3.1.26 floor)**: installed and opened `/market`
  in the desktop client; verified live catalog sync on open and via **Sync Latest**, search and
  category/permission filters, bilingual README & `Data & access` summary rendering, plugin install
  flow, and the immediate-effect change-notice banner routing to the MiniApps page.
- **Host-side install/update/rollback verification (Windows 11, MiniMax Code 3.1.26)**: against a
  host profile with 10 existing local plugins and a full SHA-256 baseline, installed the community
  plugin `pomodoro-sit-timer` (v1.0.0, git download), updated it to a local v1.0.1 two-version fixture
  (API download, backup `reason: update`), rolled it back (`restoredVersion: 1.0.0`, safety backup
  `reason: rollback`), and uninstalled it. The Host's own MiniApps list picked up the new plugin,
  showed the updated display name, and reflected the rollback without restarting MiniMax Code (all
  changes visible within 1.5 s); all 10 pre-existing plugin trees stayed byte-identical (SHA-256
  `IDENTICAL`) and no staging leftovers or plugin-state database rows remained after uninstall.
- **Supported and unverified configurations**: installs, updates, uninstalls and rollbacks are
  restricted to MiniMax Code 3.1.26+ on Windows (verified end-to-end on Windows 11 with 3.1.26).
  Older hosts (including 3.1.20–3.1.25) are withheld by the `engines.mcode` floor, and non-Windows
  platforms are refused at runtime with `403 HOST_UNSUPPORTED`; macOS/Linux behavior remains unverified.

## Data & access

- **Host permissions declared: none.** `miniapp/miniapp.json` declares no `permissions` object and
  none of the legacy `*Access` fields, so this Mini App does not run Agent turns, does not read or
  observe your conversations, does not call MCP or Connector tools, does not use the microphone,
  camera or notifications, and does not read which Host view you are on. The page uses only
  `window.miniapp.host.ui` to follow the Host theme and language,
  `window.miniapp.host.navigation.open({ id: 'miniapps' })` on a button click (gracefully falling back to
  an informational toast directing the user to the MiniMax Code sidebar if the Host returns
  `UNSUPPORTED_TARGET` / `TARGET_UNAVAILABLE` / `INVALID_ARGUMENTS`), and the optional
  `window.miniapp.window` handle to pop the page into its own window or dock it back.
- **Files read and written inside `context.dataDir`:**
  - `settings.json` (written with mode `0o600`): download method, backup count, the three base URLs,
    the optional plugins directory, and an optional GitHub PAT you paste into Settings. The API never
    returns the token — only `hasGithubToken` — and every error message leaving the server is scrubbed
    of it. On Windows the OS keeps POSIX mode bits advisory (a `stat` of the file reports `0o666`), so
    treat the user-profile ACL, not the mode, as the real protection there.
  - `pending-restart.json`: recent install/update/uninstall/rollback actions tracked for the dismissible
    change-notice banner (filename and legacy `restartRequired` field kept for backward compatibility;
    the field is always `false`).
  - `cache/catalog.json` and `cache/icons/*`: the hydrated catalog and downloaded icons.
  - `repo-cache/`: the sparse git checkout used to fetch one plugin directory.
  - `backups/<pluginId>/<backupId>/`: `payload/` (a copy of the plugin directory, without
    `node_modules`) and `meta.json`.
- **Files read and written outside `context.dataDir`:** installed local plugins live in
  `<hostDataDir>/plugins/<pluginId>/` (on a standard profile, `~/.minimax/plugins/<pluginId>/`). The
  Mini App public API exposes no plugin-management endpoint, so the market manages that local plugin
  directory directly, using the same directory layout the Host uses for local plugins; on MiniMax
  Code 3.1.26 the Host watches the directory and rescans it without a restart. Their
  `.minimax-plugin/plugin.json` and `miniapp/miniapp.json` are read to report the installed version and
  to tell an update from a reinstall. Install, update, uninstall and rollback then replace, remove or
  restore that directory — only after the explicit confirmation described above, always with an
  automatic backup first and an atomic directory rename instead of an in-place edit (install, update
  and rollback stage the new content beside the target first). Temporary `.miniapp-market-stage-*`
  and `.miniapp-market-old-*` directories in the same folder are cleaned up afterwards. The plugins
  directory is resolved in the four-step order above; Settings shows the resolved path and its source,
  and `customPluginsDir` can correct it if a host profile stores plugins elsewhere.
- **Network hosts:** by default `raw.githubusercontent.com` (catalog tables, manifests, READMEs,
  icons, and raw file downloads), `api.github.com` (the REST tree used by the API fallback), and
  `github.com` (the git remote), all for `MiniMax-AI/MiniMax-Code-MiniApps`. All three are user
  configurable in Settings (`rawBaseUrl`, `apiBaseUrl`, `gitCloneUrl`). A GitHub PAT, when present,
  is sent as a bearer token on the `api.github.com` tree request only; raw file downloads carry just
  a User-Agent. There are zero third-party analytics, telemetry or CDN assets — the page loads only
  its own `index.html`, `styles.css`, `app.js`, `i18n.js` and `permissions.js`, and remote locations are always built
  from your configured base URLs, never from catalog content.
- **Spawned processes:** it runs `git` only, through `execFile` with an argument array,
  `windowsHide: true` and `GIT_TERMINAL_PROMPT=0`, never through a shell and never with user input on
  a command line: `git --version` (availability probe, 5 s), `git clone --filter=blob:none
  --no-checkout --depth=1 --sparse <gitCloneUrl> <repo-cache>` (180 s), `git -C <repo-cache> remote
  set-url origin <gitCloneUrl>`, `git -C <repo-cache> fetch --depth=1 origin main` (120 s),
  `git -C <repo-cache> sparse-checkout set --cone <plugins/author/id>`, and `git -C <repo-cache>
  checkout -f FETCH_HEAD` (or `HEAD` when the initial fetch failed). When `git` is unavailable it
  uses the HTTPS API fallback instead; with the method pinned to `git` it fails with `GIT_UNAVAILABLE`
  rather than silently switching.
- **Browser storage:** only view preferences, in two `localStorage` keys —
  `miniappMarket.view.v1` (active tab, search text, category and permission filters) and
  `miniappMarket.prefs.v1` (theme, language, and whether you picked them yourself), written on
  `visibilitychange` when the page becomes hidden and on `pagehide`. No catalog data, no plugin data,
  no tokens.

## Limitations

- **Reopening active MiniApps:** changes written to `<pluginsDir>` take effect immediately without
  restarting MiniMax Code, though an already-open MiniApp should be reopened to load an updated
  version (and older MiniMax Code builds may still require a restart for newly copied plugins). The
  page keeps a dismissible change-notice banner until you dismiss it.
- **Windows file locks:** replacing or removing a plugin directory fails while that MiniApp is open
  in MiniMax Code. The request comes back as `409 PLUGIN_IN_USE` ("close the MiniApp in MiniMax Code
  first"), and the previous content stays in place.
- `miniapp-market` cannot install, overwrite, uninstall or roll back itself, by design.
- Opening the page triggers a live fetch (`?refresh=1`) from the community repository, and the **Sync Latest** button requests a fresh copy on demand; the 15-minute disk cache is kept as a fallback. If the
  community repository cannot be reached, the last cache is served with a `staleWarning`; with no
  cache at all the catalog request fails with `502`.
- The API fallback is subject to GitHub's unauthenticated rate limit (`429 GITHUB_RATE_LIMITED`);
  a PAT in Settings raises it.
- A staged package is rejected when it breaks the package contract: at most 1024 files, 16 MiB per
  file, 64 MiB in total, portable ASCII paths, no symlinks, `schemaVersion` 1 for both manifests,
  `mcode.schemaVersion` 2 in `package.json`, and a `plugin.json` name that matches the requested id.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest (name, version, icon, category, example queries)
package.json                  Mini App declaration (mcode.schemaVersion 2)
miniapp/miniapp.json          Payload roots, Node entry, /market route, window size, engines.mcode
miniapp/client/               The page: index.html, assets/styles.css, assets/app.js, assets/i18n.js, assets/permissions.js
miniapp/client/client-api.ts  Type declarations for the page APIs (window.miniapp); not loaded at runtime
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }, static page + /api routes
miniapp/node/config.mjs       Settings, plugin-directory resolution, atomic writes
miniapp/node/catalog-service.mjs  Catalog parsing, permission risk, minimum version, README sections
miniapp/node/installer.mjs    Sparse-checkout and API downloads, staging, validation, swap, rollback
miniapp/node/local-plugins.mjs    Installed-plugin scan, SemVer compare, backup store
miniapp/node/http-utils.mjs   fetch helpers, URL validation, JSON responses
miniapp/node/miniapp-api.ts   Type declarations for the runtime context (not loaded at runtime)
tests/                        Node built-in test suite (`catalog-parser`, `client-helpers`, `config-and-local`, `installer`, `server-http`)
catalog.json                  The entry the upstream catalog generator reads
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)
