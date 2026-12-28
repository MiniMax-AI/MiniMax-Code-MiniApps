**English** | [简体中文](README.zh-CN.md)

# MiniMax Code Config Manager

A Mini App for MiniMax Code that selects, encrypts, backs up, previews, and restores your local user-level MiniMax Code configuration: model providers and models, default model preferences, user MCP servers, and personal rules (`AGENTS.md`). Everything runs on your own machine; nothing is uploaded.

![Export tab: choose configuration items and export](docs/screenshots/export.png)

*Export tab with synthetic demo data. Items marked 「敏感」(sensitive) require encryption. The interface language follows MiniMax Code by default and can be overridden at the top right.*

![Import tab](docs/screenshots/import.png)

*Import tab: choose a `.mcodebackup` file, then preview and apply changes.*

## Install and open

The directory `plugins/orangenekoo/minimaxcode-config-manager/` in this repository is a complete MiniMax Plugin package.

1. Install it in MiniMax Code: open the plugin marketplace → Create → Mini App → Import from Git repository, enter this plugin directory link (`https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/tree/main/plugins/orangenekoo/minimaxcode-config-manager`), preview, and import. Alternatively copy the whole directory to `<dataDir>/plugins/minimaxcode-config-manager/`.
2. Make sure the plugin is enabled, then open the **MiniMax Code 配置管理器** Mini App page from the plugin.
3. The page starts on the "导出配置" (Export) tab. Use the tabs at the top to switch between export and import.
4. The language selector at the top right defaults to **Follow app**: a Simplified Chinese app shows Simplified Chinese, an English app shows English, and future Traditional Chinese language codes are recognized. You can also switch manually between 简体中文, 繁體中文, and English.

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
  J -->|Yes| K["Enter the recovery key in a masked dialog in the page"]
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
3. Click **导出配置** (Export). The page generates the `.mcodebackup` backup and downloads it to your computer through the browser.
4. For encrypted exports a dialog in the page shows the one-time recovery key. Store it in a password manager or another safe place; it is not written into the backup and cannot be recovered.
5. Cancelling the key confirmation aborts the export and no download is produced.

### Import

1. Switch to the **导入配置** (Import) tab. **Allow changes to local configuration** is off by default. Turn it on only when you intend to restore; enabling opens an in-page confirmation dialog. When off, you can still select/decrypt and preview backups, but cannot apply items or roll back. Export is unaffected.
2. With the switch on, click **选择文件并预览** (Choose file and preview), then select a `.mcodebackup` file in the page's file picker. Encrypted backups ask for the recovery key in a masked in-page input; a wrong key or damaged file stops without changing anything.
3. Review the preview: each item shows **新增** (new), **冲突** (conflict), **不变** (unchanged), or **不可用** (unavailable). Only new and conflicting items can be selected; conflicts are unchecked by default.
4. Click **应用配置** (Apply) and confirm. The backend re-checks the files for concurrent changes, keeps an encrypted local rollback copy while writing, replaces files atomically, and cleans up temporary material on success. If the active profile directory or configuration files are missing, confirmation creates only the directory and files needed for the selected items. Previewing alone does not create them.
5. Changes take effect in new conversations. Restored MCP servers stay disabled until you enable them in Settings.

## Security notes

- Encrypted backups use AES-256-GCM with a fresh random 256-bit key and 96-bit nonce per export. `config.yaml` and `mcp.json` are validated against strict field whitelists, and the format header is authenticated as additional data.
- Plain backups contain only whitelisted non-sensitive fields; hand-edited files that smuggle sensitive fields are rejected on import.
- Recovery keys are shown and entered only in dialogs inside this page. They never leave the local page or enter chat, logs, or the backup file; no download is produced before the key confirmation dialog is closed.
- Host configuration writes are disabled by default. The preference is stored in the Mini App private `context.dataDir/config-manager-preferences.json`; missing or malformed data means off. The server `apply-preview`, `apply`, and rollback routes all enforce the gate. Turning it off also blocks recovery of a pending rollback.
- The local rollback copy is encrypted with a key held by the current user credential service: Windows DPAPI (built-in PowerShell), macOS Keychain (`security`), or Linux Secret Service (`secret-tool`). If the service is unavailable, writing is refused instead of falling back to plaintext.
- Only restore backups from trusted sources. An imported `AGENTS.md` can change model behavior in later conversations.

## Requirements

- MiniMax Code desktop with Mini App support (3.1.20 or later; checked with 3.1.26.252).
- No Python, Conda, Tk, or other third-party runtime is required: the Node entry uses only the Node.js runtime supplied by the host and Node built-in modules. The only third-party library, `yaml`, is vendored inside the payload (`miniapp/node/vendor/yaml`, ISC license). The plugin installation flow never runs dependency-install scripts.

## Tested environment

- Windows 11 x64; MiniMax Code desktop 3.1.26.252; Node.js v24.22.2.
- Version 1.1.2: 9 isolated Node test groups pass (`node --test tests/test_core.mjs`), covering strict YAML/JSON parsing (including YAML anchors and aliases), sensitive-item redaction and encryption, export/import round-trips, the default-off write gate, rollback, absolute-path MCP rejection, default model validation, language preference persistence, and same-origin HTTP routes.
- Version 1.1.3: all 15 isolated tests passed on macOS 27.2.1 (arm64) with Node.js v24.23.0, including fresh-profile imports, selective file creation, rollback, and Windows and POSIX path handling.
- Not tested for 1.1.3: native Windows and Linux environments, system credential services, or the desktop UI. Tests used isolated directories and an in-memory credential protector.

## Data & access

- Reads: `<profile>/config.yaml`, `<profile>/mcp.json`, and `<profile>/AGENTS.md` of the active MiniMax Code profile, directly from the Node service process.
- How the profile is located: the service derives the profile directory from the Host-injected data directory and package path (walking up to the nearest `.minimax*` directory), or from the `MINIMAX_DATA_DIR` / `MAVIS_DATA_DIR` environment variables. This relies on an unspecified on-disk layout and may need updating if that layout changes.
- Writes: the same three files only when the separate preference is enabled and an individual import is confirmed (atomic replace); the `.mcodebackup` file is delivered through a browser download; the encrypted rollback vault, non-secret preference file, and language preference live under the isolated Mini App `dataDir`.
- Network hosts: none. The plugin makes no outbound requests. The Node runtime listens only on the loopback host and port assigned by the host to serve the page and its same-origin API.
- Spawned processes: no persistent helper process. On Windows only, writing/reading the rollback copy briefly invokes the built-in PowerShell to run DPAPI; macOS uses built-in `security`, Linux uses `secret-tool`.
- Host APIs: the page reads the theme and effective interface language from `window.miniapp.host.ui` (no permission required) to follow MiniMax Code across Simplified Chinese, Traditional Chinese, and English.
- Agent turns: none. Conversations read: none. Host tools called: none. Connector apps: none. Microphone, camera, notifications: none. Host navigation read: none.
- State: the rollback vault lives in the Mini App data directory; its key is protected by Windows DPAPI, macOS Keychain, or Linux Secret Service.

## License

[Apache License 2.0](LICENSE)
