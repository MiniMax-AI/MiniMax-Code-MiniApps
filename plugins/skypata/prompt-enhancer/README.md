# Prompt Enhancer (`prompt-enhancer`)

Rewrite a one-line request into a complete prompt you can hand straight to a coding assistant.

The rewrite template is fixed and bundled with the app: it keeps your language, never answers the
request, and expands it into scope, deliverable, format and acceptance criteria. The model list and
the reasoning levels come from MiniMax Code's own runtime configuration, and each rewrite runs
through the local `mcode` CLI, so it uses the account you are already signed in to.

The page is deliberately small: one text box, one model picker, one send button, and one switch that
is off on every launch. After a rewrite the text box holds the rewritten prompt and an undo button
appears in its corner; one click puts your original sentence back.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `prompt-enhancer/` (`~/.minimax/plugins/prompt-enhancer/` by default; the root
README's Install section explains where that directory is). Restart MiniMax Code and ask the Agent to
"Open Prompt Enhancer".

The `mcode` CLI ships with MiniMax Code and must be reachable from the app's process. If it is
missing, the app reports "找不到 mcode 命令" instead of failing silently.

## Permissions

Every rewrite is a real `mcode exec` process, so it inherits the CLI's permission policy.

**Default: the command carries no `--permission` flag.** The CLI then applies its own `smart`
policy: a rewrite needs no tools, and nothing that changes state runs without the CLI asking first.
The bundled system prompt also tells the agent not to use tools, read files or inspect the working
directory.

**Opt-in: the "免确认执行" switch adds `--permission off`.** That policy auto-approves every
action the agent wants to take, including writes and shell commands. The `mcode` CLI documents
`off` and `full` as policies to use in an isolated workspace only, so the switch starts unchecked on
every launch, turning it on is an explicit act, and the choice is not remembered between launches.

Either way the child runs with `--cwd` pointing at a scratch directory inside the Host-provided data
directory, so it never starts in your project, and it is killed on timeout or when the board is
disposed.

## Tested environment

- MiniMax Code 3.1.20 on macOS 15.8.1 (arm64), installed from this directory and opened through the
  Agent.
- Client acceptance exercised: the model list loaded from the runtime configuration; the model
  picker opened and drilled from models into reasoning levels; a rewrite round-tripped - original
  sentence in, rewritten prompt out, undo restored the original sentence; the selected reasoning
  level reached the CLI as `--effort`.
- The rewrite was checked with the default permission policy (no `--permission` flag): the run
  completes and returns the rewritten prompt.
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
- Processes: spawns the `mcode` CLI (`mcode exec`) once per rewrite and waits for it. The command
  is `mcode exec --model <model> --system-prompt-file <bundled system prompt> --input - --cwd
  <scratch dir> --max-steps 2 --output-format text -o <temp file>`, plus `--effort <level>` when a
  reasoning level is chosen, plus `--permission off` only when the page's switch is turned on.
  The child is killed on timeout and when the board is disposed. The temporary file it writes stays
  in the Host-provided data directory and is deleted right after it is read.
- Agent turns: none. Conversations read: none. Tools called: none by the page itself; the spawned
  `mcode` run may use the CLI's own tools, under the permission policy described above.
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
miniapp/client/app.js                     Page behaviour: model picker, rewrite, undo, permission switch
miniapp/node/server.mjs                   Node entry: start(context) -> { dispose }
miniapp/node/prompts/system-prompt.md     The fixed rewrite system prompt
miniapp/node/prompts/user-prompt-template.md  The fixed rewrite user template
tests/prompts.test.mjs                    Unit tests for the prompt substitution and the CLI arguments
icon.png                                  Plugin icon
```

## License

[MIT](./LICENSE)
