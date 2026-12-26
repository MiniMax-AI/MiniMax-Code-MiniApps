# 抖音作品取件（`douyin-extractor`）

粘贴抖音分享链接，**自动识别作品类型**，并把该作品能取的部分完整取回：
视频作品给最高画质的无水印原视频，图文作品给全部无水印原图与实况照片的动态段，
视频与图片混合的作品两者都给。

不需要账号、不需要 Cookie、不需要登录：应用用 Playwright 驱动的无头 Chromium 打开公开作品页，
拦截网页播放器本来就会收到的带签名 `aweme/detail` 响应，直接从中读取播放地址。

[English](README.md)

## 支持的作品类型

判定只看两件事：**`video.bit_rate` 里有没有可播放条目**、**`images[]` 里有没有原图地址**。
`aweme_type` / `media_type` / `is_slides` 只记进字段快照，不直接参与判定——字段口径会变，
而"有没有视频流 / 有没有图"不会。

| 类型 | 判定条件 | 产物 |
| --- | --- | --- |
| `video` 视频作品 | 有 `bit_rate`，无 `images[]` | 所选清晰度的无水印 MP4 |
| `images` 图文作品 | 无 `bit_rate`，有 `images[]` | 全部无水印原图 + 实况照片的动态段 MP4 |
| `mixed` 视频 + 图片混合 | 两者都有 | MP4 与原图都取，文件名互不覆盖 |
| `unknown` 判定不了 | 两者都没有 | 不静默失败：打印**字段快照**（`aweme_type` / `media_type` / `is_slides` / `bit_rate` 条数 / `images` 条数与 `clip_type`）与建议 |

判定不了时返回的是"无法识别的作品类型 + 实际字段快照"，不再是那种笼统的"找不到视频地址"。

## 功能

- 支持短链（`https://v.douyin.com/xxxx/`）、完整作品地址，或整段分享文案。
- 自动展开短链、提取作品 ID，读取作品元信息（标题、作者、时长、原始尺寸）与**作品类型**。
- 视频作品：列出平台提供的全部清晰度，按**真实像素尺寸**排序，而不是按平台自己的档位名——档位名经常与实际文件不一致。
- 额外探测 `ratio=default` 超高清流，并把它排在第一位。
- 图文作品：下载全部原图，只走 `images[].url_list`（无水印原图），避开 `download_url_list`（那是被烧了"抖音号"水印的版本）。
- 实况照片（`clip_type=4`）：额外下载它的动态段并用 `ffprobe` 校验。
- 降采样自动重取：抖音会随机把原图下发成 2560×1440，工具按 `resolution_log_param` 里的原图尺寸比对，不达标就重新抓详情换地址重下。
- 用可断点续传的 `curl` 下载，随后比对 `Content-Length` 字节数，并用 `ffprobe` 读取媒体流，两项都通过才报告完成。
- 每次取件写一份 **清单文件** `<标题>_<作品ID>_manifest.txt`，列出每条产物的类型、尺寸、时长、路径与大小。
- 已完成的成品保持原样：再取一次直接复用，不会重下、不会覆盖。
- 列出输出目录里已有的文件（含清单），方便查看之前下载的结果。

## 环境要求

| 依赖 | 说明 |
| --- | --- |
| Python 3.10+ | 需在 `PATH` 中以 `python` 存在，或用 `DOUYIN_PYTHON` 指定解释器路径。 |
| `pip install playwright` 后再 `playwright install chromium` | 由无头浏览器完成带签名的请求。 |
| `curl` | Windows 10 及以后自带 `curl.exe`，macOS 与 Linux 自带 `curl`，用于断点续传下载。 |
| `ffprobe`（可选） | 校验下载得到的 MP4；没有它时仍会做字节数校验。 |

## 安装

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，命名为
`douyin-extractor/`（默认 `~/.minimax/plugins/douyin-extractor/`）。重启 MiniMax Code 后，
对 Agent 说"打开抖音原视频提取面板"，或在插件列表里直接打开。

## 使用

