# WOW Forever Addon Studio (`miniapp-df78494c-9de2-4df4-b9cc-8d38539ed618`)

Browse the addons installed in your World of Warcraft client, report a bug or an improvement
with screenshots, and let the Agent edit the addon files for you. Every run is backed up before
the Agent touches anything, the diff is shown file by file, and one click reverts the change.

## What it does

- **Lists your addons.** It finds the World of Warcraft installation, reads every client flavor
  it contains (`_forever_`, `_classic_beta_`, `_retail_`, …), and lists each addon folder with
  its title, version, author and icon. Icons come from the addon's own `IconTexture`; a
  `.tga` icon is converted to PNG in the Node service so the page can show it.
- **One request per addon.** Write what is wrong or what should improve, paste or drop
  screenshots, and send it. The Agent receives the addon folder, the client interface version,
  the note and the image paths, and edits the addon files in place.
- **Scoped edits.** Only the addon you are working on may be modified. Ticking
  "Also allow this request to edit other addons" adds specific other addons to that one request.
- **Always reversible.** Before a run, the addon is copied into a backup. After the run, the
  changed files are listed with a line diff, and "Restore backup" puts the original files back.
  For a request that created a new addon, reverting deletes the folder it created.
- **Create a new addon.** "New addon" asks the Agent to create a folder with a `.toc` file and
  the Lua files that implement your description.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `miniapp-df78494c-9de2-4df4-b9cc-8d38539ed618/`
(`~/.minimax/plugins/` by default). Restart MiniMax Code and ask the Agent to
"Open my WoW addon list", or open the Mini App from the plugins view.

The World of Warcraft installation is found automatically on Windows through the registry
(`HKLM\SOFTWARE\Wow6432Node\Blizzard Entertainment\World of Warcraft\InstallPath`), with a
fallback scan of the drive letters for a `World of Warcraft` folder. The addon list is empty on
a machine without the game; the client flavor and the addon folder are the only things it needs.

## Tested environment

- MiniMax Code 3.1.24 on Windows. The package declares `engines.mcode >= 3.1.20` because it uses
  the `permissions` manifest field and `context.agent.run`.
- Client acceptance in that session: the addon list rendered with all 89 addons of a
  `_forever_` client and their icons; selecting an addon opened its details, `.toc` and file
  list; a request was sent from the page; the Agent created a new addon folder with a `.toc`
  and a Lua file, answered a permission request through the in-app approval card, and its file
  changes appeared in the diff; "Delete created addon" removed the folder again and the addon
  count returned to its original value.
- Not verified on macOS or Linux: the registry lookup is Windows-only and the fallback drive scan
  is the only path there.

## Data & access

- **Files read:** the World of Warcraft installation directory — the client flavor folders, each
  addon's `.toc` file, its file list, and its icon texture; its own payload under
  `miniapp/client`. It reads only inside the addon folders it lists.
- **Files written:** the addon's own folder, for the addon under work and for any extra addon
  the user ticks for that request; its own state directory (`context.dataDir`).
- **Network:** none. The page is served on the loopback port the Host assigns.
- **Processes:** `reg.exe` on Windows, read-only, to read the game's `InstallPath` from the
  registry. Nothing else is spawned.
- **Agent turns:** yes. One Agent turn per request, continued per addon so follow-ups keep the
  context. The Agent receives the addon path, the note and the screenshot paths; the page shows
  every permission request and the user decides `Allow once` or `Deny`.
- **Conversations read:** none. The Mini App never reads the user's conversations.
- **Tools called:** none. No Connector, MCP server or tool is used.
- **Microphone, camera, notifications:** none.
- **Host navigation read:** none.
- **File extensions handled:** none; the Mini App declares no file handlers.
- **State:** `context.dataDir` — `store.json` (settings, per-addon Agent session id, request
  history), `backups/<request id>/` (the addon copy taken before a run) and
  `requests/<request id>/` (the uploaded screenshots and the request text). The location is
  Host-owned and opaque; the app treats it as such.
- **Permissions:** `permissions.agent: ["run"]`. The user can switch it off in the plugin
  details; requests then fail with a permission error instead of reaching the Agent.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
catalog.json                  Catalog entry for the repository README
icon.png                      Plugin icon
miniapp/miniapp.json          Payload roots, Node entry, page route, permissions
miniapp/client/index.html     The page served at /dashboard
miniapp/client/styles.css     Page styles
miniapp/client/app.js         Page logic: list, request composer, Agent run view
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }; HTTP routes
miniapp/node/lib/wow.mjs      Installation discovery, client flavors, addon and icon scanning
miniapp/node/lib/changes.mjs  Backup, line diff and restore
miniapp/node/lib/agent.mjs    Agent runs, prompt building, request records
miniapp/node/lib/image.mjs    TGA decoding and PNG encoding for addon icons
miniapp/node/lib/store.mjs    Durable state in context.dataDir
```

## License

[MIT](./LICENSE)
