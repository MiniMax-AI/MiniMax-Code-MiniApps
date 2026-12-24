# Fiora Code Audit

English | [简体中文](README.zh-CN.md)

Fiora is a local, evidence-first static security audit Mini App for source repositories. It combines deterministic scanning, project profiling, model-assisted finding review, adversarial revalidation, composition review, impact review, and independent AI auto-labeling. Findings remain traceable to source locations and are stored only in the Mini App data directory.

## Install and use

Install this package from the community repository using MiniMax Code's Mini App installation flow, then open it with the example query "Open Fiora Code Audit" or select **Fiora Code Audit** from the installed Mini Apps list.

1. Enter the absolute path of a local repository.
2. Choose a model or keep the default session model.
3. Click **开始审计**. The first audit asks for permission to run the Host Agent; choose allow/always allow to continue.
4. Watch progress or inspect the result view. Completed audits support Markdown/JSON export and deletion. Audit records support search and pagination.

The Mini App never modifies the audited repository. Required configuration: none inside the Mini App; a configured model/provider in MiniMax Code and a local repository path are needed at runtime. It requires MiniMax Code with Agent run support; no API key, Connector, npm install, or build step is needed inside the Mini App.

## Tested environment

- MiniMax Code 3.1.20 or newer is required (declared as `engines.mcode` in `miniapp/miniapp.json`).
- Local packaging checks were run with Node.js 26.7.0 on macOS arm64. The isolated payload test copied the declared `miniapp/` artifacts into a clean temporary package with an empty data directory, started the Node service, and exercised the page, audit list, scanner, pause/resume, and export paths using a stubbed Agent.
- Browser checks covered the audit list (including search and pagination), audit detail progress/result rendering, and stage-flow layout. A live model-backed full audit was not run as part of this packaging validation.

## Data & access

- **Files read:** local source files under the repository path entered by the user, read-only. Every Agent `permission.requested` event is shown in the Mini App and answered with `allowOnce` or `deny` only after the user chooses; the audited repository is never modified by the Mini App itself.
- **Files written:** Mini App audit ledgers, lessons, playbooks, evolution logs, and export files are stored under the Host-provided `dataDir`; fail-closed state is written atomically. The bundled `miniapp/node/vendor/` assets are read-only runtime dependencies.
- **Network:** the Mini App Node runtime makes no external HTTP requests. Model calls are delegated to MiniMax Code's Host Agent and use the model/provider configured there.
- **Processes:** none spawned.
- **Agent turns:** yes. Project profiling, judging, semantic exploration, revalidation, composition, impact review, and AI auto-labeling call the Host Agent via `context.agent`. The package declares `permissions.agent: ["run"]`; the first run requires the user's authorization.
- **Conversations read:** none.
- **Tools called:** Host Agent file read/search/list tools and any other tool the Agent requests through a user-visible permission prompt. No tool request is approved automatically.
- **Microphone / camera / notifications:** none.
- **Host navigation:** none read.
- **State:** stored under the Host-provided `dataDir` (`audits/`, `lessons.json`, `auto-playbooks.json`, `playbooks.json`, `evolution-log.json`).

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route, permissions
miniapp/client/index.html     Dashboard page served at /dashboard
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }
miniapp/node/                 Scanner, auditor, reporting, RSI/evolution modules and vendored runtime assets
icon.png                      Plugin icon
README.md                     This file
README.zh-CN.md               Chinese README
catalog.json                  Community catalog metadata
LICENSE                       MIT License
```

Third-party notices for vendored runtime assets are preserved under `miniapp/node/vendor/`.

## License

[MIT](./LICENSE)