1. 在第一张卡片里粘贴分享链接或分享文案，点 **解析作品**。
2. 结果卡片先显示**作品类型**：
   - 视频作品 → 清晰度表，选中一档后点 **下载所选清晰度**；
   - 图文作品 → 原图列表（含"实况照片"标记与动态时长），点 **下载全部原图**；
   - 混合作品 → 上面两个区块都显示，可以分开下，也可以点 **按类型全部取件** 一次拿全；
   - 判定不了 → 结果卡片直接显示字段快照与排查建议。
3. 进度条显示传输进度（视频按字节、图文按条目），完成后按钮下方给出完整路径，文件列表也会刷新。

## 产物保存到哪里

默认写入 `<你的用户主目录>/Downloads/douyin-extractor/`。需要改位置时设置环境变量：

```powershell
$env:DOUYIN_DOWNLOAD_DIR = 'D:\Videos\douyin'
```

页面无法指定任意输出路径：目录在 Node 进程内固定，页面不会变成一个通用文件写入器。

视频文件命名为 `<标题>_<作品ID>_<档位>.mp4`，原图命名为 `<标题>_<作品ID>_img<序号>.<扩展名>`，
实况动态命名为 `<标题>_<作品ID>_img<序号>_live.mp4`，清单为 `<标题>_<作品ID>_manifest.txt`。
作品 ID 让同名作品彼此分开，任何一次下载都不会覆盖另一个作品；混合作品的 MP4 与图片文件名不同段，也不会互相覆盖。
同名清单不覆盖：依次写成 `_manifest_2.txt`、`_manifest_3.txt`。

传输先写 `<文件名>.part` 分片，字节数与媒体头都校验通过后才改名转正，因此半个文件不会以"已完成"的姿态出现。
`.part` 分片会在下次尝试时续传，且只可能属于同一作品的同一档位。已完成的成品保持原样：再请求一次只会回报已有文件，不会重复下载。

### 环境变量

| 变量 | 作用 |
| --- | --- |
| `DOUYIN_DOWNLOAD_DIR` | 输出目录，默认 `<用户主目录>/Downloads/douyin-extractor`。 |
| `DOUYIN_PYTHON` | Python 解释器，默认取 `PATH` 上的 `python`。 |
| `CURL` | `curl` 的路径；设为空字符串则强制走 urllib 回退。 |
| `FFPROBE` | `ffprobe` 的路径；设为空字符串则跳过 MP4 校验。 |

## 实测踩坑

- **档位名不可信。** 抖音的 `gear_name`（`normal_1080_0`、`adapt_lowest_1440_1` 等）与实际编码分辨率经常对不上。本应用按接口返回的 `width` x `height` 排序，所以第一行确实就是最大的文件。
- **CDN 会在传输中途断连。** 媒体地址下大文件时会被切断，所以下载用 `curl --retry-all-errors -C -`；用 urllib 断点续传每次只能推进几 KB，永远下不完。
- **截断文件会被拒绝而不是当成成功。** 只有字节数与 `Content-Length` 一致、且 `ffprobe` 能读出视频流，才会报告下载完成。
- **图文作品没有视频流。** 图片集作品（`aweme_type=68`、`media_type=42`、`is_slides=true`）的 `video.bit_rate` 是空数组，而 `video.play_addr` 指向的是**首图的静态地址**——把它当视频地址去探测必然失败。这正是旧版统一报"找不到视频地址"的根因，不是接口变更。
- **水印地址在另一个字段里。** 同一张图的 `download_url_list` 用 `tplv-dy-water-v2` 模板，是烧了"抖音号"水印的版本；原图在 `url_list`（`tplv-dy-aweme-images` 模板）。本应用只读 `url_list`，并显式挡掉任何水印模板。
- **原图会被随机降采样。** 同一作品连续抓 5 次，有 2 次拿到 2560×1440 而不是 3840×2160，但两种 URL 都合法。判据是 `resolution_log_param`：实况照片记 `video_source_*`，静态图记 `image_source_*`。工具按这个下限比对，不达标就重新抓详情换地址重下（最多 4 次）；仍遇降采样版，重跑一次命令即可。
- **实况照片的动态段在图里。** `clip_type=4` 的图片自带 `video` 对象，里面是真实视频流（`play_addr.uri` 可再探 `ratio=default` 超清流）。静态图 `clip_type=2` 没有这个对象。

## 测试

两套测试覆盖最容易出错的部分，都不需要外网、Python 依赖包或浏览器：

