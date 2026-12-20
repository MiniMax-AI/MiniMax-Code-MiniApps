# 抖音原视频提取（`douyin-extractor`）

粘贴抖音分享链接，列出平台实际提供的全部清晰度，并下载最高画质的无水印原视频。

不需要账号、不需要 Cookie、不需要登录：应用用 Playwright 驱动的无头 Chromium 打开公开作品页，
拦截网页播放器本来就会收到的带签名 `aweme/detail` 响应，直接从中读取播放地址。

[English](README.md)

## 功能

- 支持短链（`https://v.douyin.com/xxxx/`）、完整作品地址，或整段分享文案。
- 自动展开短链、提取作品 ID，读取作品元信息（标题、作者、时长、原始尺寸）。
- 列出平台提供的全部清晰度，按**真实像素尺寸**排序，而不是按平台自己的档位名——档位名经常与实际文件不一致。
- 额外探测 `ratio=default` 超高清流，并把它排在第一位。
- 用可断点续传的 `curl` 下载所选清晰度，随后比对 `Content-Length` 字节数，并用 `ffprobe` 读取视频流，两项都通过才报告完成。
- 列出输出目录里已有的 MP4 文件，方便查看之前下载的结果。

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
2. 结果卡片显示作品信息与每一档清晰度，第一行就是最高的一档；可以用单选按钮换其他档位。
3. 点 **下载所选清晰度**。进度条显示传输进度，完成后按钮下方给出完整路径，文件列表也会刷新。

## 视频保存到哪里

默认写入 `<你的用户主目录>/Downloads/douyin-extractor/`。需要改位置时设置环境变量：

```powershell
$env:DOUYIN_DOWNLOAD_DIR = 'D:\Videos\douyin'
```

页面无法指定任意输出路径：目录在 Node 进程内固定，页面不会变成一个通用文件写入器。

每个文件命名为 `<标题>_<作品ID>_<档位>.mp4`。作品 ID 让同名作品彼此分开，任何一次下载都不会覆盖另一个作品。传输先写 `<文件名>.mp4.part` 分片，字节数与 MP4 头都校验通过后才改名转正，因此半个文件不会以"已完成"的姿态出现。`.part` 分片会在下次尝试时续传，且只可能属于同一作品的同一档位。已完成的成品保持原样：再请求一次只会回报已有文件，不会重复下载。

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

## 测试

两套测试覆盖最容易出错的部分，都不需要外网、Python 依赖包或浏览器：

```bash
node --test tests/host-shutdown.test.mjs     # 解析途中关闭应用
python tests/test_download_naming.py -v       # 输出命名、续传、成品保护
```

第一套把 Python 解释器换成 Node，并把插件根目录指向临时目录，于是能观察到解析子进程启动，再验证关闭 Mini App 会在 2 秒预算内把它收掉。第二套用本机 HTTP 服务冒充媒体源，检查输出名带作品 ID、分片用 `Range` 续传、成品不被覆盖。

## 测试环境

- MiniMax Code 3.1.24，Windows 11 专业版 10.0.26300（x64）。从本目录安装，经 Agent 打开，页面正常渲染，并实测完成解析与下载。
- Python 3.12.10、Playwright 1.65.2（自带 Chromium）、curl 8.22.0（Windows）、ffprobe 9.1。
- 测试中共下载 7 个作品，体积 1.08 MB 至 36.47 MB，分辨率 1632x2208 至 2880x2160，H.264 与 HEVC 均有，30 与 60 fps 均有；每个文件都通过字节数与 `ffprobe` 校验，并抽帧确认没有抖音水印。
- `node --test tests/host-shutdown.test.mjs` 与 `python tests/test_download_naming.py` 在本机均通过。

## 数据与访问

- **读取的文件**：`miniapp/client/index.html`（页面）与 `miniapp/node/douyin_service.py`（随包附带的命令行脚本），不读取机器上的其他文件。
- **写入的文件**：输出目录下的 `*.mp4` 视频；传输过程中校验通过后才改名转正的 `*.mp4.part` 分片；以及短期解析结果（作品 ID、标题、作者、时长、清晰度表与播放地址），以 JSON 形式存在宿主私有数据目录 `context.dataDir/sessions/` 下，该目录由宿主管理并随其私有状态一起清理。除此之外不写入任何位置。
- **网络**：`www.douyin.com`（公开作品页，由无头浏览器打开）、`aweme.snssdk.com`（`/aweme/v1/play/?ratio=default` 超高清探测），以及平台自己在响应里返回的抖音媒体 CDN 域名（实测为 `*.douyinvod.com` 与 `*.zjcdn.com`）。不访问其他主机；不读取也不发送任何 Cookie、账号或其他凭据，唯一带标识信息的请求头是媒体 CDN 要求的 `Referer: https://www.douyin.com/`。
- **进程**：Node 入口以 `python` 启动随包的 `douyin_service.py`；该脚本再启动 Playwright 的 Chromium，下载时启动 `curl`，校验时启动 `ffprobe`。所有参数都以数组元素逐个传入，不经过 shell。
- **Agent 轮次**：不运行任何 Agent 轮次。
- **读取的会话**：无。
- **调用的工具与连接器**：无。
- **麦克风、摄像头、通知**：均不使用。
- **宿主导航**：不读取。
- **涉及的文件扩展名**：写入 `.mp4`；在私有状态目录写入 `.json`。
- **状态**：上面提到的解析缓存，位于 `context.dataDir`。页面只把最后粘贴的链接放在 `sessionStorage` 里，避免刷新丢失，不使用其他浏览器存储。

## 文件结构

```text
.minimax-plugin/plugin.json     插件清单
package.json                    Mini App 声明
miniapp/miniapp.json            负载根目录、Node 入口、页面路由、窗口尺寸
miniapp/client/index.html       /dashboard 上提供的页面
miniapp/node/server.mjs         Node 入口：start(context) -> { dispose }
miniapp/node/douyin_service.py  解析与下载命令行脚本（Python + Playwright + curl）
icon.png                        插件图标
```

## 许可证

[MIT](./LICENSE)
