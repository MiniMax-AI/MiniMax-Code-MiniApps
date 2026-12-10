# Charge Limit Console

A Mini App that shows and changes the **firmware-level charge limit** of an Intel MacBook, and
toggles an **AC-only power mode** that keeps the battery out of the power path.

Every change the page makes is password-free. A root `launchd` job re-reads two small settings
files every 8 seconds and applies them, so the Mini App only ever writes a number and a boolean.

The user interface is in Chinese.

![The Charge Limit Console page](docs/screenshot.png)

## What it shows

- The firmware charge limit (SMC key `BCLM`) and the value macOS reports in the battery menu
- Battery percentage, charging state, and the live battery current
- System power draw against adapter capacity, with the remaining headroom
- Charge limit presets and a slider for any integer from 50 to 100
- The AC-only switch
- Daemon state, poll interval, battery cycle count and full-charge capacity
- The last applied changes

## What it changes

| Control | Effect |
| --- | --- |
| Limit slider / presets | Writes the target percentage; the daemon applies it to `BCLM` |
| AC-only switch | Turns `pmset` low power mode on or off for both the AC and the battery domain |

The page submits only two business fields: an integer percentage and a boolean. The Node service
validates them and maps them onto two fixed settings files. There is no endpoint that lets the
page name a program, an argument, or a path.

## Install

The Mini App needs a small helper on the Mac.

1. Build the `smc` tool from upstream (GPL-2.0; it is not redistributed in this repository):

   ```bash
   ./install/build-smc.sh
   ```

2. Install the daemon:

   ```bash
   sudo ./install/charge-limit-setup 77
   ```

   Or double-click `./install/install.command`, which builds `smc`, stages the files to a
   temporary directory, and then asks for your password.

`install.command` stages the files to `/tmp` on purpose: macOS TCC blocks a root process from
reading `~/Documents` and other protected directories.

Then install the Mini App package and open **Charge Limit Console**.

> Intel Macs only. The `BCLM` SMC key used here is the Intel firmware charge limit; Apple Silicon
> exposes a different set of keys.

## Tested environment

- MiniMax Code 3.1.21 (build 3.1.21.234) on macOS 15.8.3 (Darwin 24.6.0), Intel x86_64
- Client acceptance covered the initial view and structure, the visual baseline in both the light
  and the dark theme, the loading and error states, a representative write interaction, and the
  runtime diagnostics
- The limit was changed through the page from 77 to 76 and back to 77, and the AC-only switch was
  toggled on and off. Every change was confirmed by reading `BCLM` and `pmset -g custom` back
- Not verified: behaviour on Apple Silicon, behaviour on a Mac without the helper installed, and
  behaviour across a macOS major upgrade

## Data & access

| Access | Detail |
| --- | --- |
| Files read | `/Library/Application Support/charge-limit/target`, `/Library/Application Support/charge-limit/ac-only`, `/Library/Logs/charge-limit.log` |
| Files written | `/Library/Application Support/charge-limit/target`, `/Library/Application Support/charge-limit/ac-only` — an integer and a boolean, nothing else |
| Processes spawned | `/usr/local/bin/smc`, `/usr/bin/pmset`, `/usr/sbin/ioreg`, `/bin/launchctl` — fixed argument arrays, no shell |
| Network hosts | None. The page is served from the Host-assigned loopback port only |
| Agent turns | None |
| Conversations read | None |
| Tools called | None |
| Microphone / camera / notifications | None |
| Host navigation read | None |
| File extensions handled | None |
| State storage | `/Library/Application Support/charge-limit/`, outside the Mini App's own `dataDir`. The Mini App keeps no state of its own: the two settings files are the single source of truth, shared with the command-line tool and the daemon |

No credentials, tokens, or endpoints are used or requested.

### How the settings files are written

The two settings files live in a root-owned directory, `/Library/Application Support/charge-limit/`,
and are `root:staff 664`. A member of the `staff` group can change their **contents** but cannot
delete or replace them, which is deliberate: a writable directory would let any `staff` member
replace the file with a symlink, and the root daemon that reads it would follow it.

Because the directory is not writable by the user, a temporary file cannot be created there and a
"write a temporary file, then rename it over the target" write is not possible. Instead the Node
service opens each file with `r+` — no truncation — and writes at offset 0, so the file is never
empty even if the process dies mid-write. When the new value is longer than the old one, a
concurrent reader can see a partial value such as `10`; the daemon range-checks every value and
skips an invalid one, so it keeps the previous setting rather than applying a wrong limit. The
previous value also stays recoverable from `/Library/Logs/charge-limit.log`.

Writes are serialised: the page keeps a single request in flight, and the Node service handles one
write at a time. There is no bulk edit, so no backup is taken; the daemon log holds the last
applied value.

### Layout dependency

The file paths are absolute and are **not** part of any documented Host or Mini App API. They are
created by the `install/` scripts in this package, and a reader who relocates them must change both
the scripts and `miniapp/node/status.mjs`. This app relies on that unspecified layout.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route
miniapp/client/index.html     The page served at /dashboard
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }
miniapp/node/status.mjs       Domain service: reads, parsing, validation, writes
miniapp/node/miniapp-api.ts   Type declarations for the runtime context
install/install.command       One-click installer (builds smc, stages, asks for the password)
install/build-smc.sh          Builds the smc tool from its upstream GPL-2.0 project
install/charge-limit-setup    Installs or removes the daemon (needs root)
install/charge-limit-apply    The script the daemon runs every 8 seconds
install/com.local.chargelimit.plist  launchd job for the daemon
install/verify.sh             Prints the current state
docs/screenshot.png           Page screenshot, taken with synthetic values
icon.png                      Plugin icon
```

## License

MIT — see [LICENSE](LICENSE).

The `smc` tool is **not** included here. It comes from
[yunzhu-li/apple-silicon-charge-control](https://github.com/yunzhu-li/apple-silicon-charge-control)
under the GNU General Public License v2.0 and is built and installed separately by the user.

中文说明见 [README.zh-CN.md](README.zh-CN.md)。