```bash
node --test tests/host-shutdown.test.mjs     # 解析途中关闭应用
python -m unittest discover -s tests -v        # 输出命名、续传、成品保护 + 作品类型判定
```

第一套把 Python 解释器换成 Node，并把插件根目录指向临时目录，于是能观察到解析子进程启动，再验证关闭 Mini App 会在 2 秒预算内把它收掉。
第二、三套用本机 HTTP 服务冒充媒体源，检查输出名带作品 ID、分片用 `Range` 续传、成品不被覆盖；
`tests/test_kind_dispatch.py` 用 `tests/fixtures/` 里的固定样本覆盖 video / images / mixed / unknown 四种判定、
"只取 `url_list` 避开 `download_url_list`"、"实况图有动态段"、"图文不产出 mp4"、"清单列出每条产物"等断言，全部离线运行。

## 测试环境

- MiniMax Code 3.1.24，Windows 11 专业版 10.0.26300（x64）。从本目录安装，经 Agent 打开，页面正常渲染，并实测完成解析与下载。
- Python 3.12.10、Playwright 1.65.2（自带 Chromium）、curl 8.22.0（Windows）、ffprobe 9.1。
- 测试中共下载 7 个作品，体积 1.08 MB 至 36.47 MB，分辨率 1632x2208 至 2880x2160，H.264 与 HEVC 均有，30 与 60 fps 均有；每个文件都通过字节数与 `ffprobe` 校验，并抽帧确认没有抖音水印。
- `node --test tests/host-shutdown.test.mjs` 与 `python tests/test_download_naming.py` 在本机均通过。

## 数据与访问

- **读取的文件**：`miniapp/client/index.html`（页面）与 `miniapp/node/douyin_service.py`（随包附带的命令行脚本），不读取机器上的其他文件。
- **写入的文件**：输出目录下的 `*.mp4` 视频、`*.jpg` / `*.webp` 原图、`*.mp4.part` 与 `*.jpg.part` 分片、`*_manifest.txt` 取件清单；以及短期解析结果（作品 ID、标题、作者、时长、类型、清晰度表、原图清单与播放地址），以 JSON 形式存在宿主私有数据目录 `context.dataDir/sessions/` 下，该目录由宿主管理并随其私有状态一起清理。除此之外不写入任何位置。
- **网络**：`www.douyin.com`（公开作品页，由无头浏览器打开）、`aweme.snssdk.com`（`/aweme/v1/play/?ratio=default` 超高清探测），以及平台自己在响应里返回的抖音媒体 CDN 域名（实测为 `*.douyinvod.com` 与 `*.zjcdn.com`）。不访问其他主机；不读取也不发送任何 Cookie、账号或其他凭据，唯一带标识信息的请求头是媒体 CDN 要求的 `Referer: https://www.douyin.com/`。
- **进程**：Node 入口以 `python` 启动随包的 `douyin_service.py`；该脚本再启动 Playwright 的 Chromium，下载时启动 `curl`，校验时启动 `ffprobe`。所有参数都以数组元素逐个传入，不经过 shell。
- **Agent 轮次**：不运行任何 Agent 轮次。
- **读取的会话**：无。
- **调用的工具与连接器**：无。
- **麦克风、摄像头、通知**：均不使用。
- **宿主导航**：不读取。
- **涉及的文件扩展名**：写入 `.mp4`、`.jpg`、`.webp`、`.txt`；在私有状态目录写入 `.json`。
- **状态**：上面提到的解析缓存，位于 `context.dataDir`。页面只把最后粘贴的链接放在 `sessionStorage` 里，避免刷新丢失，不使用其他浏览器存储。

## 文件结构

```text
.minimax-plugin/plugin.json     插件清单
package.json                    Mini App 声明
miniapp/miniapp.json            负载根目录、Node 入口、页面路由、窗口尺寸
miniapp/client/index.html       /dashboard 上提供的页面
miniapp/node/server.mjs         Node 入口：start(context) -> { dispose }
miniapp/node/douyin_service.py  解析与下载命令行脚本（Python + Playwright + curl）
tests/fixtures/*.json           离线测试样本：video / images / mixed / unknown 四种作品
icon.png                        插件图标
```

## 许可证

[MIT](./LICENSE)
