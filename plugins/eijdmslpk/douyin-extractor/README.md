# Douyin Post Fetcher (`douyin-extractor`)

Paste a Douyin share link, and the app **detects what kind of post it is** and fetches everything
that kind of post can offer: the highest-resolution watermark-free MP4 for a video post, every
watermark-free original image plus the motion clip of each live photo for an image post, and both
for a post that mixes video and images.

No account, no cookie, no login. The app opens the public post page in a headless Chromium that
Playwright drives, intercepts the signed `aweme/detail` response the web player already
received, and reads the playback URLs straight out of it.

[简体中文](README.zh-CN.md)

## Supported post kinds

Classification looks at exactly two things: whether `video.bit_rate` contains a playable
entry, and whether `images[]` contains original-image addresses. `aweme_type`, `media_type` and
`is_slides` are only recorded in the field snapshot — field conventions drift, but "is there a
video stream / are there images" does not.

| Kind | Condition | Artifacts |
| --- | --- | --- |
| `video` | `bit_rate` present, no `images[]` | watermark-free MP4 at the selected quality |
| `images` | no `bit_rate`, `images[]` present | every watermark-free original image + the motion clip of each live photo |
| `mixed` | both present | MP4 and images, with names that cannot collide |
| `unknown` | neither present | no silent failure: a **field snapshot** (`aweme_type`, `media_type`, `is_slides`, `bit_rate` count, `images` count and `clip_type`) plus suggestions |

An unclassifiable post now reports "unrecognisable post kind + the actual field snapshot" instead
of the old one-size-fits-all "no video address found" message.

## What it does

- Accepts a short link (`https://v.douyin.com/xxxx/`), a full post URL, or the whole share text.
- Resolves the short link, extracts the post id, and reads the post metadata (title, author,
  duration, original size) together with its **post kind**.
- Image posts: every original image is downloaded from `images[].url_list` (watermark-free);
  `download_url_list` carries a burned-in account watermark and is never used.
- Live photos (`clip_type=4`): their motion clip is downloaded as well and checked with `ffprobe`.
- Downsampled originals are re-fetched: Douyin sometimes serves 2560×1440 instead of 3840×2160,
  and the tool compares against the original size recorded in `resolution_log_param` and re-fetches
  the page until it matches.
- Every run writes a **manifest** `<title>_<postId>_manifest.txt` listing the type, dimensions,
  duration, path and size of every artifact.
- Finished artifacts are left alone: a second run reuses them instead of downloading again.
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
2. The result card shows the **post kind** first:
   - video → the rendition table; pick one and press **下载所选清晰度** (*Download*);
   - images → the original-image table with live-photo markers and motion durations; press
     **下载全部原图** (*Download all images*);
   - mixed → both tables, either separately or all at once via **按类型全部取件**;
   - unknown → the result card shows the field snapshot and what to check.
3. The progress bar tracks the transfer (bytes for video, items for images), the finished path
   appears under the button, and the file list refreshes.

## Where the files go

Downloads land in `<your home directory>/Downloads/douyin-extractor/`. Send them somewhere else
with the `DOUYIN_DOWNLOAD_DIR` environment variable:

```powershell
$env:DOUYIN_DOWNLOAD_DIR = 'D:\Videos\douyin'
```

The page cannot pick an arbitrary output path. The directory is fixed inside the Node process, so
the page never turns into a general-purpose file writer.

Video files are named `<title>_<postId>_<rendition>.mp4`, original images
`<title>_<postId>_img<NN>.<ext>`, live-photo motion clips
`<title>_<postId>_img<NN>_live.mp4`, and the manifest
`<title>_<postId>_manifest.txt`. The post id keeps two posts that share a
title apart, so one download can never overwrite another, and the video and image parts of a mixed
post land in different name segments. A manifest with the same name is never overwritten either:
it becomes `_manifest_2.txt`, then `_manifest_3.txt`. The transfer is written to a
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
- **Image posts have no video stream.** For a photo post (`aweme_type=68`, `media_type=42`,
  `is_slides=true`) `video.bit_rate` is an empty array and `video.play_addr` points at the **first
  image's static address** — treating it as a video address always fails. That, not an API change,
  was the root cause of the old blanket "no video address found" error.
- **The watermarked copy lives in another field.** `download_url_list` uses the `tplv-dy-water-v2`
  template and burns the account name into the picture; the original lives in `url_list`
  (`tplv-dy-aweme-images`). The app only reads `url_list` and explicitly rejects watermark templates.
- **Originals get downsampled at random.** Five consecutive fetches of the same post handed out
  2560×1440 twice instead of 3840×2160, and both URLs are valid. The tell is
  `resolution_log_param`: live photos record `video_source_*`, still images record
  `image_source_*`. The tool compares against that floor and re-fetches the page when it is short
  (up to four times); if a downsampled version still shows up, run the command once more.
- **A live photo carries its own motion clip.** `clip_type=4` images contain a `video` object with a
  real stream (its `play_addr.uri` can be probed for the `ratio=default` ultra stream). `clip_type=2`
  still images have no such object.

## Tests

Two suites cover the parts that are easy to get wrong. Neither needs the network, Python
packages, or a browser:

```bash
node --test tests/host-shutdown.test.mjs     # closing the app during a parse
python -m unittest discover -s tests -v        # naming, resume, completed files, post kinds
```

The first one swaps the Python interpreter for Node and points the package at a temporary
directory, so it can watch a parse child start and then check that closing the Mini App
terminates it inside the two-second budget. The other two serve a fake media file from a
local HTTP server and check that the output name carries the post id, that a partial file is
resumed with a `Range` request, and that a finished file is never overwritten;
`tests/test_kind_dispatch.py` uses the fixed samples in `tests/fixtures/` to cover the video,
images, mixed and unknown classifications, "only `url_list`, never `download_url_list`", "live
photos have a motion clip", "an image post produces no mp4" and "the manifest lists every
artifact". The whole suite runs offline.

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
- **Files written**: the downloaded `*.mp4` videos, `*.jpg` / `*.webp` original images, the
  `*.mp4.part` and `*.jpg.part` partial files a transfer writes before it is verified and renamed
  into place, the `*_manifest.txt` fetch manifests, and short-lived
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
- **File extensions handled**: `.mp4`, `.jpg`, `.webp`, `.txt` written; `.json` written in the private state directory.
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
tests/fixtures/*.json           Offline samples: video / images / mixed / unknown posts
icon.png                        Plugin icon
```

## License

[MIT](./LICENSE)
