# MiniMax Code MiniApps

English | [简体中文](README.zh-CN.md)

The official community repository for **MiniApps built for the MiniMax Code desktop app**. Discover useful tools, playful experiments, and apps you can make your own.

[Product vision](#pursuing-human-in-the-loop-toward-agent-os) · [Architecture](#architecture) · [Explore MiniApps](#miniapps) · [Get started](#getting-started) · [Contribute](CONTRIBUTING.md) · [Report an issue](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/issues)

## About

This repository is open to the community: anyone can contribute a MiniApp plugin by opening a pull request. MiniApps are interactive apps packaged as MiniMax Plugins. This repository brings together complete, self-contained plugin packages contributed by developers, with source files and usage instructions alongside each app.

Packages are organized by author under `plugins/<github-username>/<plugin-id>/`. You can download an app, install it manually in MiniMax Code, and use its source as a starting point for your own work.

## Pursuing Human in the Loop, Toward Agent OS

We believe the Agent is evolving into the next-generation operating system (OS). In this paradigm shift, plugins are no longer mere feature extensions: plugins are software, and plugins are apps (MiniApps).

At the same time, real productivity in every industry remains rooted in highly specialized work environments. A conversational interface (Chat UI) alone cannot replace the precise control and rich views of professional tools. Professional workflows of the future should not ask users to leave their workbench to accommodate AI. Instead, professional environments and AI should evolve in deep symbiosis, with AI internalized as a foundational, atomic capability available on demand—like power and water, compute, and storage. By building professional-grade MiniApps that grow on top of the Agent OS, we aim to connect the specialized interfaces of vertical domains with the AI-native compute beneath them, and to reshape how every industry works.

**MiniApp's product stance: keep people involved in collaboration and decisions (Human-in-the-Loop).**

We respect every industry, every profession, and the expertise people build over time. AI should be your smartest executor—amplifying your capabilities rather than pretending to have professional judgment on your behalf. MiniApps reconnect the part of the process that is too often split apart: turning work from something that can be refined into something that can be delivered.

Our aim is to provide every industry with its own **professional IDE framework**: a place where AI can work while people can review, edit, and confirm at any point.

We want users to be able to:

- **Connect capabilities:** Reliably connect and use open-source MCP servers and first-party plugins, bringing data and actions into a professional workflow.
- **Build an interface:** Create a workspace that fits the way each industry actually works.
- **Collaborate at any time:** Make an Agent an always-available, dependable work assistant. And, of course, use it for anything else that is interesting or useful.

In the way of working we envision, a lawyer would not submit an AI-written pleading directly to a court; an analyst would not make an investment decision directly from an AI-generated opinion; and an operator would not launch an AI-generated campaign unchanged.

Instead, they would ask AI to research background, organize material, prepare a first draft, improve the expression, and find omissions—then return to their professional workspace to **review, edit, confirm, and let AI continue.**

## Architecture

A MiniApp is a MiniMax Plugin running inside the MiniMax Code desktop host across four cooperating layers:

- **Host bridge & permissions:** The Host manages Electron surfaces, on-demand Node process lifecycle, loopback authentication, credentials, and per-grant `permissions` switches, while registering bundled plugin assets (`skills`, `agents`, `hooks`, and `mcpServers`) for the Agent.
- **Presentation surfaces (Chromium):** HTML, CSS, and JavaScript render in the side panel (`surface.path`), standalone or floating desktop windows (`surface.window`), or file-extension views (`fileHandlers`). Host credentials stay out of the page; authorized pages interact with the Host through `window.miniapp` (`agent.*`, `session.*`, `tool.request`, `host.*`, `files.subscribe`, `speech.transcribe`).
- **Application runtime (Node.js):** `start(context)` registers loopback `node:http` routes and resolves once listening; request handlers own domain logic and private persistence under `context.dataDir`, coordinate Agent turns or session observation via `context.agent` / `context.session`, and can expose managed `mcpEndpoints` to the Host MCP client.
- **Installed MCP, Connectors & local access:** Node handlers call installed MCP and Connector tools through `context.tool` (judged by the user's global permission rules and prompts) or install-granted providers through `context.connector` without handling raw credentials, alongside plugin-managed local file I/O, `child_process` CLIs, and outbound HTTPS requests.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/architecture/miniapp-technical-architecture-en-dark.png">
  <img alt="MiniApp technical architecture: MiniMax Code Desktop Host, presentation surfaces, Node.js runtime, bundled plugin assets, Host bridge and permissions, Agent and conversations, installed MCP and Connectors, and local OS and external services" src="docs/architecture/miniapp-technical-architecture-en.png">
</picture>

## MiniApps

<!-- miniapps-showcase:start -->
**107 MiniApps** — [Official & Featured](#official--featured) · [Agent Collaboration & Workflows](#agent-collaboration--workflows) (17) · [Code, Git & DevOps](#code-git--devops) (17) · [Creative Studio, Video & 3D](#creative-studio-video--3d) (16) · [Writing, Productivity & Business](#writing-productivity--business) (23) · [Models, Quota & Config](#models-quota--config) (13) · [Desktop Companions, Learning & Lifestyle](#desktop-companions-learning--lifestyle) (21)

### Official & Featured

<table width="100%">
<tr>
<td width="50%" valign="top"><a href="plugins/minimax-ai/minimax-bot/"><img src="plugins/minimax-ai/minimax-bot/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/minimax-ai/minimax-bot/"><strong>MiniMax Bot</strong></a> · <sub><a href="https://github.com/MiniMax-AI">MiniMax-AI</a></sub><br><strong>Official plugin</strong> that turns MiniMax Code into an always-on team of Bots: a Chief Bot builds the team…</td>
<td width="50%" valign="top"><a href="plugins/minimax-ai/minimax-pet/"><img src="plugins/minimax-ai/minimax-pet/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/minimax-ai/minimax-pet/"><strong>MiniMax Pet</strong></a> · <sub><a href="https://github.com/MiniMax-AI">MiniMax</a></sub><br>Desktop chats, stacked task reminders, MiniMax subscription quota, Windows delivery previews and new Chao Yin animations</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/hanzijie/self-drive-route-planner/"><img src="plugins/hanzijie/self-drive-route-planner/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/hanzijie/self-drive-route-planner/"><strong>Self-drive Route Planner</strong></a> · <sub><a href="https://github.com/HanZijie">HanZijie</a></sub><br><strong>Official plugin</strong> for planning driving routes with place search, route alternatives, demo mode, and Xiaohongshu 3:4 itinerary cards</td>
<td width="50%" valign="top"><a href="plugins/hanzijie/cq-viewer/"><img src="plugins/hanzijie/cq-viewer/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/hanzijie/cq-viewer/"><strong>CadQuery Viewer</strong></a> · <sub><a href="https://github.com/HanZijie">HanZijie</a> · <a href="https://github.com/flowful-ai">flowful-ai</a></sub><br>Opened in a conversation, lists the STL / STEP models in that conversation's folder…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/klarkxy/cutline/"><img src="plugins/klarkxy/cutline/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/klarkxy/cutline/"><strong>Cutline</strong></a> · <sub><a href="https://github.com/klarkxy">klarkxy</a></sub><br>Browser-based video editor: timeline cuts, captions, motion graphics, grading and export, cut from chat by the Agent</td>
<td width="50%" valign="top"><a href="plugins/antianqi/ai-node-canvas/"><img src="plugins/antianqi/ai-node-canvas/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/antianqi/ai-node-canvas/"><strong>AI Node Canvas</strong></a> · <sub><a href="https://github.com/antianqi">antianqi</a></sub><br>An infinite-canvas node graph for MiniMax Code: wire text, image, video and audio runs into a graph, let each result flow downstream…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/klarkxy/editor/"><img src="plugins/klarkxy/editor/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/klarkxy/editor/"><strong>Editor</strong></a> · <sub><a href="https://github.com/klarkxy">klarkxy</a></sub><br>A side-panel Notion-style Markdown editor that syncs live edits and cursor position before each chat turn, letting the Agent continue…</td>
<td width="50%" valign="top"><a href="plugins/yujiachen-y/repo-xray/"><img src="plugins/yujiachen-y/repo-xray/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/yujiachen-y/repo-xray/"><strong>Repo X-Ray</strong></a> · <sub><a href="https://github.com/yujiachen-y">yujiachen-y</a></sub><br>Understand a codebase from its Git history: a code map you can drill into, hotspots and bug magnets, high-risk files…</td>
</tr>
</table>

### Agent Collaboration & Workflows

<table width="100%">
<tr>
<td width="50%" valign="top"><a href="plugins/huixin615/agent-flow/"><img src="plugins/huixin615/agent-flow/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/huixin615/agent-flow/"><strong>Agent Flow</strong></a> · <sub><a href="https://github.com/Huixin615">Huixin615</a></sub><br>Import this plugin's Hook event file to inspect native task calls and sub-agent lifecycles…</td>
<td width="50%" valign="top"><a href="plugins/lyh2008726/agent-roundtable/"><img src="plugins/lyh2008726/agent-roundtable/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/lyh2008726/agent-roundtable/"><strong>Agent Roundtable</strong></a> · <sub><a href="https://github.com/lyh2008726">lyh2008726</a></sub><br>Seat several Agents in one room: they take turns, split the work on a shared task board, and a moderator closes the goal.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/antianqi/an-bot-team/"><img src="plugins/antianqi/an-bot-team/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/antianqi/an-bot-team/"><strong>An-bot-team</strong></a> · <sub><a href="https://github.com/antianqi">antianqi</a></sub><br>Today's bot is one person wearing several masks, taking turns with you.</td>
<td width="50%" valign="top"><a href="plugins/antianqi/bunny-ball/"><img src="plugins/antianqi/bunny-ball/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/antianqi/bunny-ball/"><strong>Bunny Ball</strong></a> · <sub><a href="https://github.com/antianqi">antianqi</a></sub><br>An extended form of Bunny, and the single entry point to it, openable anytime, anywhere…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/andre-1998/bunny-space-station/"><img src="plugins/andre-1998/bunny-space-station/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/andre-1998/bunny-space-station/"><strong>Bunny Space Station</strong></a> · <sub><a href="https://github.com/Andre-1998">Andre-1998</a></sub><br>A read-only command deck for a local agent's task and session records: four status buckets, memory-style search…</td>
<td width="50%" valign="top"><a href="plugins/jude5201/cursor-session-migration/"><img src="plugins/jude5201/cursor-session-migration/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/jude5201/cursor-session-migration/"><strong>Cursor Session Migration</strong></a> · <sub><a href="https://github.com/Jude5201">Jude5201</a></sub><br>Scan the Cursor agent transcripts on this machine, choose the ones you want…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/danielwalnut/deepseek-chat-migration/"><img src="plugins/danielwalnut/deepseek-chat-migration/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/danielwalnut/deepseek-chat-migration/"><strong>DeepSeek Chat Migration</strong></a> · <sub><a href="https://github.com/DanielWalnut">DanielWalnut</a></sub><br>Preview official DeepSeek web exports locally, restore branches and attachments…</td>
<td width="50%" valign="top"><a href="plugins/stevenjj33/workflow-console/"><img src="plugins/stevenjj33/workflow-console/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/stevenjj33/workflow-console/"><strong>Dynamic Workflow Console</strong></a> · <sub><a href="https://github.com/stevenjj33">stevenjj33</a></sub><br>Run and supervise MiniMax Code dynamic workflows from one page: live status, a stage-and-dependency flow graph, per-node output…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/charlesnty612/miniapp-market/"><img src="plugins/charlesnty612/miniapp-market/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/charlesnty612/miniapp-market/"><strong>MiniApp Market</strong></a> · <sub><a href="https://github.com/charlesnty612">charlesnty612</a> · dazhi</sub><br>Browse community MiniApps, review permissions, and install, update, uninstall or roll back MiniApps on macOS and Windows.</td>
<td width="50%" valign="top"><a href="plugins/minimax-ai/minimax-bot/"><img src="plugins/minimax-ai/minimax-bot/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/minimax-ai/minimax-bot/"><strong>MiniMax Bot</strong></a> · <sub><a href="https://github.com/MiniMax-AI">MiniMax-AI</a></sub><br><strong>Official plugin</strong> that turns MiniMax Code into an always-on team of Bots: a Chief Bot builds the team…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/amszuidas/momo-collab/"><img src="plugins/amszuidas/momo-collab/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/amszuidas/momo-collab/"><strong>MoMo Collab</strong></a> · <sub><a href="https://github.com/amszuidas">amszuidas</a></sub><br>A project steward that turns stray thoughts, screenshots, and links into ideas, writes clear ideas up as tasks…</td>
<td width="50%" valign="top"><a href="plugins/openviking/mini-studio/"><img src="plugins/openviking/mini-studio/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/openviking/mini-studio/"><strong>OpenViking Mini Studio</strong></a> · <sub>OpenViking</sub><br>Browse and search your OpenViking context read-only, preview it, and add selected URIs or content to the chat</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/zhuyankarl/submission-workbench/"><img src="plugins/zhuyankarl/submission-workbench/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/zhuyankarl/submission-workbench/"><strong>Plugin Listing Workbench</strong></a> · <sub><a href="https://github.com/zhuyankarl">zhuyankarl</a></sub><br>Prepare a plugin submission: fill in the manifest and listing fields, check every required field and cross-file consistency…</td>
<td width="50%" valign="top"><a href="plugins/skypata/prompt-enhancer/"><img src="plugins/skypata/prompt-enhancer/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/skypata/prompt-enhancer/"><strong>Prompt Enhancer</strong></a> · <sub><a href="https://github.com/skypata">skypata</a></sub><br>Rewrite a one-line request into a complete prompt for a coding assistant; the model list and reasoning levels come from MiniMax Code's…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/avatasia/mmc-trajectory/"><img src="plugins/avatasia/mmc-trajectory/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/avatasia/mmc-trajectory/"><strong>Session Trajectory</strong></a> · <sub><a href="https://github.com/avatasia">avatasia</a></sub><br>Browse a conversation's model trajectory: messages, reasoning, tool calls and results, Token usage, and per-turn timing</td>
<td width="50%" valign="top"><a href="plugins/apageoflove/skill-inspector/README.md"><img src="plugins/apageoflove/skill-inspector/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/apageoflove/skill-inspector/README.md"><strong>Skill Inspector</strong></a> · <sub><a href="https://github.com/apageoflove">apageoflove</a></sub><br>Inspect a skill or plugin before installing it.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/liuhaolin07/miniapp-af37075b-6a0d-41c1-bc4e-8817be9656b8/"><img src="plugins/liuhaolin07/miniapp-af37075b-6a0d-41c1-bc4e-8817be9656b8/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/liuhaolin07/miniapp-af37075b-6a0d-41c1-bc4e-8817be9656b8/"><strong>Work Group</strong></a> · <sub><a href="https://github.com/liuhaolin07">liuhaolin07</a></sub><br>A chat-style work group where several MiniMax Code Agents reply in one thread, mention each other to hand work over…</td>
<td width="50%" valign="top"></td>
</tr>
</table>

### Code, Git & DevOps

<table width="100%">
<tr>
<td width="50%" valign="top"><a href="plugins/leorand-dev/airterm/"><img src="plugins/leorand-dev/airterm/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/leorand-dev/airterm/"><strong>AirTerm</strong></a> · <sub><a href="https://github.com/Leorand-dev">Leorand-dev</a></sub><br>Keep SSH, RDP and VNC hosts in one list and connect from inside MiniMax Code: a full terminal…</td>
<td width="50%" valign="top"><a href="plugins/zch0227/disk-insight/"><img src="plugins/zch0227/disk-insight/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/zch0227/disk-insight/"><strong>Disk Insight</strong></a> · <sub><a href="https://github.com/zch0227">zch0227</a></sub><br>See where disk space went on macOS and Windows with a sunburst space map, find junk files sorted into three safety tiers…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/ryze-t/fiora-audit/"><img src="plugins/ryze-t/fiora-audit/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/ryze-t/fiora-audit/"><strong>Fiora Code Audit</strong></a> · <sub><a href="https://github.com/Ryze-T">Ryze-T</a></sub><br>Run local, evidence-first static security audits on source repositories with traceable AI review.</td>
<td width="50%" valign="top"><a href="plugins/microbiosis/git-tree/"><img src="plugins/microbiosis/git-tree/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/microbiosis/git-tree/"><strong>Git Commit Tree</strong></a> · <sub><a href="https://github.com/Microbiosis">Microbiosis</a></sub><br>Inspect a local Git repo's commit history with a swim-lane graph, branches/tags, commit detail, and per-file change stats…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/start3208/github-star-shelf/"><img src="plugins/start3208/github-star-shelf/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/start3208/github-star-shelf/"><strong>GitHub Star Shelf</strong></a> · <sub><a href="https://github.com/start3208">start3208</a></sub><br>Turn your GitHub stars into collections you can search and ask the AI to explain in plain language: from the README alone…</td>
<td width="50%" valign="top"><a href="plugins/zxcvbnm2002/miniapp-c7069059-7166-44a3-a655-6bc7619f133c/"><img src="plugins/zxcvbnm2002/miniapp-c7069059-7166-44a3-a655-6bc7619f133c/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/zxcvbnm2002/miniapp-c7069059-7166-44a3-a655-6bc7619f133c/"><strong>iPhone Interface</strong></a> · <sub><a href="https://github.com/zxcvbnm2002">zxcvbnm2002</a></sub><br>View a connected iPhone or simulator on macOS with live USB video when available and automatic screenshot fallback…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/jzlikewei/kurumi-monitor/"><img src="plugins/jzlikewei/kurumi-monitor/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/jzlikewei/kurumi-monitor/"><strong>Local Market Board</strong></a> · <sub><a href="https://github.com/jzlikewei">jzlikewei</a></sub><br>Watch your own machine as a stock terminal: CPU, GPU, temperature, memory, disk…</td>
<td width="50%" valign="top"><a href="plugins/boldandigital/mailgun-dashboard/"><img src="plugins/boldandigital/mailgun-dashboard/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/boldandigital/mailgun-dashboard/"><strong>Mailgun Dashboard</strong></a> · <sub><a href="https://github.com/boldandigital">boldandigital</a></sub><br>Delivery stats, DNS health and recent events for your Mailgun sending domains.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/microbiosis/mcp-oauth-console/"><img src="plugins/microbiosis/mcp-oauth-console/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/microbiosis/mcp-oauth-console/"><strong>MCP OAuth Console</strong></a> · <sub><a href="https://github.com/Microbiosis">Microbiosis</a></sub><br>Sign in to MCP servers that require OAuth: device-code or authorization-code + PKCE flow…</td>
<td width="50%" valign="top"><a href="plugins/shiyaling666/miniapp-3b61ffe8-758a-4326-8e4b-aa65681a3753/"><img src="plugins/shiyaling666/miniapp-3b61ffe8-758a-4326-8e4b-aa65681a3753/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/shiyaling666/miniapp-3b61ffe8-758a-4326-8e4b-aa65681a3753/"><strong>Mind Map in Seconds</strong></a> · <sub><a href="https://github.com/shiyaling666">shiyaling666</a></sub><br>Point it at a source folder and get a responsibility mind map, a cross-file call graph, a newcomer reading route and teacher-style teaching comments.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/beijinghulei139/ssh-terminal/"><img src="plugins/beijinghulei139/ssh-terminal/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/beijinghulei139/ssh-terminal/"><strong>Minimax SSH</strong></a> · <sub><a href="https://github.com/beijinghulei139">beijinghulei139</a></sub><br>Keep SSH servers in one local list and open an interactive terminal inside MiniMax Code, with encrypted password storage…</td>
<td width="50%" valign="top"><a href="plugins/beijinghulei139/minimax-ide-tree/"><img src="plugins/beijinghulei139/minimax-ide-tree/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/beijinghulei139/minimax-ide-tree/"><strong>MiniMax-ide-tree</strong></a> · <sub><a href="https://github.com/beijinghulei139">beijinghulei139</a></sub><br>A lightweight code workbench for MiniMax Code: project tree, syntax-highlighted viewer, global search, symbol outline and import jump…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/ssugarr/postman-lite/"><img src="plugins/ssugarr/postman-lite/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/ssugarr/postman-lite/"><strong>Postman Lite</strong></a> · <sub><a href="https://github.com/ssugarr">ssugarr</a></sub><br>A lightweight local API request tool: build requests, send them through a local proxy that sidesteps browser CORS limits…</td>
<td width="50%" valign="top"><a href="plugins/yujiachen-y/repo-xray/"><img src="plugins/yujiachen-y/repo-xray/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/yujiachen-y/repo-xray/"><strong>Repo X-Ray</strong></a> · <sub><a href="https://github.com/yujiachen-y">yujiachen-y</a></sub><br>Understand a codebase from its Git history: a code map you can drill into, hotspots and bug magnets, high-risk files…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/weixingyu-wxy/rust-fit-judge/"><img src="plugins/weixingyu-wxy/rust-fit-judge/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/weixingyu-wxy/rust-fit-judge/"><strong>Rust Fit Judge</strong></a> · <sub><a href="https://github.com/weixingyu-wxy">weixingyu-wxy</a></sub><br>Decide whether a project should be written in Rust, and get the reasoning, the risks, the next step, and the alternatives.</td>
<td width="50%" valign="top"><a href="plugins/lonelyguy-se1/site-qa/"><img src="plugins/lonelyguy-se1/site-qa/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/lonelyguy-se1/site-qa/"><strong>Site QA</strong></a> · <sub><a href="https://github.com/LonelyGuy-SE1">LonelyGuySE1</a></sub><br>Check local HTML/robots/sitemap for SEO and accessibility gaps, then ask the agent to fix them (Mini App + skill/CLI)</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/zrl4142142/mcode-plugin-vscode/"><img src="plugins/zrl4142142/mcode-plugin-vscode/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/zrl4142142/mcode-plugin-vscode/"><strong>VS Code Web</strong></a> · <sub><a href="https://github.com/ZRL4142142">ZRL4142142</a></sub><br>Open a full VS Code Web editor beside the conversation: the current project folder, extensions, terminal and Git…</td>
<td width="50%" valign="top"></td>
</tr>
</table>

### Creative Studio, Video & 3D

<table width="100%">
<tr>
<td width="50%" valign="top"><a href="plugins/antianqi/ai-node-canvas/"><img src="plugins/antianqi/ai-node-canvas/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/antianqi/ai-node-canvas/"><strong>AI Node Canvas</strong></a> · <sub><a href="https://github.com/antianqi">antianqi</a></sub><br>An infinite-canvas node graph for MiniMax Code: wire text, image, video and audio runs into a graph, let each result flow downstream…</td>
<td width="50%" valign="top"><a href="plugins/zch0227/anatomy-gallery/"><img src="plugins/zch0227/anatomy-gallery/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/zch0227/anatomy-gallery/"><strong>Anatomy Gallery</strong></a> · <sub><a href="https://github.com/zch0227">zch0227</a></sub><br>A gallery for interactive isometric figures made with the anatomy skill: hang them in rooms you organize…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/sixtysevenlf/mcode-blender-miniapp/"><img src="plugins/sixtysevenlf/mcode-blender-miniapp/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/sixtysevenlf/mcode-blender-miniapp/"><strong>Blender Direct</strong></a> · <sub><a href="https://github.com/sixtysevenlf">sixtysevenlf</a></sub><br>Drive a live Blender session and background headless jobs through six Agent tools, with the bundled R54 modeling skill.</td>
<td width="50%" valign="top"><a href="plugins/mixasko/boldy-lighting-laboratory/"><img src="plugins/mixasko/boldy-lighting-laboratory/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/mixasko/boldy-lighting-laboratory/"><strong>Boldy Lighting Laboratory</strong></a> · <sub><a href="https://github.com/Mixasko">Mixasko</a></sub><br>A Three.js physical-lighting reference on a 3D mannequin: 13 illustrative lighting presets with key-light, ambient/fill, exposure…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/hanzijie/cq-viewer/"><img src="plugins/hanzijie/cq-viewer/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/hanzijie/cq-viewer/"><strong>CadQuery Viewer</strong></a> · <sub><a href="https://github.com/HanZijie">HanZijie</a> · <a href="https://github.com/flowful-ai">flowful-ai</a></sub><br>Opened in a conversation, lists the STL / STEP models in that conversation's folder…</td>
<td width="50%" valign="top"><a href="plugins/klarkxy/cutline/"><img src="plugins/klarkxy/cutline/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/klarkxy/cutline/"><strong>Cutline</strong></a> · <sub><a href="https://github.com/klarkxy">klarkxy</a></sub><br>Browser-based video editor: timeline cuts, captions, motion graphics, grading and export, cut from chat by the Agent</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/eijdmslpk/douyin-extractor/"><img src="plugins/eijdmslpk/douyin-extractor/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/eijdmslpk/douyin-extractor/"><strong>Douyin Extractor</strong></a> · <sub><a href="https://github.com/eijdmslpk">eijdmslpk</a></sub><br>Paste a Douyin share link and the post type is detected automatically: it lists every rendition the platform really serves and…</td>
<td width="50%" valign="top"><a href="plugins/andre-1998/express-media/"><img src="plugins/andre-1998/express-media/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/andre-1998/express-media/"><strong>Express Media</strong></a> · <sub><a href="https://github.com/Andre-1998">Andre-1998</a></sub><br>Compress a video to the size each platform accepts and report whether it fits; the bundled limits table shows where every number comes from</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/juzicj/gz-pazhou-city/"><img src="plugins/juzicj/gz-pazhou-city/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/juzicj/gz-pazhou-city/"><strong>Guangzhou Pazhou-Canton Tower 3D Scene</strong></a> · <sub><a href="https://github.com/juzicj">juzicj</a></sub><br>A third-person 3D walk through Guangzhou's Pazhou-Canton Tower waterfront built from OpenStreetMap data, with day/night lighting…</td>
<td width="50%" valign="top"><a href="plugins/liddalidd/h3-image-executor/"><img src="plugins/liddalidd/h3-image-executor/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/liddalidd/h3-image-executor/"><strong>H3-Image-Executor</strong></a> · <sub><a href="https://github.com/liddalidd">liddalidd</a></sub><br>Turn one sentence into verified 4K images: it plans the shot list, searches for reference images, generates…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/webguhui/minimax-photo/"><img src="plugins/webguhui/minimax-photo/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/webguhui/minimax-photo/"><strong>MiniMax Photo</strong></a> · <sub><a href="https://github.com/WebGuHui">WebGuHui</a></sub><br>Layered image editing with an in-app AI assistant, local recovery and programmatic editing tools</td>
<td width="50%" valign="top"><a href="plugins/webguhui/minimax-video/"><img src="plugins/webguhui/minimax-video/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/webguhui/minimax-video/"><strong>MiniMax Video</strong></a> · <sub><a href="https://github.com/WebGuHui">WebGuHui</a></sub><br>Local video editing with captions, a host Agent assistant, reviewable timeline edits, and MP4/MP3 export</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/chenbx-cn/mj-prompt-studio/"><img src="plugins/chenbx-cn/mj-prompt-studio/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/chenbx-cn/mj-prompt-studio/"><strong>MJ Universe Prompt Studio</strong></a> · <sub><a href="https://github.com/chenbx-cn">chenbx-cn</a></sub><br>Assemble ready-to-copy image prompts for MJ Universe Campus style AI short drama, with the locked style suffix, negative prompt…</td>
<td width="50%" valign="top"><a href="plugins/cristinamadureira353-svg/openfilm/"><img src="plugins/cristinamadureira353-svg/openfilm/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/cristinamadureira353-svg/openfilm/"><strong>OpenFilm</strong></a> · <sub><a href="https://github.com/cristinamadureira353-svg">最爱双皮奶</a></sub><br>Run OpenFilm inside MiniMax Code with the desktop interface: Studio editor, chat column and local agents, with a web-Studio fallback</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/lyh2008726/ui-motion-library/"><img src="plugins/lyh2008726/ui-motion-library/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/lyh2008726/ui-motion-library/"><strong>UI Motion Library</strong></a> · <sub><a href="https://github.com/lyh2008726">lyh2008726</a></sub><br>Browse 32 runnable UI interaction and motion patterns with copy-ready code and a global easing-curve editor.</td>
<td width="50%" valign="top"><a href="plugins/truckerjjjj-hash/xiaochai-studio/"><img src="plugins/truckerjjjj-hash/xiaochai-studio/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/truckerjjjj-hash/xiaochai-studio/"><strong>Xiaochai Studio</strong></a> · <sub><a href="https://github.com/truckerjjjj-hash">truckerjjjj-hash</a></sub><br>Generate images and videos with the Xiaochai Image API: live model catalog with prices, reference-image edits, async video jobs…</td>
</tr>
</table>

### Writing, Productivity & Business

<table width="100%">
<tr>
<td width="50%" valign="top"><a href="plugins/moonlightclarity/analysis-workbench/"><img src="plugins/moonlightclarity/analysis-workbench/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/moonlightclarity/analysis-workbench/"><strong>Analysis Workbench</strong></a> · <sub><a href="https://github.com/MoonlightClarity">MoonlightClarity</a></sub><br>Work through a hard question with your Agent: set evidence against every explanation, quote sources by page…</td>
<td width="50%" valign="top"><a href="plugins/jared73/cangshu-zhitou/"><img src="plugins/jared73/cangshu-zhitou/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/jared73/cangshu-zhitou/"><strong>Cangshu Zhitou</strong></a> · <sub><a href="https://github.com/jared73">jared73</a></sub><br>A lightweight market dashboard for watchlists, A-share and US indices and rankings, dark-market contracts, US funds…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/9720cc/chendi/"><img src="plugins/9720cc/chendi/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/9720cc/chendi/"><strong>Chendi</strong></a> · <sub><a href="https://github.com/9720cc">9720cc</a></sub><br>Clarify a thought that has turned to mush, then rehearse the conversation you are dreading. Voice in, text out.</td>
<td width="50%" valign="top"><a href="plugins/apageoflove/cleanshare/README.md"><img src="plugins/apageoflove/cleanshare/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/apageoflove/cleanshare/README.md"><strong>CleanShare</strong></a> · <sub><a href="https://github.com/apageoflove">apageoflove</a></sub><br>Redact logs or screenshots with local OCR. Pick suggested regions or mask whole lines, and reopen confirmed redacted copies from local history.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/scopweb/designcraft-books/"><img src="plugins/scopweb/designcraft-books/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/scopweb/designcraft-books/"><strong>DesignCraft Books</strong></a> · <sub><a href="https://github.com/scopweb">scopweb</a></sub><br>Manage DesignCraft books and export a whole book to a single PDF through the DesignCraft CLI.</td>
<td width="50%" valign="top"><a href="plugins/ryze-t/docx-studio/"><img src="plugins/ryze-t/docx-studio/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/ryze-t/docx-studio/"><strong>Docx Studio</strong></a> · <sub><a href="https://github.com/Ryze-T">Ryze-T</a></sub><br>A local Word editor: read and edit .docx with a Word-style ribbon, let an AI assistant change the document by chat or on a selection…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/charlesnty612/douyin-live-tool/"><img src="plugins/charlesnty612/douyin-live-tool/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/charlesnty612/douyin-live-tool/"><strong>Douyin Live Control</strong></a> · <sub><a href="https://github.com/charlesnty612">charlesnty612</a></sub><br>A Douyin live-room control desk: QR sign-in, product explainer pop-ups, timed chat messages, comment listening with AI replies…</td>
<td width="50%" valign="top"><a href="plugins/klarkxy/editor/"><img src="plugins/klarkxy/editor/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/klarkxy/editor/"><strong>Editor</strong></a> · <sub><a href="https://github.com/klarkxy">klarkxy</a></sub><br>A side-panel Notion-style Markdown editor that syncs live edits and cursor position before each chat turn, letting the Agent continue…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/unclemoc/factscribe/"><img src="plugins/unclemoc/factscribe/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/unclemoc/factscribe/"><strong>FactScribe Paper Workbench</strong></a> · <sub><a href="https://github.com/UncleMoc">UncleMoc (BGISMALL)</a></sub><br>A local workbench for writing papers: open your manuscript projects, read the check report, the fact ledger and the knowledge base…</td>
<td width="50%" valign="top"><a href="plugins/charlesnty612/kuaishou-live-tool/"><img src="plugins/charlesnty612/kuaishou-live-tool/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/charlesnty612/kuaishou-live-tool/"><strong>Kuaishou Live Assistant</strong></a> · <sub><a href="https://github.com/charlesnty612">charlesnty612</a></sub><br>A desktop-style control panel for Kuaishou livestream sellers: account authorization, product sourcing, auto add/rotate…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/charlesnty612/live-stream-recorder/"><img src="plugins/charlesnty612/live-stream-recorder/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/charlesnty612/live-stream-recorder/"><strong>Live Stream Recorder</strong></a> · <sub><a href="https://github.com/charlesnty612">charlesnty612</a></sub><br>A native workbench for multi-platform livestream recording, danmaku analysis and highlight clipping…</td>
<td width="50%" valign="top"><a href="plugins/chang-yo/mail/"><img src="plugins/chang-yo/mail/icon-f8af29e6e6dc.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/chang-yo/mail/"><strong>Mail</strong></a> · <sub><a href="https://github.com/Dela-Agent-Project">Dela Agent Project</a> · <a href="https://github.com/Chang-Yo">Chang-Yo</a></sub><br>Connect an IMAP / SMTP mailbox, read and compose email, and let an Agent search mail and prepare drafts for review.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/huang-yi-dae/xhs-content-os/"><img src="plugins/huang-yi-dae/xhs-content-os/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/huang-yi-dae/xhs-content-os/"><strong>Note Content Workbench</strong></a> · <sub><a href="https://github.com/huang-yi-dae">huang-yi-dae</a></sub><br>Local-first workspace for notes, article and video scripts, 3:4 card layouts, pre-publication checks, SOP drafting, and an MCode copilot.</td>
<td width="50%" valign="top"><a href="plugins/brianchankobe/requirement-inbox/"><img src="plugins/brianchankobe/requirement-inbox/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/brianchankobe/requirement-inbox/"><strong>Requirement Inbox</strong></a> · <sub><a href="https://github.com/brianchankobe">brianchankobe</a></sub><br>A personal parking lot for ideas, requirements and desires: capture one in seconds and keep it parked so it stops interrupting you…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/mypc1995/resume-hr-review/"><img src="plugins/mypc1995/resume-hr-review/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/mypc1995/resume-hr-review/"><strong>Resume HR Review Workbench</strong></a> · <sub><a href="https://github.com/mypc1995">mypc1995</a></sub><br>Score a resume from an HR perspective and cross-check its timeline, metrics and wording.</td>
<td width="50%" valign="top"><a href="plugins/snowsky-10/snowcat-qq-console-mcode/"><img src="plugins/snowsky-10/snowcat-qq-console-mcode/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/snowsky-10/snowcat-qq-console-mcode/"><strong>SnowCat QQ Console</strong></a> · <sub><a href="https://github.com/Snowsky-10">Snowsky</a></sub><br>Control a SnowCat portable QQ service and its OneBot/MCP endpoint: start/stop, QR login and accounts, contacts and allow/deny lists…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/topmindspace/super-kanban/"><img src="plugins/topmindspace/super-kanban/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/topmindspace/super-kanban/"><strong>Super Kanban</strong></a> · <sub><a href="https://github.com/topmindspace">topmindspace</a></sub><br>Turn chat replies into tasks, track progress and review deliverables. AI is optional</td>
<td width="50%" valign="top"><a href="plugins/levavav/task-board/README.md"><img src="plugins/levavav/task-board/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/levavav/task-board/README.md"><strong>Task Board</strong></a> · <sub><a href="https://github.com/Levavav">Lev</a></sub><br>Task list with search, status and priority filters, sorting and full CRUD, stored on disk…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/fangbb-coder/miniapp-7ed729e1-1d05-4910-8b5e-7085dda1b556/"><img src="plugins/fangbb-coder/miniapp-7ed729e1-1d05-4910-8b5e-7085dda1b556/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/fangbb-coder/miniapp-7ed729e1-1d05-4910-8b5e-7085dda1b556/"><strong>Vendor Due Diligence Assessment</strong></a> · <sub><a href="https://github.com/fangbb-coder">fangbb-coder</a></sub><br>Record candidate suppliers and cooperation scenarios, review business registration, operational…</td>
<td width="50%" valign="top"><a href="plugins/zrl4142142/web-watch/"><img src="plugins/zrl4142142/web-watch/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/zrl4142142/web-watch/"><strong>Web Change Watch</strong></a> · <sub><a href="https://github.com/ZRL4142142">ZRL4142142</a></sub><br>Keeps watching price, stock, announcement, competitor and job pages in the background: when a page changes it pushes the change and…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/xiaobinger/wechat-mp-article-studio/"><img src="plugins/xiaobinger/wechat-mp-article-studio/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/xiaobinger/wechat-mp-article-studio/"><strong>WeChat Article Studio</strong></a> · <sub><a href="https://github.com/xiaobinger">xiaobinger</a></sub><br>Plan a WeChat Official Account article: cover and illustration slots rendered as real images…</td>
<td width="50%" valign="top"><a href="plugins/alanhean/weekly-planner/"><img src="plugins/alanhean/weekly-planner/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/alanhean/weekly-planner/"><strong>Weekly Planner</strong></a> · <sub><a href="https://github.com/Alanhean">Alanhean</a></sub><br>A local weekly planner: add tasks with a date and a priority, review them day by day, tick them off, and track the week's completion rate</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/sylvanxiao2/zugecang-find-warehouse/"><img src="plugins/sylvanxiao2/zugecang-find-warehouse/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/sylvanxiao2/zugecang-find-warehouse/"><strong>Zugecang Warehouse Finder</strong></a> · <sub><a href="https://github.com/sylvanxiao2">sylvanxiao2</a></sub><br>Search rental warehouses by city, use, area and rent, with an engineering-drawing map of every match.</td>
<td width="50%" valign="top"></td>
</tr>
</table>

### Models, Quota & Config

<table width="100%">
<tr>
<td width="50%" valign="top"><a href="plugins/hhw247485038/agent-quota-dashboard/"><img src="plugins/hhw247485038/agent-quota-dashboard/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/hhw247485038/agent-quota-dashboard/"><strong>Agent Quota Dashboard</strong></a> · <sub><a href="https://github.com/hhw247485038">hhw247485038</a></sub><br>Track subscription limits for MiniMax M Plan, Codex, OpenCode, and OpenDesign in a resizable Windows desktop window with compact quota rings.</td>
<td width="50%" valign="top"><a href="plugins/unclekfckfc/aihot-models/"><img src="plugins/unclekfckfc/aihot-models/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/unclekfckfc/aihot-models/"><strong>AIHOT Global Models</strong></a> · <sub><a href="https://github.com/unclekfckfc">unclekfckfc</a></sub><br>Dashboard of global and Chinese model releases, upgrades, and capability changes from AIHOT's public feed, with search, filters…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/hjm886/miniapp-8f9e6317-7549-466c-886a-c9055decd318/README.md"><img src="plugins/hjm886/miniapp-8f9e6317-7549-466c-886a-c9055decd318/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/hjm886/miniapp-8f9e6317-7549-466c-886a-c9055decd318/README.md"><strong>Execution Model Comparison Board</strong></a> · <sub><a href="https://github.com/hjm886">hjm886</a></sub><br>Compare candidate execution models under one guidance model with weighted scoring, then keep the resulting selection rules.</td>
<td width="50%" valign="top"><a href="plugins/hylouis233/expiry-guardian/"><img src="plugins/hylouis233/expiry-guardian/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/hylouis233/expiry-guardian/"><strong>Expiry Guardian</strong></a> · <sub><a href="https://github.com/Hylouis233">Hylouis</a></sub><br>Track credit and reset-card expiry from a local ledger you maintain, and get a &quot;spend the card or let the credits burn first&quot;…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/unclemoc/credit-cycler/"><img src="plugins/unclemoc/credit-cycler/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/unclemoc/credit-cycler/"><strong>King Of The Night Cycle</strong></a> · <sub><a href="https://github.com/UncleMoc">UncleMoc (BGISMALL)</a></sub><br>Watches the 5-hour window and the weekly quota: it resumes the tasks that stopped when the quota ran out, and…</td>
<td width="50%" valign="top"><a href="plugins/orangenekoo/minimaxcode-config-manager/"><img src="plugins/orangenekoo/minimaxcode-config-manager/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/orangenekoo/minimaxcode-config-manager/"><strong>MiniMax Code Config Manager</strong></a> · <sub><a href="https://github.com/OrangeNekoo">OrangeNekoo</a></sub><br>Back up and selectively restore local user-level MiniMax Code configuration: model providers and models, default model preferences…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/ocoomber/openrouter-model-manager/"><img src="plugins/ocoomber/openrouter-model-manager/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/ocoomber/openrouter-model-manager/"><strong>Model Manager</strong></a> · <sub><a href="https://github.com/ocoomber">ocoomber</a></sub><br>Browse, search, and enable/disable models in your <code>~/.minimax/config.yaml</code> with instant save, bulk actions, one-click undo, and automatic backups</td>
<td width="50%" valign="top"><a href="plugins/lingluo720/miniapp-7c1bae52-5602-4765-b74e-bc914e56001d/"><img src="plugins/lingluo720/miniapp-7c1bae52-5602-4765-b74e-bc914e56001d/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/lingluo720/miniapp-7c1bae52-5602-4765-b74e-bc914e56001d/"><strong>Model Token Usage Board</strong></a> · <sub><a href="https://github.com/lingluo720">lingluo720</a></sub><br>Dashboard of token usage by model and billing channel from the zcode history database and MiniMax Code sessions…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/7723qqq/quota-bottle/"><img src="plugins/7723qqq/quota-bottle/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/7723qqq/quota-bottle/"><strong>Quota Bottle</strong></a> · <sub><a href="https://github.com/7723qqq">7723qqq</a></sub><br>An octopus-shaped glass bottle that floats on your desktop and shows the remaining Token Plan quota from a login you configure…</td>
<td width="50%" valign="top"><a href="plugins/psypan826-glitch/session-cost-panel/"><img src="plugins/psypan826-glitch/session-cost-panel/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/psypan826-glitch/session-cost-panel/"><strong>Session Cost Panel</strong></a> · <sub><a href="https://github.com/psypan826-glitch">seeu-panpan</a></sub><br>View each conversation's token usage by turn and model call, and estimate its cost from unit prices you enter.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/amszuidas/mcode-token-usage-board/"><img src="plugins/amszuidas/mcode-token-usage-board/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/amszuidas/mcode-token-usage-board/"><strong>Token Usage Board</strong></a> · <sub><a href="https://github.com/amszuidas">amszuidas</a></sub><br>Explore local Token usage by date, model, and session, including input, output, and cache usage</td>
<td width="50%" valign="top"><a href="plugins/yanhy2000/mcode-usage-monitor/"><img src="plugins/yanhy2000/mcode-usage-monitor/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/yanhy2000/mcode-usage-monitor/"><strong>Token Usage Board</strong></a> · <sub><a href="https://github.com/yanhy2000">yanhy2000</a></sub><br>Watch local Token usage, output speed, and cache hit rate in near real time; filter by time range, model, and session</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/nahyuw/token-usage-widget/"><img src="plugins/nahyuw/token-usage-widget/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/nahyuw/token-usage-widget/"><strong>Token Usage Widget</strong></a> · <sub><a href="https://github.com/nahyuw">nahyuw</a></sub><br>A floating dial for your MiniMax account's Token quota, consumption rate and recent usage…</td>
<td width="50%" valign="top"></td>
</tr>
</table>

### Desktop Companions, Learning & Lifestyle

<table width="100%">
<tr>
<td width="50%" valign="top"><a href="plugins/jeff1933/miniapp-def027df-a79f-4912-b6f1-7fa8fcf9b901/"><img src="plugins/jeff1933/miniapp-def027df-a79f-4912-b6f1-7fa8fcf9b901/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/jeff1933/miniapp-def027df-a79f-4912-b6f1-7fa8fcf9b901/"><strong>2FA Authenticator</strong></a> · <sub><a href="https://github.com/Jeff1933">Jeff1933</a></sub><br>Generate local TOTP codes from a Base32 key or otpauth link, with a countdown and saved accounts.</td>
<td width="50%" valign="top"><a href="plugins/yaolewu/miniapp-603b8457-05aa-47f7-8ffa-b4d5dd7c0f5b/"><img src="plugins/yaolewu/miniapp-603b8457-05aa-47f7-8ffa-b4d5dd7c0f5b/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/yaolewu/miniapp-603b8457-05aa-47f7-8ffa-b4d5dd7c0f5b/"><strong>AI Infra Architecture Guide</strong></a> · <sub><a href="https://github.com/YaoleWu">YaoleWu</a></sub><br>An interactive guide to AI inference infrastructure architecture: Mooncake, NIXL and NCCL official docs in 7 chapters with 4 inline…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/cristinamadureira353-svg/ai-office/"><img src="plugins/cristinamadureira353-svg/ai-office/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/cristinamadureira353-svg/ai-office/"><strong>AI Office</strong></a> · <sub><a href="https://github.com/cristinamadureira353-svg">最爱双皮奶</a></sub><br>Manage five model-powered employees in a pixel office: client tasks, chats, breaks, meetings and quota-aware offline states; uses your own API keys</td>
<td width="50%" valign="top"><a href="plugins/charmmy2027/charmmy-word-quest-miniapp/"><img src="plugins/charmmy2027/charmmy-word-quest-miniapp/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/charmmy2027/charmmy-word-quest-miniapp/"><strong>Charmmy's New Year English Quest</strong></a> · <sub><a href="https://github.com/charmmy2027">charmmy2027</a></sub><br>A hand-drawn New Year English game: read the sentence, then knock down the monster holding the word that fits the blank.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/weekbin/chinese-divination/"><img src="plugins/weekbin/chinese-divination/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/weekbin/chinese-divination/"><strong>Chinese Divination</strong></a> · <sub><a href="https://github.com/weekbin">weekbin</a></sub><br>Cast hexagrams with the Plum Blossom method (time, number, three-coin, or daily), read the result through the classical body/use rules…</td>
<td width="50%" valign="top"><a href="plugins/llsktsl-debug/miniapp-52d26296-e0f9-462a-ab2f-e917d2508233/"><img src="plugins/llsktsl-debug/miniapp-52d26296-e0f9-462a-ab2f-e917d2508233/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/llsktsl-debug/miniapp-52d26296-e0f9-462a-ab2f-e917d2508233/"><strong>Daily News Briefing</strong></a> · <sub><a href="https://github.com/llsktsl-debug">llsktsl-debug</a></sub><br>A daily briefing page: news from overseas and independent outlets with Chinese-mainland official media filtered out…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/renmiantaohua123/gesture-guitar/"><img src="plugins/renmiantaohua123/gesture-guitar/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/renmiantaohua123/gesture-guitar/"><strong>Gesture Guitar</strong></a> · <sub><a href="https://github.com/renmiantaohua123">yuancoder</a></sub><br>Play guitar with hand gestures through the camera, with built-in songs and real-time scoring…</td>
<td width="50%" valign="top"><a href="plugins/meisijiya/learn-workbench/"><img src="plugins/meisijiya/learn-workbench/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/meisijiya/learn-workbench/"><strong>Learn Workbench</strong></a> · <sub><a href="https://github.com/meisijiya">meisijiya</a></sub><br>A teach-method learning workbench: mission, curriculum, per-lesson branch sessions, annotations, notes and a code-link panel…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/klarkxy/math-lens/"><img src="plugins/klarkxy/math-lens/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/klarkxy/math-lens/"><strong>Math &amp; Science Lens</strong></a> · <sub><a href="https://github.com/klarkxy">klarkxy</a></sub><br>Draw editable math and science figures from chat or classroom templates, then export SVG or PNG.</td>
<td width="50%" valign="top"><a href="plugins/minimax-ai/minimax-pet/"><img src="plugins/minimax-ai/minimax-pet/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/minimax-ai/minimax-pet/"><strong>MiniMax Pet</strong></a> · <sub><a href="https://github.com/MiniMax-AI">MiniMax</a></sub><br>Desktop chats, stacked task reminders, MiniMax subscription quota, Windows delivery previews and new Chao Yin animations</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/antianqi/mmx-octopus/"><img src="plugins/antianqi/mmx-octopus/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/antianqi/mmx-octopus/"><strong>MMX Octopus</strong></a> · <sub><a href="https://github.com/antianqi">antianqi</a></sub><br>A desktop companion that mirrors what your Agent is doing, chats with you in her own session, and can be driven by the Agent through four MCP tools</td>
<td width="50%" valign="top"><a href="plugins/roydevch/outfit-coach/"><img src="plugins/roydevch/outfit-coach/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/roydevch/outfit-coach/"><strong>Outfit Coach</strong></a> · <sub><a href="https://github.com/RoyDevCh">RoyDevCh</a></sub><br>Complete outfits by occasion for your height and weight, with a search keyword and shopping entries for every item.</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/1602winxp/pomodoro-sit-timer/"><img src="plugins/1602winxp/pomodoro-sit-timer/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/1602winxp/pomodoro-sit-timer/"><strong>Pomodoro Sit Reminder</strong></a> · <sub><a href="https://github.com/1602WinXP">1602WinXP</a></sub><br>A Pomodoro timer that only counts: an in-page sit reminder and sound when a segment ends…</td>
<td width="50%" valign="top"><a href="plugins/hanzijie/self-drive-route-planner/"><img src="plugins/hanzijie/self-drive-route-planner/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/hanzijie/self-drive-route-planner/"><strong>Self-drive Route Planner</strong></a> · <sub><a href="https://github.com/HanZijie">HanZijie</a></sub><br><strong>Official plugin</strong> for planning driving routes with place search, route alternatives, demo mode, and Xiaohongshu 3:4 itinerary cards</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/selyio666/model-maids/"><img src="plugins/selyio666/model-maids/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/selyio666/model-maids/"><strong>Signal Shift</strong></a> · <sub>SelYio666</sub><br>Three illustrated companions change shifts with the chat model and pair up during advisor calls.</td>
<td width="50%" valign="top"><a href="plugins/liuchen19960902/timezone-guard/"><img src="plugins/liuchen19960902/timezone-guard/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/liuchen19960902/timezone-guard/"><strong>Timezone Guard</strong></a> · <sub><a href="https://github.com/LiuChen19960902">FineCat</a></sub><br>Check the other side's local time before you message: the target city's clock turns into a green &quot;now is fine&quot;, yellow &quot;keep it short&quot;…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/chriswangc/vibe-learning/"><img src="plugins/chriswangc/vibe-learning/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/chriswangc/vibe-learning/"><strong>Vibe Learning</strong></a> · <sub><a href="https://github.com/Chriswangc">Chriswangc</a></sub><br>Ask one question and the AI explains it while drawing a diagram for you; or learn a skill as a roadmap, or take a course with slides…</td>
<td width="50%" valign="top"><a href="plugins/chimyves/miniapp-d868fead-7427-4a03-97ae-67fb68b0b4c6/"><img src="plugins/chimyves/miniapp-d868fead-7427-4a03-97ae-67fb68b0b4c6/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/chimyves/miniapp-d868fead-7427-4a03-97ae-67fb68b0b4c6/"><strong>World Clock</strong></a> · <sub><a href="https://github.com/chimyves">chimyves</a></sub><br>A multi-city world clock with a 151-city catalog across 114 IANA time zones, live 12/24-hour clocks, automatic daylight saving…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/yujiachen-y/xinyu-daily/"><img src="plugins/yujiachen-y/xinyu-daily/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/yujiachen-y/xinyu-daily/"><strong>Xinyu Island</strong></a> · <sub><a href="https://github.com/yujiachen-y">yujiachen-y</a></sub><br>A cozy daily-mood island that plays like an indie game: an inspiration card shaped by your answers, mood stickers, a joy jar…</td>
<td width="50%" valign="top"><a href="plugins/lixiangroir-ideal/weather-news-board/"><img src="plugins/lixiangroir-ideal/weather-news-board/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/lixiangroir-ideal/weather-news-board/"><strong>天气 · 新闻看板</strong></a> · <sub><a href="https://github.com/lixiangroir-Ideal">lixiangroir-Ideal</a></sub><br>One dashboard page for live weather, A-share and gold, silver, crude oil and Bitcoin quotes, and seven switchable columns…</td>
</tr>
<tr>
<td width="50%" valign="top"><a href="plugins/lixiangroir-ideal/weather-news-float/"><img src="plugins/lixiangroir-ideal/weather-news-float/icon.png" width="20" height="20" alt="" align="absmiddle"></a> <a href="plugins/lixiangroir-ideal/weather-news-float/"><strong>天气 · 行情挂件</strong></a> · <sub><a href="https://github.com/lixiangroir-Ideal">lixiangroir-Ideal</a></sub><br>A small always-on-top desktop widget with the current weather, a three-day outlook…</td>
<td width="50%" valign="top"></td>
</tr>
</table>
<!-- miniapps-showcase:end -->

## Getting started

### Requirements

Use a MiniMax Code desktop version that supports MiniApps. Check the app's README for tested client versions, operating systems, configuration, and known limitations. Compatibility is documented per app. Apps that use newer capabilities need a newer client, and older versions cannot install them: running Agent tasks or opening in their own window needs MiniMax Code 3.1.2 or later; reading your conversations, calling your installed tools, or using the microphone needs 3.1.6 or later; using the camera or showing system notifications needs 3.1.9 or later; following which MiniMax Code page you are on needs 3.1.11 or later; declaring `surface.widget` metadata needs 3.1.15 or later; opening files by extension needs 3.1.18 or later; and apps written against the grouped `permissions` manifest or `window.miniapp` APIs need 3.1.20 or later. From 3.1.6 you can switch off each permission an app declares, one by one, in its plugin details.

### 1. Download

Select **Code → Download ZIP** on this repository and extract the archive, or clone it:

```sh
git clone https://github.com/MiniMax-AI/MiniMax-Code-MiniApps.git
```

Find the app you want under `plugins/<github-username>/` and read its README, including which local files or network services it accesses.

### 2. Install

Copy the **entire plugin directory**, including the hidden `.minimax-plugin` directory, into `<dataDir>/plugins/`.

By default, `<dataDir>` is the `.minimax` directory in your home folder (`~/.minimax`), so plugins go in `~/.minimax/plugins/`. If you have configured a different data directory, use that directory instead.

For Token Usage Board:

```text
Repository: plugins/amszuidas/mcode-token-usage-board/
Install to: <dataDir>/plugins/mcode-token-usage-board/
```

The installed manifest must be at:

```text
<dataDir>/plugins/mcode-token-usage-board/.minimax-plugin/plugin.json
```

The author directory (`amszuidas/`) only groups contributions in the repository. Copy the plugin directory directly into the client's `plugins/` directory, without that extra author level.

From MiniMax Code 3.1.11 you can import an app instead of copying it: on the Plugins page, choose **Create**, then **Import from a Git repository** under Mini App, and paste the URL of the plugin directory, for example `https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/tree/main/plugins/amszuidas/mcode-token-usage-board`. The client downloads the whole repository (over 200 MiB) and gives up after five minutes, so on a slow connection install manually instead. Earlier clients cannot import from this repository because it is larger than their 128 MiB limit.

### 3. Open

Restart MiniMax Code, confirm that the plugin is recognized and enabled, and open the MiniApp following its README. For Token Usage Board, ask the Agent to open “Token 用量看板”.

To update an app, close it and exit MiniMax Code, then replace its complete plugin directory. Keep any backup outside `plugins/` and follow the app's instructions for preserving its data. To uninstall, close the app and exit the client before removing its plugin directory; separately stored app data may remain.

## Contributing

Tools, games, visualizations, and small experiments are all welcome. To share a MiniApp:

1. Fork the repository, copy `examples/hello-miniapp/` to `plugins/<your-github-username>/<plugin-id>/`, and build your app there. The package rules are in [`docs/`](docs/package-contract.md); AI coding agents read [`AGENTS.md`](AGENTS.md) automatically.
2. Include a README, a license, and any required runtime files. Document setup, data access, and what you have tested.
3. Add the plugin's bilingual [`catalog.json`](docs/catalog.md) without editing the generated README tables, run `npm run check`, and open a pull request.

Use a lowercase GitHub username for the author directory. The plugin directory name must match `.minimax-plugin/plugin.json` → `name`, and **plugin IDs must be unique across the repository**, since the author directory is not part of the installed path.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full contribution guide.

## Questions and feedback

Use [GitHub Issues](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/issues) to report a problem or suggest an app or improvement. For an app issue, include its ID and version, your MiniMax Code version, operating system, steps to reproduce, and the expected and actual behavior. Remove credentials and private session content from logs and screenshots.

To ask for a runtime capability that MiniApps do not have yet, such as a new `context` API or window behaviour, comment on the pinned [capability wishlist](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/issues/9) instead of opening a new issue.

## License

This repository is licensed under the [MIT License](LICENSE). Individual MiniApps are governed by the licenses included in their own directories.

<details>
<summary><sub>Machine-readable catalog index (for MiniApp Market)</sub></summary>

<!-- miniapps-catalog:start -->
| MiniApp | What it does | Author |
| --- | --- | --- |
| [MiniMax Bot](plugins/minimax-ai/minimax-bot/) | **Official plugin** that turns MiniMax Code into an always-on team of Bots: a Chief Bot builds the team, group chats hand work between members with `@` mentions, and every Bot has its own memory, scheduled tasks, and usage stats. Requires MiniMax Code 3.1.2 or later | [MiniMax-AI](https://github.com/MiniMax-AI) |
| [MiniMax Pet](plugins/minimax-ai/minimax-pet/) | Desktop chats, stacked task reminders, MiniMax subscription quota, Windows delivery previews and new Chao Yin animations. Requires MiniMax Code 3.1.6 or later. Conversation navigation requires 3.1.11 or later. | [MiniMax](https://github.com/MiniMax-AI) |
| [Self-drive Route Planner](plugins/hanzijie/self-drive-route-planner/) | **Official plugin** for planning driving routes with place search, route alternatives, demo mode, and Xiaohongshu 3:4 itinerary cards | [HanZijie](https://github.com/HanZijie) |
| [CadQuery Viewer](plugins/hanzijie/cq-viewer/) | Opened in a conversation, lists the STL / STEP models in that conversation's folder (STEP keeps assembly part names, colours, and real CAD edges) and orbits around whatever point you press on; watch models pushed from CadQuery scripts, and mark positions on the model to send to the conversation in one click; one more click has a background Agent render the current view's white model into a finished product image with MiniMax image generation, following your own description; MCP tools let the AI add model folders and open models, and a CadQuery parametric-design skill is bundled | [HanZijie](https://github.com/HanZijie) · [flowful-ai](https://github.com/flowful-ai) |
| [Cutline](plugins/klarkxy/cutline/) | Browser-based video editor: timeline cuts, captions, motion graphics, grading and export, cut from chat by the Agent | [klarkxy](https://github.com/klarkxy) |
| [AI Node Canvas](plugins/antianqi/ai-node-canvas/) | An infinite-canvas node graph for MiniMax Code: wire text, image, video and audio runs into a graph, let each result flow downstream, cut a clip on a timeline, split a soundtrack off a video, and run media tools on any result | [antianqi](https://github.com/antianqi) |
| [Editor](plugins/klarkxy/editor/) | A side-panel Notion-style Markdown editor that syncs live edits and cursor position before each chat turn, letting the Agent continue, polish, and proofread text concurrently without overwriting user typing. | [klarkxy](https://github.com/klarkxy) |
| [Repo X-Ray](plugins/yujiachen-y/repo-xray/) | Understand a codebase from its Git history: a code map you can drill into, hotspots and bug magnets, high-risk files, owners and knowledge loss, commit rhythm and firefighting, and the tech stack. Works with GitHub, GitLab, and local repositories; analysis runs on your machine. The interface is in Chinese and English | [yujiachen-y](https://github.com/yujiachen-y) |
| [2FA Authenticator](plugins/jeff1933/miniapp-def027df-a79f-4912-b6f1-7fa8fcf9b901/) | Generate local TOTP codes from a Base32 key or otpauth link, with a countdown and saved accounts. | [Jeff1933](https://github.com/Jeff1933) |
| [Agent Flow](plugins/huixin615/agent-flow/) | Import this plugin's Hook event file to inspect native task calls and sub-agent lifecycles, with exact task-to-child links when IDs are available. Choose a recorded chat or the latest imported record; no Host session files are opened. Requires MiniMax Code 3.1.4 or later | [Huixin615](https://github.com/Huixin615) |
| [Agent Quota Dashboard](plugins/hhw247485038/agent-quota-dashboard/) | Track subscription limits for MiniMax M Plan, Codex, OpenCode, and OpenDesign in a resizable Windows desktop window with compact quota rings. | [hhw247485038](https://github.com/hhw247485038) |
| [Agent Roundtable](plugins/lyh2008726/agent-roundtable/) | Seat several Agents in one room: they take turns, split the work on a shared task board, and a moderator closes the goal. | [lyh2008726](https://github.com/lyh2008726) |
| [AI Infra Architecture Guide](plugins/yaolewu/miniapp-603b8457-05aa-47f7-8ffa-b4d5dd7c0f5b/) | An interactive guide to AI inference infrastructure architecture: Mooncake, NIXL and NCCL official docs in 7 chapters with 4 inline diagrams, 8 self-test questions with notes, and locally saved reading progress. Requires MiniMax Code 3.1.20 or later. | [YaoleWu](https://github.com/YaoleWu) |
| [AI Office](plugins/cristinamadureira353-svg/ai-office/) | Manage five model-powered employees in a pixel office: client tasks, chats, breaks, meetings and quota-aware offline states; uses your own API keys | [最爱双皮奶](https://github.com/cristinamadureira353-svg) |
| [AIHOT Global Models](plugins/unclekfckfc/aihot-models/) | Dashboard of global and Chinese model releases, upgrades, and capability changes from AIHOT's public feed, with search, filters, and on-demand refresh. | [unclekfckfc](https://github.com/unclekfckfc) |
| [AirTerm](plugins/leorand-dev/airterm/) | Keep SSH, RDP and VNC hosts in one list and connect from inside MiniMax Code: a full terminal, an in-page WASM RDP engine with a guacd fallback, VNC, and an Ask Agent button that explains what went wrong | [Leorand-dev](https://github.com/Leorand-dev) |
| [An-bot-team](plugins/antianqi/an-bot-team/) | Today's bot is one person wearing several masks, taking turns with you. An-bot-team gives you a team instead: members with different skills and temperaments, each guarding one field, and they can argue about the same question from different angles | [antianqi](https://github.com/antianqi) |
| [Analysis Workbench](plugins/moonlightclarity/analysis-workbench/) | Work through a hard question with your Agent: set evidence against every explanation, quote sources by page, test the answer with 581 methods, and find the gaps | [MoonlightClarity](https://github.com/MoonlightClarity) |
| [Anatomy Gallery](plugins/zch0227/anatomy-gallery/) | A gallery for interactive isometric figures made with the anatomy skill: hang them in rooms you organize, view light and dark editions full screen, keep every version, and have an Agent create or edit figures from the gallery with a per-run process log. The anatomy skill is bundled. Requires MiniMax Code 3.1.2 or later | [zch0227](https://github.com/zch0227) |
| [Blender Direct](plugins/sixtysevenlf/mcode-blender-miniapp/) | Drive a live Blender session and background headless jobs through six Agent tools, with the bundled R54 modeling skill. | [sixtysevenlf](https://github.com/sixtysevenlf) |
| [Boldy Lighting Laboratory](plugins/mixasko/boldy-lighting-laboratory/) | A Three.js physical-lighting reference on a 3D mannequin: 13 illustrative lighting presets with key-light, ambient/fill, exposure, camera, head and facial-morph controls, and saved lighting recipes. Bring your own mannequin GLB. | [Mixasko](https://github.com/Mixasko) |
| [Bunny Ball](plugins/antianqi/bunny-ball/) | An extended form of Bunny, and the single entry point to it, openable anytime, anywhere — a desktop floating ball that mirrors your current Bunny session: drag it anywhere, click to open a chat window whose messages sync both ways with that session. | [antianqi](https://github.com/antianqi) |
| [Bunny Space Station](plugins/andre-1998/bunny-space-station/) | A read-only command deck for a local agent's task and session records: four status buckets, memory-style search, deliverables you can preview or reveal in place | [Andre-1998](https://github.com/Andre-1998) |
| [Cangshu Zhitou](plugins/jared73/cangshu-zhitou/) | A lightweight market dashboard for watchlists, A-share and US indices and rankings, dark-market contracts, US funds, stock and ETF search, intraday and MA/MACD charts, news, plus AI analysis and a daily briefing through MiniMax Code's built-in model. | [jared73](https://github.com/jared73) |
| [Charmmy's New Year English Quest](plugins/charmmy2027/charmmy-word-quest-miniapp/) | A hand-drawn New Year English game: read the sentence, then knock down the monster holding the word that fits the blank. | [charmmy2027](https://github.com/charmmy2027) |
| [Chendi](plugins/9720cc/chendi/) | Clarify a thought that has turned to mush, then rehearse the conversation you are dreading. Voice in, text out. | [9720cc](https://github.com/9720cc) |
| [Chinese Divination](plugins/weekbin/chinese-divination/) | Cast hexagrams with the Plum Blossom method (time, number, three-coin, or daily), read the result through the classical body/use rules, and browse all sixty-four hexagrams with a ganzhi almanac | [weekbin](https://github.com/weekbin) |
| [CleanShare](plugins/apageoflove/cleanshare/README.md) | Redact logs or screenshots with local OCR. Pick suggested regions or mask whole lines, and reopen confirmed redacted copies from local history. | [apageoflove](https://github.com/apageoflove) |
| [Cursor Session Migration](plugins/jude5201/cursor-session-migration/) | Scan the Cursor agent transcripts on this machine, choose the ones you want, and migrate them into MiniMax Code as native sessions you can open from the task list | [Jude5201](https://github.com/Jude5201) |
| [Daily News Briefing](plugins/llsktsl-debug/miniapp-52d26296-e0f9-462a-ab2f-e917d2508233/) | A daily briefing page: news from overseas and independent outlets with Chinese-mainland official media filtered out, plus on-this-day history, people of the day and a picture of the day from Chinese Wikipedia; it refreshes every hour and marks what is new. Requires MiniMax Code 3.1.20 or later | [llsktsl-debug](https://github.com/llsktsl-debug) |
| [DeepSeek Chat Migration](plugins/danielwalnut/deepseek-chat-migration/) | Preview official DeepSeek web exports locally, restore branches and attachments, and import selected conversations as native MiniMax Code sessions with a bundled importer | [DanielWalnut](https://github.com/DanielWalnut) |
| [DesignCraft Books](plugins/scopweb/designcraft-books/) | Manage DesignCraft books and export a whole book to a single PDF through the DesignCraft CLI. | [scopweb](https://github.com/scopweb) |
| [Disk Insight](plugins/zch0227/disk-insight/) | See where disk space went on macOS and Windows with a sunburst space map, find junk files sorted into three safety tiers, large and duplicate files, and how much code repositories and Git worktrees take; ask an Agent about any item, and permanently delete what you select after a confirmation that lists every item. Requires MiniMax Code 3.1.2 or later | [zch0227](https://github.com/zch0227) |
| [Docx Studio](plugins/ryze-t/docx-studio/) | A local Word editor: read and edit .docx with a Word-style ribbon, let an AI assistant change the document by chat or on a selection, and roll back through a version timeline. | [Ryze-T](https://github.com/Ryze-T) |
| [Douyin Extractor](plugins/eijdmslpk/douyin-extractor/) | Paste a Douyin share link and the post type is detected automatically: it lists every rendition the platform really serves and downloads the highest-resolution watermark-free MP4, or fetches every original image plus the live-photo clips of an image post; no account, no cookie, no login | [eijdmslpk](https://github.com/eijdmslpk) |
| [Douyin Live Control](plugins/charlesnty612/douyin-live-tool/) | A Douyin live-room control desk: QR sign-in, product explainer pop-ups, timed chat messages, comment listening with AI replies, bulk add to explainer slots, red-packet drops, and auto start/stop on live status; Windows only | [charlesnty612](https://github.com/charlesnty612) |
| [Dynamic Workflow Console](plugins/stevenjj33/workflow-console/) | Run and supervise MiniMax Code dynamic workflows from one page: live status, a stage-and-dependency flow graph, per-node output, approval and control, templates, and report export | [stevenjj33](https://github.com/stevenjj33) |
| [Execution Model Comparison Board](plugins/hjm886/miniapp-8f9e6317-7549-466c-886a-c9055decd318/README.md) | Compare candidate execution models under one guidance model with weighted scoring, then keep the resulting selection rules. | [hjm886](https://github.com/hjm886) |
| [Expiry Guardian](plugins/hylouis233/expiry-guardian/) | Track credit and reset-card expiry from a local ledger you maintain, and get a "spend the card or let the credits burn first" recommendation with the reasoning spelled out | [Hylouis](https://github.com/Hylouis233) |
| [Express Media](plugins/andre-1998/express-media/) | Compress a video to the size each platform accepts and report whether it fits; the bundled limits table shows where every number comes from | [Andre-1998](https://github.com/Andre-1998) |
| [FactScribe Paper Workbench](plugins/unclemoc/factscribe/) | A local workbench for writing papers: open your manuscript projects, read the check report, the fact ledger and the knowledge base, and let the assistant propose edits you approve before anything reaches the file. 17 MCP tools, read-mostly by design; every write is gated by your confirmation. Requires MiniMax Code 3.1.2 or later | [UncleMoc (BGISMALL)](https://github.com/UncleMoc) |
| [Fiora Code Audit](plugins/ryze-t/fiora-audit/) | Run local, evidence-first static security audits on source repositories with traceable AI review. | [Ryze-T](https://github.com/Ryze-T) |
| [Gesture Guitar](plugins/renmiantaohua123/gesture-guitar/) | Play guitar with hand gestures through the camera, with built-in songs and real-time scoring; hand tracking and audio synthesis run entirely on your machine. | [yuancoder](https://github.com/renmiantaohua123) |
| [Git Commit Tree](plugins/microbiosis/git-tree/) | Inspect a local Git repo's commit history with a swim-lane graph, branches/tags, commit detail, and per-file change stats; persisted filter preferences and optional auto-refresh | [Microbiosis](https://github.com/Microbiosis) |
| [GitHub Star Shelf](plugins/start3208/github-star-shelf/) | Turn your GitHub stars into collections you can search and ask the AI to explain in plain language: from the README alone, or after it has read a shallow clone of the code. One session per project, your own notes, and collections the Agent can arrange | [start3208](https://github.com/start3208) |
| [Guangzhou Pazhou-Canton Tower 3D Scene](plugins/juzicj/gz-pazhou-city/) | A third-person 3D walk through Guangzhou's Pazhou-Canton Tower waterfront built from OpenStreetMap data, with day/night lighting, traffic and a circular minimap | [juzicj](https://github.com/juzicj) |
| [H3-Image-Executor](plugins/liddalidd/h3-image-executor/) | Turn one sentence into verified 4K images: it plans the shot list, searches for reference images, generates, reviews each image by looking at it, corrects colour cast, runs a bounded fix loop and delivers the result with an acceptance report; multi-image runs generate a character sheet first so the same subject stays the same subject. Needs an H3-Image endpoint and key you configure yourself. Requires MiniMax Code 3.1.6 or later | [liddalidd](https://github.com/liddalidd) |
| [iPhone Interface](plugins/zxcvbnm2002/miniapp-c7069059-7166-44a3-a655-6bc7619f133c/) | View a connected iPhone or simulator on macOS with live USB video when available and automatic screenshot fallback; control a real iPhone through the iPhone Use plugin. Requires macOS with Xcode command line tools, MiniMax Code 3.1.20 or later, and Phone Use for touch control | [zxcvbnm2002](https://github.com/zxcvbnm2002) |
| [King Of The Night Cycle](plugins/unclemoc/credit-cycler/) | Watches the 5-hour window and the weekly quota: it resumes the tasks that stopped when the quota ran out, and — once you arm it in the panel — spends the earliest-expiring reset card when the level drops below your threshold. Auto-spend can only be armed by you in the panel; the Agent's tools cannot turn it on, and the grant expires by itself (8 hours by default, 24 at most). Requires MiniMax Code 3.1.20 or later. | [UncleMoc (BGISMALL)](https://github.com/UncleMoc) |
| [Kuaishou Live Assistant](plugins/charlesnty612/kuaishou-live-tool/) | A desktop-style control panel for Kuaishou livestream sellers: account authorization, product sourcing, auto add/rotate, follow assistant and local run logs | [charlesnty612](https://github.com/charlesnty612) |
| [Learn Workbench](plugins/meisijiya/learn-workbench/) | A teach-method learning workbench: mission, curriculum, per-lesson branch sessions, annotations, notes and a code-link panel; lesson file links open the matching lines in an in-app panel | [meisijiya](https://github.com/meisijiya) |
| [Live Stream Recorder](plugins/charlesnty612/live-stream-recorder/) | A native workbench for multi-platform livestream recording, danmaku analysis and highlight clipping; the recording engine is downloaded on demand after you agree | [charlesnty612](https://github.com/charlesnty612) |
| [Local Market Board](plugins/jzlikewei/kurumi-monitor/) | Watch your own machine as a stock terminal: CPU, GPU, temperature, memory, disk, network and every running process become listed stocks with live candlesticks, moving averages, a watchlist, a leaderboard and a trade tape, on macOS and Windows. Requires minimax Code 3.1.2 or later | [jzlikewei](https://github.com/jzlikewei) |
| [Mail](plugins/chang-yo/mail/) | Connect an IMAP / SMTP mailbox, read and compose email, and let an Agent search mail and prepare drafts for review. | [Dela Agent Project](https://github.com/Dela-Agent-Project) · [Chang-Yo](https://github.com/Chang-Yo) |
| [Mailgun Dashboard](plugins/boldandigital/mailgun-dashboard/) | Delivery stats, DNS health and recent events for your Mailgun sending domains. | [boldandigital](https://github.com/boldandigital) |
| [Math & Science Lens](plugins/klarkxy/math-lens/) | Draw editable math and science figures from chat or classroom templates, then export SVG or PNG. | [klarkxy](https://github.com/klarkxy) |
| [MCP OAuth Console](plugins/microbiosis/mcp-oauth-console/) | Sign in to MCP servers that require OAuth: device-code or authorization-code + PKCE flow, the `Authorization` header written into the MCP configuration, and an opt-in refresh before expiry | [Microbiosis](https://github.com/Microbiosis) |
| [Mind Map in Seconds](plugins/shiyaling666/miniapp-3b61ffe8-758a-4326-8e4b-aa65681a3753/) | Point it at a source folder and get a responsibility mind map, a cross-file call graph, a newcomer reading route and teacher-style teaching comments. | [shiyaling666](https://github.com/shiyaling666) |
| [MiniApp Market](plugins/charlesnty612/miniapp-market/) | Browse community MiniApps, review permissions, and install, update, uninstall or roll back MiniApps on macOS and Windows. | [charlesnty612](https://github.com/charlesnty612) · dazhi |
| [MiniMax Code Config Manager](plugins/orangenekoo/minimaxcode-config-manager/) | Back up and selectively restore local user-level MiniMax Code configuration: model providers and models, default model preferences, user MCP servers, and personal AGENTS.md rules. Sensitive items are always encrypted with AES-256-GCM, and imports show a per-item diff before you apply them. | [OrangeNekoo](https://github.com/OrangeNekoo) |
| [MiniMax Photo](plugins/webguhui/minimax-photo/) | Layered image editing with an in-app AI assistant, local recovery and programmatic editing tools | [WebGuHui](https://github.com/WebGuHui) |
| [Minimax SSH](plugins/beijinghulei139/ssh-terminal/) | Keep SSH servers in one local list and open an interactive terminal inside MiniMax Code, with encrypted password storage, masked addresses, live CPU and memory for connected Linux hosts, Chinese input and 10 eye-care themes | [beijinghulei139](https://github.com/beijinghulei139) |
| [MiniMax Video](plugins/webguhui/minimax-video/) | Local video editing with captions, a host Agent assistant, reviewable timeline edits, and MP4/MP3 export | [WebGuHui](https://github.com/WebGuHui) |
| [MiniMax-ide-tree](plugins/beijinghulei139/minimax-ide-tree/) | A lightweight code workbench for MiniMax Code: project tree, syntax-highlighted viewer, global search, symbol outline and import jump, image, read-only PDF/DOCX and sandboxed HTML preview, read-only Git diffs, SQL ER diagrams and a project-wide code call hierarchy graph (file/method/focus granularity, drill-down and chain highlighting), eight read-only MCP tools for the host Agent, AI explain/review and one-click Chinese comments, Markdown export to PDF/Word, and ▶️ one-click project run; whole-workbench zoom with ⌘+/⌘- (Ctrl+/Ctrl- on Windows/Linux) and ⌘0/Ctrl0 reset, persisted at 60%–200%; file writes, export document saving, script execution, and opening arbitrary directories are off by default and can be enabled per feature in Access settings. Includes the ide-tree-guide Skill for Agent guidance. | [beijinghulei139](https://github.com/beijinghulei139) |
| [MJ Universe Prompt Studio](plugins/chenbx-cn/mj-prompt-studio/) | Assemble ready-to-copy image prompts for MJ Universe Campus style AI short drama, with the locked style suffix, negative prompt, motion prompt and voice card attached. | [chenbx-cn](https://github.com/chenbx-cn) |
| [MMX Octopus](plugins/antianqi/mmx-octopus/) | A desktop companion that mirrors what your Agent is doing, chats with you in her own session, and can be driven by the Agent through four MCP tools | [antianqi](https://github.com/antianqi) |
| [Model Manager](plugins/ocoomber/openrouter-model-manager/) | Browse, search, and enable/disable models in your `~/.minimax/config.yaml` with instant save, bulk actions, one-click undo, and automatic backups | [ocoomber](https://github.com/ocoomber) |
| [Model Token Usage Board](plugins/lingluo720/miniapp-7c1bae52-5602-4765-b74e-bc914e56001d/) | Dashboard of token usage by model and billing channel from the zcode history database and MiniMax Code sessions, with plan vs API-key split, DeepSeek breakdown, usage trend, per-model details, and optional (off by default) live MiniMax subscription quota (5-hour and weekly windows with reset times) | [lingluo720](https://github.com/lingluo720) |
| [MoMo Collab](plugins/amszuidas/momo-collab/) | A project steward that turns stray thoughts, screenshots, and links into ideas, writes clear ideas up as tasks, runs each task in its own Agent session with a full handoff, checks the result against your done criteria, and tracks everything on a board. Requires MiniMax Code 3.1.2 or later | [amszuidas](https://github.com/amszuidas) |
| [Note Content Workbench](plugins/huang-yi-dae/xhs-content-os/) | Local-first workspace for notes, article and video scripts, 3:4 card layouts, pre-publication checks, SOP drafting, and an MCode copilot. | [huang-yi-dae](https://github.com/huang-yi-dae) |
| [OpenFilm](plugins/cristinamadureira353-svg/openfilm/) | Run OpenFilm inside MiniMax Code with the desktop interface: Studio editor, chat column and local agents, with a web-Studio fallback | [最爱双皮奶](https://github.com/cristinamadureira353-svg) |
| [OpenViking Mini Studio](plugins/openviking/mini-studio/) | Browse and search your OpenViking context read-only, preview it, and add selected URIs or content to the chat | OpenViking |
| [Outfit Coach](plugins/roydevch/outfit-coach/) | Complete outfits by occasion for your height and weight, with a search keyword and shopping entries for every item. | [RoyDevCh](https://github.com/RoyDevCh) |
| [Plugin Listing Workbench](plugins/zhuyankarl/submission-workbench/) | Prepare a plugin submission: fill in the manifest and listing fields, check every required field and cross-file consistency, then download a reviewable listing package that names what is missing; a bundled Skill gives the Agent the same checklist | [zhuyankarl](https://github.com/zhuyankarl) |
| [Pomodoro Sit Reminder](plugins/1602winxp/pomodoro-sit-timer/) | A Pomodoro timer that only counts: an in-page sit reminder and sound when a segment ends, with no timer lock and no enforced rest length; reminders from a single file or a folder in sequence or shuffled, with single-track loop and loudness matching | [1602WinXP](https://github.com/1602WinXP) |
| [Postman Lite](plugins/ssugarr/postman-lite/) | A lightweight local API request tool: build requests, send them through a local proxy that sidesteps browser CORS limits, and inspect responses, with collections kept as plain JSON | [ssugarr](https://github.com/ssugarr) |
| [Prompt Enhancer](plugins/skypata/prompt-enhancer/) | Rewrite a one-line request into a complete prompt for a coding assistant; the model list and reasoning levels come from MiniMax Code's own configuration, and the rewrite runs on your signed-in account | [skypata](https://github.com/skypata) |
| [Quota Bottle](plugins/7723qqq/quota-bottle/) | An octopus-shaped glass bottle that floats on your desktop and shows the remaining Token Plan quota from a login you configure yourself, with the liquid level and opacity following the remaining share, and a device-code login plus an opt-in local token-usage estimate as fallbacks | [7723qqq](https://github.com/7723qqq) |
| [Requirement Inbox](plugins/brianchankobe/requirement-inbox/) | A personal parking lot for ideas, requirements and desires: capture one in seconds and keep it parked so it stops interrupting you, then push exactly one thing at a time. Filter by status and type, sort by priority or creation time, export the whole board as JSON or Markdown, and import a JSON backup that merges by id. | [brianchankobe](https://github.com/brianchankobe) |
| [Resume HR Review Workbench](plugins/mypc1995/resume-hr-review/) | Score a resume from an HR perspective and cross-check its timeline, metrics and wording. | [mypc1995](https://github.com/mypc1995) |
| [Rust Fit Judge](plugins/weixingyu-wxy/rust-fit-judge/) | Decide whether a project should be written in Rust, and get the reasoning, the risks, the next step, and the alternatives. | [weixingyu-wxy](https://github.com/weixingyu-wxy) |
| [Session Cost Panel](plugins/psypan826-glitch/session-cost-panel/) | View each conversation's token usage by turn and model call, and estimate its cost from unit prices you enter. | [seeu-panpan](https://github.com/psypan826-glitch) |
| [Session Trajectory](plugins/avatasia/mmc-trajectory/) | Browse a conversation's model trajectory: messages, reasoning, tool calls and results, Token usage, and per-turn timing | [avatasia](https://github.com/avatasia) |
| [Signal Shift](plugins/selyio666/model-maids/) | Three illustrated companions change shifts with the chat model and pair up during advisor calls. | SelYio666 |
| [Site QA](plugins/lonelyguy-se1/site-qa/) | Check local HTML/robots/sitemap for SEO and accessibility gaps, then ask the agent to fix them (Mini App + skill/CLI). Requires MiniMax Code 3.1.6 or later | [LonelyGuySE1](https://github.com/LonelyGuy-SE1) |
| [Skill Inspector](plugins/apageoflove/skill-inspector/README.md) | Inspect a skill or plugin before installing it. Scan a folder, ZIP or public GitHub repository for commands, external domains and paths outside the package. Compare two scans to see what changed. | [apageoflove](https://github.com/apageoflove) |
| [SnowCat QQ Console](plugins/snowsky-10/snowcat-qq-console-mcode/) | Control a SnowCat portable QQ service and its OneBot/MCP endpoint: start/stop, QR login and accounts, contacts and allow/deny lists, and AI auto-reply settings. | [Snowsky](https://github.com/Snowsky-10) |
| [Super Kanban](plugins/topmindspace/super-kanban/) | Turn chat replies into tasks, track progress and review deliverables. AI is optional. Requires MiniMax Code 3.1.20 or later. | [topmindspace](https://github.com/topmindspace) |
| [Task Board](plugins/levavav/task-board/README.md) | Task list with search, status and priority filters, sorting and full CRUD, stored on disk; the Agent reads and manages the same tasks through MCP tools, runs a task with its worklog on the card, and folders group the tasks of one project for a single Agent. | [Lev](https://github.com/Levavav) |
| [Timezone Guard](plugins/liuchen19960902/timezone-guard/) | Check the other side's local time before you message: the target city's clock turns into a green "now is fine", yellow "keep it short", or red "go to sleep" verdict. Requires MiniMax Code 3.1.2 or later | [FineCat](https://github.com/LiuChen19960902) |
| [Token Usage Board](plugins/amszuidas/mcode-token-usage-board/) | Explore local Token usage by date, model, and session, including input, output, and cache usage | [amszuidas](https://github.com/amszuidas) |
| [Token Usage Board](plugins/yanhy2000/mcode-usage-monitor/) | Watch local Token usage, output speed, and cache hit rate in near real time; filter by time range, model, and session | [yanhy2000](https://github.com/yanhy2000) |
| [Token Usage Widget](plugins/nahyuw/token-usage-widget/) | A floating dial for your MiniMax account's Token quota, consumption rate and recent usage, with an always-on-top popup window and a bilingual settings page | [nahyuw](https://github.com/nahyuw) |
| [UI Motion Library](plugins/lyh2008726/ui-motion-library/) | Browse 32 runnable UI interaction and motion patterns with copy-ready code and a global easing-curve editor. | [lyh2008726](https://github.com/lyh2008726) |
| [Vendor Due Diligence Assessment](plugins/fangbb-coder/miniapp-7ed729e1-1d05-4910-8b5e-7085dda1b556/) | Record candidate suppliers and cooperation scenarios, review business registration, operational, judicial and public-sentiment risk points, get a risk level and a structured cooperation recommendation under one fixed rubric, compare companies side by side, and export one report per company. Fetches data through the Qichacha Connector when connected. Requires MiniMax Code 3.1.20 or later | [fangbb-coder](https://github.com/fangbb-coder) |
| [Vibe Learning](plugins/chriswangc/vibe-learning/) | Ask one question and the AI explains it while drawing a diagram for you; or learn a skill as a roadmap, or take a course with slides, hands-on labs and quizzes, entirely on your own machine | [Chriswangc](https://github.com/Chriswangc) |
| [VS Code Web](plugins/zrl4142142/mcode-plugin-vscode/) | Open a full VS Code Web editor beside the conversation: the current project folder, extensions, terminal and Git, served by a local VS Code Server the plugin installs and runs for you. | [ZRL4142142](https://github.com/ZRL4142142) |
| [Web Change Watch](plugins/zrl4142142/web-watch/) | Keeps watching price, stock, announcement, competitor and job pages in the background: when a page changes it pushes the change and keeps the before and after snapshots, and the Agent can summarize what changed today. | [ZRL4142142](https://github.com/ZRL4142142) |
| [WeChat Article Studio](plugins/xiaobinger/wechat-mp-article-studio/) | Plan a WeChat Official Account article: cover and illustration slots rendered as real images, a duplication check against your previous piece, versioned drafts with publish states, and paste-ready inline-styled HTML. Publishing stays blocked until account authorisation, material access and a publish interface are confirmed; with no interface connected it only ever saves a draft. Requires MiniMax Code 3.1.6 or later | [xiaobinger](https://github.com/xiaobinger) |
| [Weekly Planner](plugins/alanhean/weekly-planner/) | A local weekly planner: add tasks with a date and a priority, review them day by day, tick them off, and track the week's completion rate | [Alanhean](https://github.com/Alanhean) |
| [Work Group](plugins/liuhaolin07/miniapp-af37075b-6a0d-41c1-bc4e-8817be9656b8/) | A chat-style work group where several MiniMax Code Agents reply in one thread, mention each other to hand work over, and ask you for tool approvals and answers as cards in the page | [liuhaolin07](https://github.com/liuhaolin07) |
| [World Clock](plugins/chimyves/miniapp-d868fead-7427-4a03-97ae-67fb68b0b4c6/) | A multi-city world clock with a 151-city catalog across 114 IANA time zones, live 12/24-hour clocks, automatic daylight saving, matching dates and time offsets, working-hours hints, and a draggable always-on-top transparent floating widget; the interface follows MiniMax Code's language (English default, Simplified Chinese) | [chimyves](https://github.com/chimyves) |
| [Xiaochai Studio](plugins/truckerjjjj-hash/xiaochai-studio/) | Generate images and videos with the Xiaochai Image API: live model catalog with prices, reference-image edits, async video jobs, local history and downloads. | [truckerjjjj-hash](https://github.com/truckerjjjj-hash) |
| [Xinyu Island](plugins/yujiachen-y/xinyu-daily/) | A cozy daily-mood island that plays like an indie game: an inspiration card shaped by your answers, mood stickers, a joy jar, a decision slot machine, a Book of Answers, and 20 hidden secrets guarded by a grumpy crab. Optionally, Xiaoyu writes you a daily letter and chats with you using your model. Requires MiniMax Code 3.1.2 or later | [yujiachen-y](https://github.com/yujiachen-y) |
| [Zugecang Warehouse Finder](plugins/sylvanxiao2/zugecang-find-warehouse/) | Search rental warehouses by city, use, area and rent, with an engineering-drawing map of every match. | [sylvanxiao2](https://github.com/sylvanxiao2) |
| [天气 · 新闻看板](plugins/lixiangroir-ideal/weather-news-board/) | One dashboard page for live weather, A-share and gold, silver, crude oil and Bitcoin quotes, and seven switchable columns, one of them a swipeable Douyin video feed, with precious metals always shown in CNY per gram | [lixiangroir-Ideal](https://github.com/lixiangroir-Ideal) |
| [天气 · 行情挂件](plugins/lixiangroir-ideal/weather-news-float/) | A small always-on-top desktop widget with the current weather, a three-day outlook, a short watchlist of A-share quotes and a few news headlines, popped out of the side panel into its own window | [lixiangroir-Ideal](https://github.com/lixiangroir-Ideal) |
<!-- miniapps-catalog:end -->

</details>
