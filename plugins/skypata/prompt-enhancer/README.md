# Prompt Enhancer (`prompt-enhancer`)

Rewrite a one-line request into a complete prompt you can hand straight to a coding assistant.

The rewrite template is fixed and bundled with the app: it keeps your language, never answers the
request, and expands it into scope, deliverable, format and acceptance criteria. The model list and
the reasoning levels come from MiniMax Code's own runtime configuration, and each rewrite runs
through the local `mcode` CLI, so it uses the account you are already signed in to.

The page is deliberately small: one text box, one model picker, one send button. After a rewrite the
text box holds the rewritten prompt and an undo button appears in its corner; one click puts your
original sentence back.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `prompt-enhancer/` (`~/.minimax/plugins/prompt-enhancer/` by default; the root
README's Install section explains where that directory is). Restart MiniMax Code and ask the Agent to
"Open Prompt Enhancer".

The `mcode` CLI ships with MiniMax Code and must be reachable from the app's process. If it is
missing, the app reports "找不到 mcode 命令" instead of failing silently.

## Tested environment

- MiniMax Code 3.1.20 on macOS 15.8.1 (arm64), installed from this directory and opened through the
  Agent.
- Client acceptance exercised: the model list loaded from the runtime configuration; the model
  picker opened and drilled from models into reasoning levels; a rewrite round-tripped - original
  sentence in, rewritten prompt out, undo restored the original sentence; the selected reasoning
  level reached the CLI as `--effort`.
- Not verified: Windows; a host with no configured model; a host where the `mcode` CLI is not on
  PATH.

## Data & access

- Files: reads the MiniMax Code runtime configuration file `config.yaml` to build the model list.
  It is located through `MAVIS_DATA_DIR`, `MINIMAX_DATA_DIR`, `__MAVIS_PARENT_DATA_DIR` or
  `MCODE_CONFIG_DIR`, otherwise `~/.minimax/config.yaml`. **That layout is not a supported API
  and may change between releases.** Nothing else is read. Nothing is written outside the
  Host-provided data directory.
- Network: the page makes no network requests of its own. The spawned `mcode` CLI talks to your
  own MiniMax Code account and provider.
- Processes: spawns the `mcode` CLI (`mcode exec`) once per rewrite and waits for it. The child is
  killed on timeout and when the board is disposed. The temporary file it writes stays in the
  Host-provided data directory and is deleted right after it is read.
- Agent turns: none. Conversations read: none. Tools called: none.
- Microphone, camera and notifications: none. Host navigation read: none.
- State: the typed text is kept in the page's local storage as view state and restored on reload.
  Nothing else is stored.

## Files

```text
.minimax-plugin/plugin.json               Plugin manifest
package.json                              Mini App declaration
miniapp/miniapp.json                      Payload roots, Node entry, page route
miniapp/client/index.html                 The page served at /dashboard
miniapp/client/styles.css                 Page styles
miniapp/client/app.js                     Page behaviour: model picker, rewrite, undo
miniapp/node/server.mjs                   Node entry: start(context) -> { dispose }
miniapp/node/prompts/system-prompt.md     The fixed rewrite system prompt
miniapp/node/prompts/user-prompt-template.md  The fixed rewrite user template
icon.png                                  Plugin icon
```

## License

[MIT](./LICENSE)
