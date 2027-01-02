# SVN Repository Dashboard (`svn-admin`)

A read-only Mini App dashboard for a Subversion server managed by `svnserve`. The Node runtime connects over SSH and shows a repository overview (`svn://` address, latest revision, last commit author/time, size), disk and per-repository capacity with local sampling history, and commit activity (trend, authors, recent commits) for configurable time ranges. The page includes 14 eye-care themes with dark and light options.

## Requirements

- Repositories are stored under `/data/svncode` (one directory per repository) and served by `svnserve` on port 3690.
- An SSH account that can log in with a password and read `/data/svncode` with `svnlook`, `svn log`, `du`, `df`, `ps`, and `ss` (or `netstat`).
- This release (M1) is read-only: it never modifies repositories or server configuration.

## Install and open

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins directory as `svn-admin/` (`~/.minimax/plugins/svn-admin/` by default). Restart MiniMax Code and ask the Agent to open the SVN dashboard (or publish it through the `miniapp` tool). On first launch, enter the SSH host, port, username, and password. The first connection to an unknown host stops before authentication and shows its SHA-256 host-key fingerprint for confirmation; the password is only sent after you confirm it.

## Tested environment

- MiniMax Code 0.8.8 desktop on Windows 10 (10.0.26300 x64).
- MiniMax Code 3.1.31 desktop on macOS 27.3.1 with Node 24.15.0: the renamed plugin/UI, the first-connect host-key fingerprint prompt (`SHA256:<base64>` format, matching `ssh-keygen -lf`), connection form draft prefill and password reuse, and the 16px card spacing were verified in the Browser against a local mock SSH server, and `npm run check` passed.
- Published with `miniapp publish`, checked with `miniapp inspect`, and opened with `miniapp open`. The Browser acceptance exercise covered:
  - live SSH read from a CentOS 7 / Subversion 1.7.14 server with 11 repositories under `/data/svncode`: repository counts, revisions, per-repository sizes, disk usage, and running `svnserve` state rendered;
  - 30-day and 90-day commit activity, repository selection, and the empty state for a repository with no commits in range;
  - repository name filter (matching rows and the no-match empty state);
  - switching between a dark theme and a light theme, theme/view persistence after reload, and the recent-commit list expansion (15 to 40 rows);
  - no console errors and all page API requests returned 200.
- Not verified: SSH servers other than CentOS 7 / Subversion 1.7.14; write operations (not part of this read-only release).

## Data & access

- Files read: its own `miniapp/client/index.html`, `app.css`, `app.js`, and the vendored Node modules under `miniapp/node/`.
- Files written: only inside `context.dataDir`: `config.json` (host, port, username, SSH host-key fingerprint, AES-256-GCM encrypted password), `draft.json` (the most recently submitted host, port, username, and AES-256-GCM encrypted password, saved even when the connection attempt fails, so the form can be prefilled and the password reused next time), `secret.key` (locally generated 256-bit key), and `capacity-history.json` (up to 180 capacity samples). The page stores view preferences (theme, range, repository filter, search text) in `localStorage`.
- Network: outbound SSH to the user-entered host and port. Over SSH the Node runtime runs only read-only commands: `svnlook youngest/date/author`, `svn log --xml` on `file:///data/svncode/<repo>`, `du -sb`, `df -Pk`, `ps -ef`, and `ss`/`netstat`. Its own HTTP server binds only `context.listen`. No other network hosts are contacted; there are no CDN, remote font, or remote image requests.
- Processes: none spawned. SSH runs in-process through vendored `ssh2` 2.0.0 (MIT) with its dependencies `asn1`, `bcrypt-pbkdf`, `safer-buffer`, and `tweetnacl` bundled under `miniapp/node/vendor/`; their license files are preserved.
- Agent turns: none. Conversations read: none. Tools or Connectors called: none. Microphone, camera, notifications: none. Host navigation read: none. File extensions handled: none.
- Secrets: the password and encryption key never reach the page, logs, or API responses; only `hasPassword` is exposed. The saved host, port, and username are prefilled in the connection form on the next visit; the password field shows a masked placeholder (`••••••••`) when a password is saved and is reused when left empty.

## Security notes

- An unknown host key is refused before user authentication, so the password is not sent to an unverified host. The confirmed fingerprint is stored and checked on every later connection.
- Request fields are validated, and repository names used in remote commands are restricted to repositories discovered under `/data/svncode`.

## License

[MIT](./LICENSE)
