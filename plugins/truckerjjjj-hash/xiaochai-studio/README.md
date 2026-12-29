# Xiaochai Studio (`xiaochai-studio`)

Generate images and videos with your own [Xiaochai Image API](https://rainbowchaii.com/open/#start) key. The Mini App loads the live model catalog with prices, creates images (text-to-image or edits with up to 4 reference images), submits asynchronous video jobs using the selected model's supported duration, aspect ratio and resolution with up to 4 reference images, tracks every job, downloads finished results to local storage, and keeps a local history with preview, download, reuse and delete.

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins directory as `xiaochai-studio/` (`~/.minimax/plugins/xiaochai-studio/` by default), or install the package from a local folder. Restart MiniMax Code and open **小柴生图**, or ask the Agent to open it. Requires MiniMax Code 3.1.2 or later, because `miniapp/miniapp.json` declares `surface.window`.

## Configuration and use

1. Sign in at <https://rainbowchaii.com/open/> and create an API key (`sk-xc-…`). The account needs a positive balance; generation is billed per image or per second and failed jobs are refunded.
2. Open the Mini App, click **配置 API Key** (or **API 设置**), paste the key and choose **保存并验证**. The key is checked against the balance endpoint before it is stored.
3. In the **图片** tab pick a model, write a prompt, optionally set size and count, add up to 4 reference images, then generate. In the **视频** tab pick a model; duration, aspect ratio and resolution options follow that model's catalog entry. The **记录** tab lists all jobs with preview, download, reuse, copy prompt and delete.
4. The form draft is saved to the Mini App's data directory and restored when the page is reopened.

## Tested environment

- MiniMax Code 3.1.30 on Windows 11 (10.0.26200, x64), in-app Browser viewport 873×777, dark system theme, host Node v24.21.0.
- Host validation: package `publish` succeeded, `inspect` reported runtime `running`, and `open` displayed the page.
- Client acceptance: page structure and landmarks rendered; the Node service loaded the live catalog (92 image models and 142 video models); the video tab switched and its duration/aspect/resolution options followed the selected model; saving an invalid key was rejected with the provider's 401 message without storing anything; clicking generate without a key opened the API settings dialog; a prompt draft survived a page reload; no horizontal overflow and no console errors were observed.
- Not verified: saving a valid key and displaying account balance; real image generation, image edits, video generation, billing and result downloads, because no funded API key was available during authoring. Reference input for video is limited to images by the UI; reference videos and audios are not exposed.

## Data & access

- Permissions: none declared (`permissions` is omitted). The Mini App runs no Agent turns, reads no conversations, calls no tools or Connectors, uses no microphone, camera or notifications, does not read Host navigation, and registers no file handlers.
- Files: the Node service serves its own `miniapp/client/index.html`, `styles.css` and `app.js` from the package. It reads and writes only inside its Host-provided `dataDir`: `credentials.json` (API key), `tasks.json` (job records, prompts and parameters), `draft.json` (form draft), `models-cache.json` (public model catalog cache, 10-minute TTL) and `outputs/` (downloaded result images and videos, named `<task-id>-N.<ext>` and `<task-id>.<ext>`). Deleting a history item also deletes its output files. No Host files are read.
- Network: the Node service makes HTTPS requests only to `api-hk.rainbowchaii.com` — `GET /api/canvas/v1/models`, `GET /api/canvas/open-api/balance`, `POST /api/canvas/v1/images/generations`, `POST /api/canvas/v1/images/edits`, `GET /api/canvas/v1/images/{id}`, `POST /api/canvas/v1/videos`, `GET /api/canvas/v1/videos/{id}` — and downloads result media from the URLs those responses return. The page only requests same-origin `/api/*` and `/assets/*`; the settings dialog contains a link to `rainbowchaii.com` that opens only when clicked.
- Processes: none spawned.
- Credentials and state: the API key is stored in plain text in `credentials.json` under `dataDir` on local disk. It is sent only as a `Bearer` token to `api-hk.rainbowchaii.com`, is never returned to the page after saving and is not written to logs; the page receives only the last four characters as a hint. Browser `localStorage` holds only the active tab name. All durable state lives under `dataDir`. While the page is open, it asks the Node service for job updates every 4 seconds and the Node service queries the provider at most once per 8 seconds per job. Pending jobs persist across restarts and are resumed by task id; image jobs are tracked for up to 20 minutes and video jobs for up to 45 minutes.

## Files

```text
.minimax-plugin/plugin.json   Plugin manifest
package.json                  Mini App declaration
miniapp/miniapp.json          Payload roots, Node entry, page route, window defaults
miniapp/client/index.html     Page markup served at /studio
miniapp/client/styles.css     Styles (light and dark via prefers-color-scheme)
miniapp/client/app.js         Page logic
miniapp/node/server.mjs       Node entry: start(context) -> { dispose }, API routes and persistence
miniapp/node/miniapp-api.ts   Type declarations for the runtime context; not loaded at runtime
catalog.json                  Bilingual catalog metadata for the community repository
icon.png                      Plugin icon
LICENSE                       MIT license
```

## License

[MIT](./LICENSE)
