# MiniMax Pet

English | [简体中文](README.zh-CN.md)

MiniMax Pet **0.10.1** is a desktop companion for MiniMax Code. Hover over the pet or focus its shortcuts to open chats, check MiniMax subscription limits, or review task activity.

- **Chats:** choose a project to see its unarchived desktop chats, then read the latest reply and live activity. Continue a chat in the main window with its original tools, or send a draft to the pet's bound chat after Host confirmation. Choose **+** to compose a new draft and hand it to MiniMax Code via the clipboard. Paste and send it in the main window to create the desktop chat.
- **Tasks:** the bell opens a stack above the pet. Click the stack to expand the cards, or use the arrow on a card to open its chat. Active cards show progress such as tool activity. The stop shortcut takes you to the running chat, where you can stop it. Completed cards animate in and out and dismiss individually after five seconds. An unread completion stays in the bell count across restarts until you view its reply.
- **Deliveries:** view image thumbnails in chat and open images, Markdown, and text files in a larger preview on Windows with Microsoft Edge. Closing the preview returns you to the same chat. Other formats can be viewed in the main window.
- **Quota:** the ring shows the five-hour remaining percentage for the signed-in MiniMax account. The details show the five-hour and weekly limits.
- **Appearance:** choose a bundled pet or import an atlas. The mint robot remains the default. The five included appearances are the mint robot, MiniMax Code 章鱼娘, 麦芽糖, MMX 章鱼娘, and 潮音 · MiniMax 老师 (Chao Yin). The pet can blink and briefly follow the nearby pointer when its atlas supports these poses. Language, theme, pet size, and error-card timing are available in the panel. See [artwork and attribution](ARTWORK.md).

- **Chao Yin animations:** thinking and typing follow the active chat turn. During idle time she cools her coffee before sipping, takes a one-minute nap, or listens to music for five seconds. Waking leads to a three-second stretch. A click or drag can interrupt the stretch, and hovering over the pet only starts jumping after the stretch ends.

## Install and open

1. Copy the entire `plugins/minimax-ai/minimax-pet/` folder, including `.minimax-plugin`, to `<MiniMax Code data directory>/plugins/minimax-pet/`. The default data directory is `~/.minimax`.
2. Open MiniMax Pet from MiniMax Code and choose **Put on desktop** from the pet panel. Use the appearance, task, and settings tabs in the panel to configure it.

## Tested environment

- The manifest's API baseline is MiniMax Code **3.1.6**. Chat navigation and Host theme/language detection use APIs available from **3.1.11**. Desktop selection and deliveries also depend on the current local desktop database and a Host Node runtime with `node:sqlite`.
- The 0.10.1 regression tests use synthetic sessions, quota responses, and preview data on Windows 11 with Node.js 26. The current animation build was loaded in a MiniMax Code 3.1.20.234 desktop window. A clean install, real-account acceptance, and macOS and Linux detached-window behavior were not tested for this release.
- The earlier Windows drag fix and Chao Yin atlas were checked with MiniMax Code **3.1.19.232** on Windows 11 x64. Independent preview windows are available on Windows with Edge.

## Data & access

- **Conversations:** `session.read` lists visible chats, reads selected replies, and observes task and tool activity. One aggregate observer watches recent chats, with up to three detailed live observers. The plugin does not run Agent turns or call tools. `message.append` hands a draft to the pet's own chat after the Host asks for confirmation. New drafts are written to the clipboard only on submission. `host.navigation.open` jumps to a known chat or project, and `host.ui.subscribe` follows theme and language. The plugin does not read the current Host page.
- **Desktop metadata and deliveries:** the Node service opens `v2/sqlite/runtime-state.sqlite` read-only under `MINIMAX_DATA_DIR`, `MINIS_MAX_DATA_DIR`, `MAVIS_DATA_DIR`, or `~/.minimax`. It uses project visibility, archive status and delivery metadata. The file layout and schema are not public Host APIs. A delivery must be indexed for a visible desktop chat, have a supported type, and resolve inside that chat's workspace. The preview serves the file locally. Markdown is rendered as DOM nodes, and reply HTML is displayed as text.
- **Quota:** the Node service looks for `auth/**/auth.json` under the configured MiniMax data root (`MINIS_MAX_DATA_DIR`, `MAVIS_DATA_DIR`, `MINIMAX_DATA_DIR`, `DATA_DIR`, or `~/.minimax`). It sends the account bearer token only to the MiniMax services at `agent.minimax.cn` and `www.minimaxi.com` to query the subscription. The page receives status, plan tier, remaining quota, and reset times.
- **Storage and processes:** preferences, imported atlases, unread session IDs, titles and short previews, read markers, and the Edge preview profile stay under `context.dataDir`. The page talks to the Node service over the Host-assigned loopback origin. Windows uses `powershell.exe -NoProfile -NonInteractive -EncodedCommand` for the bundled native drag helper, which stops with the plugin. It opens `msedge.exe` in app mode using a separate profile when you request a preview. Close the preview to close that window.
- **Devices:** the plugin uses no microphone, camera, or system notifications.

## Development and license

The `minimax-pet` Skill includes the v1/v2 atlas format and a Node.js validation tool. See [PROVENANCE.md](PROVENANCE.md) for package and development checks, [ARTWORK.md](ARTWORK.md) for artwork credits, and [LICENSE](LICENSE) for the MIT terms.
