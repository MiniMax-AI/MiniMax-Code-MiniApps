# MiniMax in WSL (`minimax-in-wsl`)

Run the MiniMax Code agent inside WSL and watch every turn arrive in a chat.

Sometimes the code you want an agent to work on lives in a Linux environment: a
WSL distro with its own toolchain, its own dependencies, its own files. This
Mini App puts that agent in a workspace next to the conversation. You pick a
distro and a working directory, type a task, and the turn streams in as a
chat: the agent's messages, its reasoning, every tool call it makes, and the
token usage when it finishes.

Under the hood nothing is simulated. Each message starts a real
`mcode exec --output-format stream-json` inside the distro, driven by the
MiniMax Code CLI that you sign in to, working in the directory you chose.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the
MiniMax Code plugins directory as `minimax-in-wsl/`
(`~/.minimax/plugins/minimax-in-wsl/` by default; the root README's Install
section explains where that directory is). Restart MiniMax Code and ask the
Agent to "Open MiniMax in WSL".

Requirements:

- Windows with WSL and `wsl.exe` on `PATH`. The app drives whatever distros
  `wsl.exe -l -q` reports, and the first one that is not a Docker internal
  distro is offered by default.
- The MiniMax Code CLI inside the distro. If it is missing, the app says so
  and offers to install it with the official installer
  (`https://filecdn.minimax.chat/public/install.sh`); it never installs
  anything until you click.
- A signed-in MiniMax account in that distro. The app starts
  `mcode login --region <region> --no-browser`, shows the authorization URL
  and the user code, and you approve the request in your own browser.

The commands run as the default user of that distro for your Windows account.
On a stock Ubuntu install that is often `root`, because WSL falls back to root
when no default user is configured in `/etc/wsl.conf`. The app does not change
that, and it does not escalate privileges. If you want the agent to work as an
ordinary user, configure one in the distro first and make sure the directory
you pick is readable by it.

## Using it

- **Workspace.** The *Directory* picker lists the distro's home directory and
  any directory below it, or below `/mnt/c/Users/*`, that looks like a project
  (it contains `.git`, `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`
  or `AGENTS.md`). The list is a convenience, not a limit: the run uses exactly
  the directory you select.
- **Permissions.** Headless `mcode exec` cannot stop for an approval prompt, so
  the app offers the CLI's own policies instead. *Smart* is the CLI default and
  lets it judge each action; *Full access* approves automatically; *Read only*
  blocks changes. Choose deliberately — an agent with full access in a
  directory can modify it.
- **Conversation.** Follow-up messages continue the same CLI session, so the
  agent keeps the context of the turn before.
- **Stop.** Cancelling stops the CLI and everything it started, not just the
  top-level process, so a long-running tool does not keep going in the
  background.

## Tested environment

- MiniMax Code 3.1.23 on Windows 11 (arm64), installed from this directory and
  opened through the Agent.
- The package declares `surface.window`, so it needs MiniMax Code 3.1.2 or
  later.
- WSL 2 with Ubuntu 24.04.1 (aarch64) and the MiniMax Code CLI 0.8.2
  installed inside it.
- Client acceptance exercised: the status probe read the CLI version and the
  sign-in state from the distro; the workspace picker listed the detected
  project directories; the setup panel offered the installer when the CLI was
  absent and the sign-in flow when it was not authenticated; a real turn ran
  end to end and streamed agent messages, reasoning and two tool calls into the
  transcript; a follow-up turn continued the same session and answered from the
  earlier context; the transcript survived a page reload; and a long-running
  turn was cancelled with the Stop button, which stopped the CLI together with
  the tool it had started.
- Not verified: macOS and Linux hosts, where `wsl.exe` does not exist; a distro
  whose shell is not bash; the China account region; a host without a
  reachable npm registry inside the distro.

## Data & access

**Agent turns.** This Mini App runs no Host Agent turns: it declares no
`permissions.agent` and never calls `context.agent` or `window.miniapp.agent`.
The agent you see is the MiniMax Code CLI running headless inside your own
WSL distro, under your own MiniMax account, with the CLI's own tools and its
own permission policy. Its output is rendered as untrusted text and is never
executed or interpreted by this app.

**Files read** (all inside the distro):

- `~/.minimax/config.yaml`, to show the configured default model.
- `~/.minimax/auth/prod/*/mcode-public/auth-state.json`, to tell "signed in"
  from "not signed in". Only the `status` field is read; tokens in that file
  are never read, copied or displayed.
- Directory names below the distro's home directory and below `/mnt/c/Users/*`,
  to build the workspace picker.

**Files written:**

- `conversation.json` in the Mini App's own data directory (`context.dataDir`),
  holding the transcript of the current conversation. It is written atomically
  (temporary file, then rename).
- The browser's `localStorage`, key `minimax-wsl-view`, holding only the
  selected distro and directory. This is a view preference, not domain data.
- Inside the distro, and only while a run is in flight: `/tmp/mcode-prompt-*`
  (the prompt text, removed when the run ends), `/tmp/mcode-run-<id>.pid` (the
  process id used to cancel a run, removed when the run ends or is cancelled)
  and `/tmp/mcode-install-<id>.sh` (the downloaded installer).
- If you click *Install into WSL*, the official MiniMax Code installer writes
  `~/.minimax-code/` (the CLI and its private Node.js runtime) and
  `~/.minimax-code-install-logs/`, and appends the CLI's path to `~/.bashrc`.

**Network.** The Mini App's own process makes no outbound network requests; it
serves only the assigned loopback port. All network access happens inside the
distro, from the CLI and the installer:

- `account.minimax.io` — the sign-in page, which the app prints and you open in
  your own browser.
- The MiniMax API endpoints the CLI itself uses for model requests.
- `filecdn.minimax.chat` — the official installer, only when you click
  *Install into WSL*.
- `nodejs.org` — a private Node.js runtime, only when the installer finds that
  the distro's npm cannot reach a registry.
- `registry.npmjs.org` — the npm registry, for resolving the CLI release and
  for checking that npm works.

**Processes spawned.** Every command is run as an argument array, never through
an interactive shell, and user text never reaches a command line:

- `wsl.exe -d <distro> -- bash -s -- <token>`, which runs a fixed script
  supplied on standard input. The prompt and the working directory are
  base64-encoded inside that script and decoded in the distro, so neither can
  alter the command.
- Inside the distro: `mcode --version`, `mcode login --region <region>
  --no-browser`, `mcode exec --output-format stream-json --input - --cwd
  <directory> --permission <policy>` (optionally `--session <id>`), `npm view
  @minimax-ai/code version --json` as an npm health check, `curl` to download
  the installer, `bash install.sh`, and `kill`/`pkill` to cancel a run.
- The CLI is started under `setsid` so it leads its own process group; a
  cancel signals that whole group, which is why no tool keeps running after a
  stop.

**Not used:** no Host Agent turns, no reading of your conversations, no
connector or MCP tools, no microphone, camera or system notifications, no Host
navigation reading, and no file-extension handlers. The Mini App declares no
permissions at all, so the plugin details show no switchable grants.
