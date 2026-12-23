# Note Content Workbench (xhs-content-os)

[简体中文](README.zh-CN.md)

A local-first writing workspace for notes, article and video scripts, 3:4 card layouts, pre-publication checks, and an MCode copilot. It prepares content on your machine; it never publishes to Xiaohongshu or another platform for you.

> The display name is descriptive. “Xiaohongshu” appears only as a compatibility target for content preparation. This project is not affiliated with or endorsed by Xiaohongshu.

## Capabilities and triggers

- Writing: users create and edit local articles and video scripts. AI interview and copilot turns happen only after the user sends a request through the Host Agent; the app does not write or publish automatically.
- code2video: users save a storyboard and render code, then click Generate. The browser renders WebM with Canvas and MediaRecorder. Audio URLs may be fetched directly by the browser during mixing; this is a separate outbound path from Node downloads.
- SOP: users can submit lessons, reasons, feedback, and proposed SOP sections. Proposals enter a draft and become formal SOP only after an explicit adopt action. The app does not autonomously rewrite its SOP after every task.
- Import and inspiration: users can import files or links as materials and save idea points manually. “Discovery” search is user-triggered and requires an installed, authorized provider plugin. Imported articles are not automatically converted into inspiration items.

## Install and open

1. Use MiniMax Code 3.1.20 or later on Windows or macOS.
2. Copy this complete directory, including the hidden .minimax-plugin directory, to ~/.minimax/plugins/xhs-content-os/, or import this community subdirectory from a public Git repository.
3. Restart MiniMax Code if you installed it manually, then ask the Agent: “打开我的文章写作台”.
4. On first launch, the app creates a template workspace under the Host-provided data directory when no usable workspace exists. Use the workspace picker to choose an existing directory that contains 10_Items/.

## Tested environment

- Minimum client: MiniMax Code 3.1.20 or later.
- Source baseline: v1.0.14 on Windows 10.0.26300 x64 with Node.js 22.23.2.
- Candidate v1.0.16 isolated validation: version check PASS; Node tests 31/31; complete Node API PASS with disposeMs 2; all 14 browser regression scripts PASS; focused draft/interview/storage/mode risk regression PASS.
- Official community npm run validate: candidate OK; repository OK. The official repository test stage is 113 passed, 2 failed, 2 skipped because Windows denies symlink creation with EPERM; the combined check is not reported as passing.
- MiniMax Code host install/open, real Host Agent behavior, host Console/Network, and host screenshots: UNVERIFIED. Local Chromium evidence is not host acceptance.

## Data & access

- Files: reads and writes the user-selected workspace (10_Items/, 15_Materials/, 20_Projects/, .xhs-os/). The Host data directory holds the workspace index, first-run template, and unsaved drafts under dataDir/drafts/. Uninstalling does not delete workspace data.
- Browser storage: the app does not store business drafts, baselines, interview content, or workspace content in sessionStorage or localStorage. Unsaved detail, workspace, and video drafts are persisted through the Node API; view preferences may remain in memory.
- Network: no background requests. User-triggered Node clipping is limited to 5 MB, image downloads to 10 MB, and media downloads to 200 MB. The Node guard checks redirects, hostnames, DNS results, private/loopback ranges, and streaming limits.
- Browser audio mixing: directly fetches user-provided audio URLs after a hostname/IP-literal precheck. It cannot enforce DNS or redirect checks, and it reads the response into memory before applying the 200 MB limit.
- Agent turns: yes. Normal copilot prompts include the user message, system instructions, current title/path/source/next_action context, and up to 5,000 characters of body text. Interview prompts include the full transcript, outline, reference points, and candidate draft. A local-discussion toggle omits the normal body excerpt and blocks interview sends entirely.
- Conversations: the app does not list, read, or observe the user’s conversations. It uses its own copilot session identifiers.
- Tools and Connectors: none are declared or called directly. The Host Agent has its own file, shell, and MCP capabilities; external plugins may run only when the user explicitly asks and has installed and authorized them.
- Processes: no child processes. The Node entry serves the assigned loopback port and closes it in dispose().
- Devices: no microphone, camera, or notification permission. Video rendering uses Canvas, MediaRecorder, AudioContext, and user-provided media.
- Host navigation: not read; only theme and language are read from host.ui.
- File handlers: none; imports and uploads use the app’s own UI and Node API.
- State: workspace files plus the Host data directory. Search indexes and conflict copies are rebuildable or explicit recovery data.

See PRIVACY.md for the data map and deletion behavior.

## Known limitations

- Local quality checks are heuristics, not platform approval or policy guarantees.
- Clipping skips login pages and does not bypass anti-bot controls.
- The URL guard has a known DNS-rebinding time window because it does not pin the validated IP to the connection.
- Browser audio mixing has weaker URL validation than Node downloads.
- The app does not scrape Xiaohongshu APIs, simulate login, or auto-publish.
- Real Host Agent quality and host acceptance remain unverified for this candidate.

## License and icon notice

The project source is under the MIT license in LICENSE. The bundled icon.png is byte-identical to the official hello-miniapp example icon and is not original artwork by this project’s author. The example’s full MIT license, copyright (c) 2026 MiniMax, is preserved in THIRD_PARTY_LICENSES.md. User workspace content and clipped materials are not covered by these licenses.
