# Douyin Original Video Extractor (`douyin-extractor`)

Paste a Douyin share link, see every quality the platform actually serves for that post, and
download the highest-resolution watermark-free MP4.

No account, no cookie, no login. The app opens the public post page in a headless Chromium that
Playwright drives, intercepts the signed `aweme/detail` response the web player already
received, and reads the playback URLs straight out of it.

[简体中文](README.zh-CN.md)

## What it does

- Accepts a short link (`https://v.douyin.com/xxxx/`), a full post URL, or the whole share text.
- Resolves the short link, extracts the post id, and reads the post metadata (title, author,
  duration, original size).
- Lists every rendition the platform serves, ordered by **real pixel dimensions** rather than by
  the platform's own quality label, which regularly disagrees with the encoded file.
- Probes the `ratio=default` stream for the UltraHD rendition and lists it as the top row.
- Downloads the selected rendition with resumable `curl`, then checks the byte count against the
  advertised `Content-Length` and reads the video stream with `ffprobe` before reporting success.
- Lists the MP4 files in the output directory so you can see what you already downloaded.

## Requirements

| Requirement | Notes |
| --- | --- |
| Python 3.10+ | On `PATH` as `python`, or set `DOUYIN_PYTHON` to the interpreter path. |
| `pip install playwright` then `playwright install chromium` | The headless browser performs the signed request. |
| `curl` | Windows 10 and later ship `curl.exe`; macOS and Linux ship `curl`. Used for the resumable download. |
| `ffprobe` (optional) | Verifies the downloaded MP4. Without it only the byte-count check runs. |

## Install

Copy this directory, including the hidden `.minimax-plugin/`, into the MiniMax Code plugins
directory as `douyin-extractor/` (`~/.minimax/plugins/douyin-extractor/` by default). Restart
MiniMax Code, then ask the Agent to "打开抖音原视频提取面板" or open the Mini App from the
plugins list.

## Use

1. Paste the share link or the share text into the first card and press **解析作品** (*Parse*).
2. The result card shows the post metadata and one row per rendition. The first row is the
   largest; pick any other row with its radio button.
3. Press **下载所选清晰度** (*Download*). A progress bar tracks the transfer, the finished path
   appears under the button, and the file list refreshes.

## Where the videos go

Downloads land in `<your home directory>/Downloads/douyin-extractor/`. Send them somewhere else
with the `DOUYIN_DOWNLOAD_DIR` environment variable:

```powershell
$env:DOUYIN_DOWNLOAD_DIR = 'D:\Videos\douyin'
```

The page cannot pick an arbitrary output path. The directory is fixed inside the Node process, so
the page never turns into a general-purpose file writer.

Each file is named `<title>_<postId>_<rendition>.mp4`. The post id keeps two posts that share a
title apart, so one download can never overwrite another. The transfer is written to a
`<name>.mp4.part` file first and is only renamed into place once the byte count and the MP4
header check out, so a half-finished transfer never shows up as a finished video. A `.part`
file is resumed on the next attempt, and it can only ever belong to the same post and the same
rendition. A finished file is left alone: asking for it again reports the existing file instead
of downloading it a second time.

### Environment variables

| Variable | Purpose |
| --- | --- |
| `DOUYIN_DOWNLOAD_DIR` | Output directory. Defaults to `<your home directory>/Downloads/douyin-extractor`. |
| `DOUYIN_PYTHON` | Python interpreter. Defaults to `python` on `PATH`. |
| `CURL` | Path to `curl`. Set it to an empty string to force the urllib fallback. |
| `FFPROBE` | Path to `ffprobe`. Set it to an empty string to skip the MP4 check. |

## Notes from the field

- **Quality labels lie.** Douyin's `gear_name` values (`normal_1080_0`, `adapt_lowest_1440_1`,
  and so on) do not match the encoded resolution. This app sorts by the `width` x `height` the
  API reports for each rendition, so the top row really is the largest file.
