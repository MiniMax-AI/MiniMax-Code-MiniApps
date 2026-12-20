# MiniApp Market

English · [简体中文](README.zh-CN.md)

Browse [community MiniApps](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps), review their declared permissions and manage the apps installed by this market. MiniMax Code 3.1.20 or later is required. Windows and macOS support installation, updates, uninstallation and rollback. Linux supports browsing.

## Open the market

Install MiniApp Market from the plugin catalog if available. For a manual install, copy the **entire** `plugins/charlesnty612/miniapp-market` directory from the community repository, including `.minimax-plugin`, to `plugins/miniapp-market` in your active local profile. Open **MiniApps → MiniApp Market** or ask the Agent to open MiniApp Market. The page opens at `/market`. The installed copy is ready to run without npm.

- **Installed** reads the manifests on disk. You can search by name or description and inspect versions and permissions even if the community catalog has never loaded.
- **Backups** works offline. Choose a backup by version and time to restore it, even after an uninstall. Replacing an installation saves the current version first. Retention defaults to five backups per plugin and can be set from one to twenty. Recovery copies are protected from deletion.
- **Discover** and **Updates** use the remote catalog. A cached catalog can be out of date. If the current version cannot be compared, retry the sync when online. A permission declaration read from a moving branch may differ from the downloaded package.
- **Install or update** downloads a package to a private staging directory. Read its version, commit, minimum host version and requested permissions before confirming. The preview expires after five minutes and works once. After a source or local target change, refresh and review again.

If an updated app still shows the old version, save your work, stop that app in **MiniApps → Running apps** and reopen it. Stopping an app interrupts its running tasks. This market never restarts another app's process or replaces itself.

## Upgrading from 1.0.0

Close any open MiniApp Market windows and reopen the market after upgrading. An older page cannot read or change market data through the new server. You can keep your settings, cache and backups.

The market now uses the active profile. It no longer follows a custom installation path or moves files from that location. Older installs and backups may lack a verifiable market ownership record. They stay on disk. Unverified items in the active profile are read-only. Check the original install location and keep a separate copy before making changes manually. A changed package may need manual recovery. If a replacement fails, check Installed and Backups before trying again.

## Tested environment

MiniApp Market 1.1.1 was tested on macOS 26.6.2 (Apple Silicon) with the MiniMax Code 3.1.20 release. Using a local test catalog in an isolated profile, we installed a test MiniApp, updated it, then took the catalog offline and rolled back and uninstalled the app. This run did not cover Windows or a public GitHub download.

The original community release was exercised on Windows 11 with MiniMax Code 3.1.26. The macOS builds have been exercised on Apple Silicon with MiniMax Code 3.1.27 preview. See the corresponding pull request for the exact package, platforms and scenarios verified for this update. A simulated download source does not test public network availability.

## Data & access

- **Host integration.** No MiniApp permissions are requested. The page reads theme and language from the host and can use the optional window controls to pop out or dock. It does not read the current host view, handle file extensions, run Agent turns, read conversations, call tools or Connectors, or use the microphone, camera or notifications. Browser storage holds only view, filter, language and theme preferences.
- **Local plugins.** The market infers the active profile from the host's current `<profile>/v2/plugin-data/liveboards/<encoded-id>` layout. This layout is not a public API and may change. The market reads local manifests under `<profile>/plugins` and checks package files and its ownership record before changing a managed app. It disables writes if the location cannot be determined. On confirmation it stages and renames directories, backs up before replacing or removing an app, and can restore a backup. Files in use may prevent a replacement.
- **Private state.** The host data directory holds settings (including the optional GitHub token), a local ownership key, recent changes, the catalog and icon cache, sparse Git checkout, temporary previews, replacement records and `backups/<plugin-id>/<backup-id>`. Package ownership is bound to the target path and the local key. Keep backup payloads and metadata together. The market excludes `node_modules` and incidental Finder metadata from backups.
- **Network.** The default sources are `raw.githubusercontent.com` for catalog tables, manifests, icons, README files and package files, `api.github.com` for commits and trees, and `github.com` for Git. You can configure the source URLs. A GitHub token, if supplied, is used only for supported HTTPS GitHub API requests. No token is needed to manage installed apps. Review the publisher and the package before installing third-party code.
- **Child processes.** The Git download path calls `git` directly with argument arrays. It uses `--version`, `clone`, `remote set-url`, `fetch`, `rev-parse`, `ls-tree`, `sparse-checkout set` and `checkout` as needed. Auto mode can fall back to API downloads. Select API to download without Git.

## Source and build

The [editable source](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/tree/main/sources/charlesnty612/miniapp-market) contains the TypeScript client, Node runtime, tests and build tools. Use the source and package from the same repository revision. The generated browser entry is an unminified ES module. See `DEVELOPMENT.md` in the source directory for the reproducible build and package comparison.

MIT © 2026 charlesnty612. See [LICENSE](LICENSE).
