**English** | [简体中文](README.zh-CN.md)

# MiniMax Code Config Manager

A Mini App for MiniMax Code that selects, encrypts, backs up, previews, and restores your local user-level MiniMax Code configuration: model providers and models, default model preferences, user MCP servers, and personal rules (`AGENTS.md`). Everything runs on your own machine; nothing is uploaded.

![Export tab: choose configuration items and export](docs/screenshots/export.png)

*Export tab with synthetic demo data. Items marked 「敏感」(sensitive) require encryption.*

![Import tab](docs/screenshots/import.png)

*Import tab: choose a `.mcodebackup` file, then preview and apply changes.*

## Install and open

The directory `miniapps/minimaxcode-config-manager/` in this repository is a complete MiniMax Plugin package.

1. Install it in MiniMax Code: open the plugin marketplace → Create → Mini App → Import from Git repository, enter this plugin directory link (`https://github.com/OrangeNekoo/MiniMax-Code-MiniApps/tree/add-minimaxcode-config-manager/plugins/orangenekoo/minimaxcode-config-manager`), preview, and import. Alternatively copy the whole directory to `<dataDir>/plugins/minimaxcode-config-manager/`.
2. Make sure the plugin is enabled, then open the **MiniMax Code 配置管理器** Mini App page from the plugin.
3. The page starts on the "导出配置" (Export) tab. Use the tabs at the top to switch between export and import.

## Flowchart

```mermaid
flowchart TD
  A["Open Config Manager"] --> B["Scan the active profile: config.yaml, mcp.json, AGENTS.md"]
  B --> C{"Export or import?"}
  C -->|Export| D["Select items (encryption on by default)"]
  D --> E{"Sensitive items selected?"}
  E -->|Yes| F["Keep encryption on, choose a save location, save the one-time recovery key separately"]
  E -->|No| G["Choose a save location (plain or encrypted)"]
  F --> H["Write the .mcodebackup file atomically"]
  G --> H
  C -->|Import| I["Choose a .mcodebackup file"]
  I --> J{"Encrypted backup?"}
  J -->|Yes| K["Enter the recovery key in a masked native dialog"]
  J -->|No| L["Validate format and field whitelist"]
  K --> L
  L --> M["Preview differences: new, conflict, unchanged, unavailable"]
  M --> N["Select items and confirm"]
  N --> O["Atomic replace with an encrypted local rollback copy"]
  O --> P["Done: changes take effect in new conversations"]
```

## What can be backed up

Only these user-level files of the active profile are read. A file must parse successfully and contain at least one supported field before its items appear in the list.

| Source | Selectable items | Restore rules |
| - | - | - |
| `config.yaml` → `custom_provider` | Provider name, protocol, model IDs, allowed model parameters, endpoint; `options.apiKey` is a separate item | Merged by provider and model ID; old credentials are not reused when the endpoint or protocol changes |
| `config.yaml` → default model preferences | `defaultModel`, `defaultModelThinking`, `defaultModelVariant` | Applied only when the target model exists; unknown fields are dropped |
| `mcp.json` → `mcpServers` | User MCP server name, description, type, enabled flag, command, args, URL, allowed env vars and headers | Restored servers stay disabled by default; commands are never executed or tested |
| User-level `AGENTS.md` | Non-empty UTF-8 rules file in the profile root | Treated as plain text; the local version is kept unless you select it |

Never read or exported: plugins, scheduled tasks, chat history, memory, sessions, login state, OAuth tokens, project configuration, and other data.

## Usage

### Export

1. Open the **导出配置** (Export) tab and tick the items to export. Non-sensitive items are selected by default; sensitive items (model API keys, user MCP servers, personal rules) are not.
2. Encryption is on by default. While any sensitive item is selected, encryption cannot be turned off: keep it on or deselect those items. Both the page and the backend enforce this.
3. Click **导出配置** (Export) and choose the `.mcodebackup` save location in the native system dialog. Overwriting an existing file requires confirmation, and saving inside the profile directory is refused.
4. For encrypted exports a native dialog shows the one-time recovery key. Store it in a password manager or another safe place; it is not written into the backup and cannot be recovered.
5. After verification the file is written atomically and the page reports the result.

### Import