- **The CDN drops long transfers.** Media endpoints cut the connection part-way through a large
  file, which is why the downloader uses `curl --retry-all-errors -C -` rather than a plain
  request. A single `urllib` retry only advances the file by a few kilobytes and never finishes.
- **Truncated files are rejected, not delivered.** A download is reported as done only when the
  byte count matches `Content-Length` and `ffprobe` can read the video stream.

## Tests

Two suites cover the parts that are easy to get wrong. Neither needs the network, Python
packages, or a browser:

```bash
node --test tests/host-shutdown.test.mjs     # closing the app during a parse
python tests/test_download_naming.py -v       # output naming, resume, completed files
```

The first one swaps the Python interpreter for Node and points the package at a temporary
directory, so it can watch a parse child start and then check that closing the Mini App
terminates it inside the two-second budget. The second one serves a fake media file from a
local HTTP server and checks that the output name carries the post id, that a partial file is
resumed with a `Range` request, and that a finished file is never overwritten.

## Tested environment

- MiniMax Code 3.1.24 on Windows 11 Pro 10.0.26300 (x64). Installed from this directory, opened
  through the Agent, page rendered, and posts parsed and downloaded end to end.
- Python 3.12.10, Playwright 1.65.2 with its bundled Chromium, curl 8.22.0 (Windows), and
  ffprobe 9.1.
- Seven posts were downloaded during testing, from 1.08 MB to 36.47 MB, with resolutions from
  1632x2208 to 2880x2160, in H.264 and HEVC, at 30 and 60 fps. Every file passed the byte-count
  and `ffprobe` checks, and the frames were checked for the absence of the Douyin watermark.
- `node --test tests/host-shutdown.test.mjs` and `python tests/test_download_naming.py` both
  pass on this machine.

## Data & access

- **Files read**: `miniapp/client/index.html` (the page) and `miniapp/node/douyin_service.py`
  (the bundled CLI). Nothing else on the machine is read.
- **Files written**: the downloaded `*.mp4` files in the output directory, the `*.mp4.part`
  partial files a transfer writes before it is verified and renamed into place, and short-lived
  parse results (post id, title, author, duration, the rendition table, and the playback URLs)
  written as JSON under the Host's private data directory (`context.dataDir/sessions/`). The
  Host owns that directory and removes it with the rest of its private state. Nothing is written
  anywhere else.
- **Network**: `www.douyin.com` (the public post page, opened by the headless browser),
  `aweme.snssdk.com` (`/aweme/v1/play/?ratio=default`, the UltraHD probe), and the Douyin media
  CDN hosts the platform itself returns in its response — observed `*.douyinvod.com` and
  `*.zjcdn.com`. No other host is contacted. No cookie, account, or other credential is read or
  sent; the only identifying header is `Referer: https://www.douyin.com/`, which the media CDN
  requires.
- **Processes**: the Node entry spawns `python` with the bundled `douyin_service.py`; that script
  in turn starts the Playwright Chromium and, for the download, `curl`; `ffprobe` runs for the
  integrity check. Every argument is passed as a separate array element and never through a shell.
- **Agent turns**: none. The app never runs an Agent turn.
- **Conversations read**: none.
- **Tools and Connectors called**: none.
- **Microphone, camera, notifications**: none.
- **Host navigation**: not read.
- **File extensions handled**: `.mp4` written; `.json` written in the private state directory.
- **State**: the parse cache described above, under `context.dataDir`. The page keeps the last
  pasted link in `sessionStorage` so a reload does not lose it; no other browser storage is used.

## Files

```text
.minimax-plugin/plugin.json     Plugin manifest
package.json                    Mini App declaration
miniapp/miniapp.json            Payload roots, Node entry, page route, window size
miniapp/client/index.html       The page served at /dashboard
miniapp/node/server.mjs         Node entry: start(context) -> { dispose }
miniapp/node/douyin_service.py  Parse and download CLI (Python + Playwright + curl)
icon.png                        Plugin icon
```

## License

[MIT](./LICENSE)
