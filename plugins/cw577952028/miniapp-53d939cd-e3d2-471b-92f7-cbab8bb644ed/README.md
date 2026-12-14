# Eighteen Dreams — Short-Drama Script Bible (`miniapp-53d939cd-e3d2-471b-92f7-cbab8bb644ed`)

A single-film workbench for 《十八岁的梦》 ("Eighteen Dreams"), a personal three-minute vertical
(9:16) short film written from a real experience. The package ships the complete V6.6 shooting
script as structured data and turns it into six working surfaces: a 17-shot reader with AI shot
prompts, a character and scene bible, a reusable short-drama polishing methodology, a V6.1 → V6.6
version diff, and a workbench with checklists, per-shot notes and on-demand AI polishing.

Everything except AI live polishing works completely offline.

## What it does

- **Overview** — logline, synopsis, the four-stage arc of the eighteen-year-old protagonist, the
  seven fact boundaries that no edit may cross, the publishing note and the end credits.
- **Shot list** — all 17 shots of the V6.2 revision with timecode, framing, action, dialogue,
  performance notes, sound design and a ready-to-use AI video prompt (character lock, camera, light,
  must-nots). A 9:16 frame card shows every shot at its real aspect ratio.
- **Characters & scenes** — the five-character table, three character-consistency anchors for AI
  generation, the six scenes with their props, the sound-design table, the AI production rules
  and the editing notes.
- **Methodology** — the reusable polishing method: a nine-step SOP, six passes, five time and
  acceptance tests, the four dialogue layers, the six scene-function tags and the six steps that
  produce a script’s direction. It also carries this film’s own analysis and an eight-item fix
  list.
- **Version diff** — the revision history mapped shot by shot: the V6.1 → V6.2 rewrite (which shot
  was rebuilt, which two were cut, what each change fixes), the V6.3 patch that turns a worn copy of
  the drama that started his dream into the one object nobody else could carry, the V6.4 patch that
  gives the friend one silent place to stand, and the V6.5 errata that removes contradictions inside
  the data itself.
- **Re-check** — the result of running the Agent over the whole film again after those changes: each
  earlier finding marked resolved, half-resolved or still open, a re-balanced timecode table that
  keeps the 180 seconds, and the decisions that belong to the writer rather than to the tool.
- **Workbench** — a 28-item checklist, per-shot notes, and **AI live polishing**: pick a shot, a
  scene or the whole film and the Agent returns a structured critique that follows both the
  method and the film’s fact boundaries. Results are stored locally and can be continued with
  follow-up questions.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `miniapp-53d939cd-e3d2-471b-92f7-cbab8bb644ed/` (`~/.minimax/plugins/` by default;
the repository root README explains where that directory is). Restart MiniMax Code and ask the
Agent to "Open 十八岁的梦 · 短剧打磨工作台".

No configuration, no credentials and no external service are needed. The `agent:run` permission
must be enabled in the plugin settings to use AI live polishing; every other surface works
without it.

## Tested environment

- MiniMax Code 3.1.24 on Windows 11 (x64). Installed from this directory, opened through the
  Agent, page rendered.
- Client acceptance exercised: all six views render; the script data was verified end to end (17
  shots, 180 seconds, no timeline gaps, every dialogue line inside its timecode); a note written on
  a shot reached the Node service, survived a page reload and was deleted again; a checklist item
  was toggled and persisted; AI live polishing was run at all three scopes (one shot, one scene,
  the whole film) and returned full reports; the dark theme was rendered and checked for contrast;
  the copy button wrote the prompt to the clipboard; the console and the network log stayed free
  of errors.

## Data & access

- **Files**: reads only its own `miniapp/client/*` and `miniapp/node/data/*`. It writes one
  file, `workspace.json`, inside the Host-owned `context.dataDir` (shot notes, checklist state,
  polish records). It never reads files elsewhere on the machine.
- **Network**: none. The board talks only to its own Node service over the Host loopback port.
- **Processes**: none.
- **Agent turns**: one Agent turn per request when the user starts AI live polishing
  (`permissions.agent: ["run"]`). The request asks for text only and forbids tool calls, file
  access and network access; if a tool request ever appears, the page asks the user to allow
  it once or deny it. The board does not read the user's conversations (`permissions.session` is
  not declared) and calls no Connector or MCP tool.
- **Device use**: no microphone, camera or notifications.
- **Host navigation read**: none. The page only reads the Host theme, which needs no grant.
- **File extensions handled**: none; the board declares no `fileHandlers`.
- **State**: `context.dataDir/workspace.json`. Nothing is stored in the browser and nothing
  leaves the machine.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Bilingual listing for the repository README tables
miniapp/miniapp.json          Payload roots, Node entry, page route, permissions
miniapp/client/index.html     The page shell
miniapp/client/app.js         Client logic
miniapp/client/styles.css     Visual baseline
miniapp/client/client-api.ts  Type declarations for the page APIs (window.miniapp); not loaded at runtime
miniapp/node/server.mjs       Node entry: start(context) → { dispose }
miniapp/node/store.mjs        Durable state in context.dataDir
miniapp/node/polish.mjs       Agent request assembly for AI live polishing
miniapp/node/data/*.mjs       The script bible: project, 19 shots, methodology
miniapp/node/miniapp-api.ts   Type declarations for the runtime context
icon.png                      Plugin icon
```

## License

[MIT](./LICENSE)

The script data is the author's own work. The three character-consistency anchors and the AI
prompt templates are original descriptions written for this package; they reproduce no
third-party footage, dialogue or branding, and the military imagery is described as an
artistic invention with no real unit, rank or insignia.