1. Switch to the **导入配置** (Import) tab. **Allow changes to local configuration** is off by default. Turn it on only when you intend to restore; enabling opens a native confirmation dialog. When off, you can still select/decrypt and preview backups, but cannot apply items or roll back. Export is unaffected.
2. With the switch on, click **选择文件并预览** (Choose file and preview).
3. Select a `.mcodebackup` file in the native dialog. Encrypted backups ask for the recovery key in a masked input; a wrong key or damaged file stops without changing anything.
4. Review the preview: every item shows **新增** (new), **冲突** (conflict), **不变** (unchanged), or **不可用** (unavailable). Only new and conflicting items can be selected; conflicts are unchecked by default.
5. Click **应用配置** (Apply) and confirm. The backend re-checks the files for concurrent changes, keeps an encrypted local rollback copy while writing, replaces files atomically, and cleans up temporary material on success.
6. Changes take effect in new conversations. Restored MCP servers stay disabled until you enable them in Settings.

## Security notes

- Encrypted backups use AES-256-GCM with a fresh random 256-bit key and 96-bit nonce per export. `config.yaml` and `mcp.json` are validated against strict field whitelists, and the format header is authenticated as additional data.
- Plain backups contain only whitelisted non-sensitive fields; hand-edited files that smuggle sensitive fields are rejected on import.
- Recovery keys are shown and entered only in native system dialogs. They never enter the page, chat, logs, or the backup file.
- Host configuration writes are disabled by default. The preference is stored in Mini App private `context.dataDir/config-manager-preferences.json`; missing or malformed data means off. Node, Python commit, and rollback code all enforce the gate. Turning it off also blocks recovery of a pending rollback.
- The local rollback copy is encrypted with a key held by the current user credential service: Windows DPAPI, macOS Keychain, or Linux Secret Service via Python `keyring`. If the service is unavailable, writing is refused instead of falling back to plaintext.
- Only restore backups from trusted sources. An imported `AGENTS.md` can change model behavior in later conversations.

## Requirements

- MiniMax Code desktop with Mini App support (checked with 3.1.26.252).
- Python 3 with `PyYAML`, `cryptography`, and `tkinter` for the local helper. The helper looks for `python.exe` in `~/anaconda3/envs/normal`, then `~/miniconda3/envs/normal`, then falls back to `python3`. On macOS and Linux, Python `keyring` is also needed for the rollback copy. Node.js is provided by the Mini App host.

## Tested environment

- Windows 11 x64; MiniMax Code desktop 3.1.26.252; Node.js v24.22.2; Python 3 (Anaconda `normal` environment) with PyYAML, cryptography, and tkinter.
- Version 1.0.4: 19/19 isolated unit tests pass (`python -I -B tests/test_core.py`), including the default-off write and rollback gates and preference persistence. The Client page and tab switching were exercised in headless Chromium against a synthetic profile: the export tab listed 6 categories / 11 items with non-sensitive items selected by default, and the import tab showed the file picker.
- Not verified in this session: native Tk dialogs, real MiniMax Code Desktop window interaction, encrypted export/import round-trips on macOS and Linux, and failure/rollback paths.

## Data & access

- Reads: `<profile>/config.yaml`, `<profile>/mcp.json`, and `<profile>/AGENTS.md` of the active MiniMax Code profile, via the local Python helper.
- How the profile is located: the helper derives the profile directory from the Host-injected data directory and package path (walking up to the nearest `.minimax*` directory), or from the `MINIMAX_DATA_DIR` / `MAVIS_DATA_DIR` environment variables. This relies on an unspecified on-disk layout and may need updating if that layout changes.
- Writes: the same three files only when the separate preference is enabled and each imported item is confirmed (atomic replace); the `.mcodebackup` file at the user-chosen path; the encrypted rollback vault and temporary files under the isolated Mini App `dataDir`.
- Network hosts: none. The plugin makes no outbound requests. The Node runtime listens only on the loopback host and port assigned by the host to serve the page and its same-origin API.
- Spawned processes: one local Python helper (`miniapp/node/bridge.py`) per runtime, started with `shell: false`, used for parsing, cryptography, and Tk native dialogs.
- Agent turns: none. Conversations read: none. Host tools called: none. Connector apps: none. Microphone, camera, notifications: none. Host navigation read: none.
- State: the rollback vault lives in the Mini App data directory; its key is protected by Windows DPAPI, macOS Keychain, or Linux Secret Service.

## License

[Apache License 2.0](LICENSE)
