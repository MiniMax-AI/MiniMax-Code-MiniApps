# gh Environment Doctor (`gh-doctor`)

Checks whether the GitHub CLI (`gh`) is installed on this machine, which version it is, and whether
it is logged in. When something is missing, the page gives the matching guidance instead of a dead
end: install commands for the platform you are on, and a guided `gh auth login` that leaves the
account and the authentication method to you.

You can point the check at a repository directory. That directory is read only after you grant
access to it, and the grant is bound to that exact path.

中文说明见 [README.zh-CN.md](./README.zh-CN.md)。

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `gh-doctor/` (`~/.minimax/plugins/gh-doctor/` by default; the root README's Install
section explains where that directory is). Restart MiniMax Code and ask the Agent to open the
"gh 环境检查器" Mini App.

The GitHub CLI is a separate prerequisite: install it from <https://cli.github.com/> and make sure
`gh` is on your `PATH`. The Mini App reports it as missing and links the install instructions when
it is not.

## Using it

1. Enter an optional repository directory. Leave it empty to check the machine only.
2. Grant the access the check needs. Each grant is separate and revocable:
   - **Local command execution** — lets the page run read-only `gh` and `git` commands.
   - **Browser login** — lets the device-code login open your default browser.
   - **Repository access** — lets the page read the directory you named. Changing the directory
     needs a new grant.
3. Run the check. Every item is listed separately: whether `gh` is installed and where, its
   version, its authentication status, and — for a granted directory — the target directory, the
   `origin` remote and the repository details.
4. If `gh` is not logged in, follow the login guide. The Mini App never fills in a password or a
   token, and never assumes that you already have an account.

## Tested environment

- MiniMax Code 3.1.30 on Windows 11 (x64). Installed from this directory, opened through the
  Agent, page rendered.
- The client acceptance exercised on that setup: granting and revoking the local command and the
  repository consent, a check that reported the installed path (`C:\Program Files\GitHub CLI\gh.exe`),
  the version (`2.89.0`) and the "not logged in" state, a repository check that read the `origin`
  remote of a test repository, the pending state shown for a directory that was not granted, and a
  reload that restored the persisted consent and the last result. The page console and network log
  held no errors.
- Not verified: the complete device-code browser authorization, which needs your own GitHub
  account and your own confirmation in the browser, and the dark theme rendering.

## Data & access

- Files read: the package's own `miniapp/client/index.html`; the `gh` executable located on
  `PATH`; and, for a directory you granted, that directory's Git configuration, read through
  `git remote get-url origin`.
- Files written: `context.dataDir/gh-doctor-state.json` only, holding the consent decisions, the
  last check result and a short history. The Mini App writes nothing else. If you start the
  device-code login, the GitHub CLI writes the credential into its own store (Windows Credential
  Manager, or `~/.config/gh/hosts.yml`); that is the CLI's own behavior, and the Mini App neither
  reads nor keeps the credential.
- Network: the Mini App itself opens no connection. The commands it spawns reach `api.github.com`
  (authentication status, repository details) and, during the device-code login, `github.com`.
- Processes: `gh --version`, `gh auth status`,
  `gh repo view --json nameWithOwner,url,visibility,defaultBranchRef`, `git remote get-url origin`,
  and — only when you ask for it — `gh auth login --web`. Each runs with an argument array and no
  shell, under a time limit, and is cancelled with the Mini App.
- Agent turns: none. Conversations read: none. Tools and Connectors called: none.
- Microphone, camera and notifications: not used. Host navigation read: not used.
- File extensions handled: none.
- State: `context.dataDir`, treated as opaque.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     The page served at /dashboard
miniapp/node/server.mjs       Node entry: start(context) → { dispose }
miniapp/node/gh-service.mjs   Checks, consent handling and the login guide
miniapp/node/miniapp-api.ts   Type declarations for the runtime context
icon.png                      Plugin icon
catalog.json                  Catalog entry for the repository README tables
```

## License

[MIT](./LICENSE)
