# MiniMax Pet

English | [简体中文](README.zh-CN.md)

MiniMax Pet **0.10.5** is a desktop companion for MiniMax Code. Hover over the pet or focus its shortcuts to open chats, check MiniMax subscription limits, or review task activity.

- **Chats:** choose a project to see its recent chats, grouped by workspace from the public session list, then read the latest reply and live activity. Continue a chat in the main window with its original tools, or send a draft to the pet's bound chat after Host confirmation. Choose **+** to compose a draft, copy it to the clipboard, and jump to MiniMax Code (opening the selected project's latest chat, or the home view for the default workspace) where you can start a new chat or paste and send.
- **Tasks:** the bell opens a stack above the pet. Click the stack to expand the cards, or use the arrow on a card to open its chat. Active cards show progress such as tool activity. The stop shortcut takes you to the running chat, where you can stop it. Completed cards animate in and out and dismiss individually after five seconds. An unread completion stays in the bell count across restarts until you view its reply.
- **Deliveries:** files a reply delivers appear as cards. Click one to jump to its chat in the MiniMax Code main window and view the delivery there. If the jump fails or is cancelled, the reason appears under the reply.
- **Quota:** the ring shows the five-hour remaining percentage for the signed-in MiniMax account. The details show the five-hour and weekly limits.
- **Appearance:** choose a bundled pet or import an atlas. The mint robot remains the default. The six included appearances are the mint robot, MiniMax Code 章鱼娘, 麦芽糖, MMX 章鱼娘, 潮音 · MiniMax 老师 (Chao Yin), and MiniMax娘 · 甶丶 (`octopus-minimax-fuzhu`). The pet can blink and briefly follow the nearby pointer when its atlas supports these poses. Language, theme, pet size, and error-card timing are available in the panel. See [artwork and attribution](ARTWORK.md).

- **Chao Yin animations:** thinking and typing follow the active chat turn. During idle time she cools her coffee before sipping, takes a one-minute nap, or listens to music for five seconds. Waking leads to a three-second stretch. A click or drag can interrupt the stretch, and hovering over the pet only starts jumping after the stretch ends.

## Install and open

1. Copy the entire `plugins/minimax-ai/minimax-pet/` folder, including `.minimax-plugin`, to `<MiniMax Code data directory>/plugins/minimax-pet/`. The default data directory is `~/.minimax`.
2. Open MiniMax Pet from MiniMax Code and choose **Put on desktop** from the pet panel. Use the appearance, task, and settings tabs in the panel to configure it.
3. In **Settings**, optionally turn on **Enable quota lookup**. It is off on a fresh install and on upgrade from a build without this setting. To return to Settings from the desktop, right-click the pet and return it to the MiniMax Code panel.

## Tested environment

- The manifest's API baseline is MiniMax Code **3.1.6**. Chat navigation and Host theme/language detection use APIs available from **3.1.11**.
- 0.10.5 regression tests use simulated sessions to check that error reminders recovered by polling expire one hour after the Host recorded the failure and that switching projects hides the previous chat's status.
- 0.10.4 adds “MiniMax娘 · 甶丶” (`octopus-minimax-fuzhu`) as an optional community pet on top of 0.10.3; the atlas was imported and exercised in MiniMax Code **3.1.22** on Windows 11 (macOS and Linux detached windows were not tested).
- The 0.10.3 regression tests use synthetic sessions and quota responses. Windows native drag and non-Windows Host drag are covered by simulated bridge tests. The animation build was loaded in MiniMax Code 3.1.20.234 on Windows 11. A clean install, real-account acceptance, and physical macOS and Linux detached-window behavior were not tested for this release.
- The earlier Windows drag fix and Chao Yin atlas were checked with MiniMax Code **3.1.19.232** on Windows 11 x64.

## Data & access

- **Conversations:** `session.read` lists visible chats with their workspaces, reads selected replies, and observes task and tool activity. MiniMax Code 3.1.20 and later expose it as `window.miniapp.session`; earlier Hosts use `window.mcode.miniapp.agent`. Project grouping comes from the same list, so the pet reads no Host files or databases. One aggregate observer watches recent chats, with up to three detailed live observers. The plugin does not run Agent turns or call tools. `message.append` (the composer on 3.1.20 and later) hands a draft to the pet's own chat after the Host asks for confirmation. New drafts are written to the clipboard only on submission. `host.navigation.open` jumps to the home view, a known chat (including a selected project's latest chat), or the chat of a delivery card, and `host.ui.subscribe` follows theme and language. The plugin does not read the current Host page.
- **Quota.** After you turn on **Enable quota lookup**, the visible desktop pet queries quota periodically. Unlike conversation features (which use only `session.read` and read no Host files), quota lookup has no public Host API and reads MiniMax Code's local credential files directly — relying on an unspecified Host directory and file layout that may change in future MiniMax Code releases. Specifically, the Node service locates the Host data root by walking parent directories of `context.dataDir` (or `MINIS_MAX_DATA_DIR`, `MAVIS_DATA_DIR`, `MINIMAX_DATA_DIR`, `DATA_DIR`) for a `v2/sqlite` directory marker, falling back to `~/.minimax`, and reads `local-runtime.auth.json`, `auth/**/auth.json`, and `auth/**/auth-state.json` (skipping `refresh/` staging directories). It uses the account token for subscription requests to MiniMax: `agent.minimax.cn` and `www.minimaxi.com` for a domestic account, or `agent.minimax.io` and `platform.minimax.io` for an overseas account. When several authenticated profiles exist, it uses the one matching the active MiniMax Code session (`local-runtime.auth.json`), otherwise the most recently updated authenticated production profile under `auth/`. The page receives status, plan tier, remaining quota, and reset times. Turn the setting off to stop polling, cancel requests in progress, and clear displayed quota data.
- **Storage and processes:** preferences, imported atlases, unread session IDs, titles and short previews, and read markers stay under `context.dataDir`. The page talks to the Node service over the Host-assigned loopback origin. Windows uses `powershell.exe -NoProfile -NonInteractive -EncodedCommand` for the bundled native drag helper, which stops with the plugin.
- **Devices:** the plugin uses no microphone, camera, or system notifications.

## Development and license

The `minimax-pet` Skill includes the v1/v2 atlas format and a Node.js validation tool. See [PROVENANCE.md](PROVENANCE.md) for package and development checks, [ARTWORK.md](ARTWORK.md) for artwork credits, and [LICENSE](LICENSE) for the MIT terms.
