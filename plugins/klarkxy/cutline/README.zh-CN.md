# Cutline for MiniMax Code

[English](README.md)

在 MiniMax Code 里剪视频，也可以把剪辑交给聊天中的 Agent。

Cutline 把素材库、时间线、字幕、动效、调色、音频和导出放进同一个 Mini App。你可以自己动手，也可以让 Agent 按你的要求修改时间线，并随时接管继续编辑。

![Cutline 中文编辑器：素材库、画面预览、检查器和多轨时间线](docs/editor-zh-CN.png)

Cutline 是基于 [FableCut](https://github.com/ronak-create/FableCut) 的社区改编版，由社区独立维护；它不是 FableCut 官方发行版，也未获上游背书。

## 安装与打开

1. 将完整的 `cutline` 目录作为本地 Plugin 安装到 MiniMax Code，保留隐藏的 `.minimax-plugin` 目录。
2. 从 Mini App 入口打开 Cutline，或让 Agent 打开。Host 会管理服务。
3. 媒体分析、音频处理和视频编码需要单独安装 `ffmpeg`、`ffprobe`，加入系统 PATH 后重启应用。

Cutline 0.4.0 使用新版宿主接口和权限格式，要求 **MiniMax Code 3.1.20** 或更高版本。旧版客户端请先升级。界面默认跟随宿主语言，也可以在 **设置 → 外观 → 语言** 中手动选择英文或简体中文。

### 打开文件与语音转录

在 MiniMax Code 打开支持的文件时选择 Cutline。音视频会导入当前工程的素材箱，UTF-8 编码的 SRT 和 WebVTT 字幕会放到当前时间线上，导入前请确认工程。

如需离线转录，将 `whisper-cli`（whisper.cpp）和 `ffmpeg` 加入 PATH，把环境变量 `CUTLINE_WHISPER_MODEL` 设为本机兼容模型文件的绝对路径，然后重启 MiniMax Code。在时间线上选中已导入的音视频片段，打开转录面板，选好语种后开始转录。期间保持编辑器打开。校对带时间戳的文字后，即可生成字幕或按词句剪辑。模型由环境变量指定。已有字幕也可以直接导入，编辑后导出为 SRT 或 WebVTT。

## 从素材到成片

1. **导入素材。** 添加视频、音频或图片，原件保持原样。
2. **组织时间线。** 拖放、剪切、修整片段，叠加标题、图片、形状和音频。
3. **完善效果。** 添加字幕、转场和动效，调整颜色与声音。
4. **检查并导出。** 播放预览，选择预设或自定义设置，渲染成片。

也可以直接对 Agent 说：

- “把这段视频剪成 30 秒，去掉停顿，加上中文字幕。”
- “给三位嘉宾加上简洁的姓名条。”
- “把音乐压低一点，导出竖屏版和高清母版。”

手动编辑和 Agent 编辑使用同一个工程，你可以随时接管。

### 使用 SoundCraft 混音

![音频工作区中的视频监视器、音轨和总线推子、主输出表与效果器](docs/audio-workspace.png)

打开「音频」工作区，在音轨、编组总线或主输出上选择 **FX**，加入 SoundCraft 压缩器、房间混响或限制器。单个片段的效果在检查器里调整。点击参数旁的菱形可以写入关键帧，关闭效果可以对比处理前后的声音并保留参数。所有修改都保存在当前序列中。

试听前先重置主输出表，读数从重置时开始累计。需要精确复查某一段时，让 Agent 渲染该区间，再读取 `cutline_audit` 的 `audio.soundcraftLoudness`。Agent 可以查看混音参数、按修订号修改单个效果并回读。期间如果有人改动工程，Agent 需要重新读取最新修订。

Cutline 将 [SoundCraft DSP 0.21.0](https://github.com/storytold/soundcraft/tree/v0.21.0/crates/dsp) 编译为本地 WebAssembly，试听和离线混音共用同一套处理器。限制器控制采样峰值，在 48 kHz 下引入 71 个采样帧的延迟。交付时请单独核对真峰值，导出区间内为混响尾音留出时间。[构建说明](tools/soundcraft/README.md) 列出了嵌入模块和许可。本次集成范围限于音频处理和测量，桌面工作站、原生插件宿主和独立 SoundCraft 工程未嵌入。无需额外安装、联网或授权。

### 给 Agent 指一个位置

在片段、轨道空白处、时间标尺、标记或项目素材上点右键，选 **发送到对话**。MiniMax Code 弹出确认后，会在对话输入框里加一段简短引用：片段与素材 id、轨道、时间线秒数和帧号、当前序列与合成、工程修订号。接着写上要改什么，再按发送即可。片段引用还带着你右键的那个时间点，所以“从这里切开”“这个时间点的字幕”都能落在你指的位置。引用文字先进入草稿，发送前可以随意修改。

## 选择导出方式

![Cutline 中文导出面板：范围、预设、视频和音频设置](docs/export-zh-CN.png)

| 方式 | 适合场景 | 使用要点 |
| --- | --- | --- |
| **编辑器内导出** | 查看进度、批量输出 | 渲染期间保持 Mini App 打开 |
| **Agent 独立导出** | 关闭面板后渲染、固定快照交付 | Agent 管理后台任务，每个任务产出一个文件 |

独立导出需要本机 Chrome 或 Edge，并使用任务创建时的工程快照。后续修改请通过新任务渲染。成片通过完整解码检查后交付；确认结果即可清理任务目录释放空间。

## 使用边界

- 图片、视频、语音和音乐可先用其他工具生成，再导入 Cutline。
- 可以让 Agent 找节拍、剪集锦、生成竖屏副本或按时间范围拆成短片。导出前先检查各个序列。常用步骤可保存为工作流。
- 工程服务由多个会话共享，协作编辑前先确认当前工程；插件不会读取聊天内容或其他会话。
- 长片和高分辨率渲染建议先分段试导出。

## 在对话里审片

可以直接说“看看播放头前后两秒”“把每个切点前后的画面拼成一张图”“只听两条人声”或“比较上个保存版本，只看改动区域”。读取选区和播放头需要打开编辑器。页面正在保存或多个窗口无法区分时，可指定时间或片段 ID。

- `cutline_inspect` 查询工程概览、时间区间、相邻镜头、字幕、素材引用、对白和批注。旧工程的普通文字轨会标为疑似字幕。确认后可给 `fablecut_captions` 同时传入 `export` 和 `legacyTracks`，直接导出字幕，原工程保持不变。
- `cutline_preview` 在独立本地浏览器中渲染临时快照，返回单帧、带时间码的联系表、MP4 或 WAV。可临时筛选轨道、隐藏字幕或调整试听电平。静帧开启 `vision` 后还会估计人物区域和文字遮挡。具体人物和动作请结合图片判断。
- `cutline_audit` 提供技术检查结果、需复核的时间点和扫描范围。长片或密集工程按 `next` 继续。源轨混音为估算，传入当前修订的 `previewJob` 可以测量实际预览混音和真实峰值。语音检查使用已有转录。
- `cutline_review` 对比工程版本，记录问题、角色、创作意图和验收状态。批注有独立的修订号，按受影响的音画区间复核后再沿用上次结论。

## Tested environment

- Cutline 0.4.0 延续 MiniMax Code 3.1.20 的最低版本要求。在 Windows 11、Node.js 26.10、无头 Chromium 和 FFmpeg 8 环境下，已验证手动添加效果后由 MCP 接手修改、实时测量、关键帧自动化、压缩后的 WAV 预览和处理器加载失败后的恢复。新版音频工作区尚未在已安装的宿主和 macOS 中实测。

- Cutline 0.3.0 要求 MiniMax Code 3.1.20 或更高版本。已在 Windows 11、Node.js 26.10、FFmpeg 8 环境下运行本地服务器，用 Whisper tiny 实测英文语音转录。
- Chromium 通过模拟文件接口打开合成视频，经本地 Whisper 转录生成两条字幕，独立渲染器导出 640×360 的 H.264/AAC 文件，FFmpeg 全片解码通过。
- 已在 Windows 11 的 MiniMax Code 内安装并打开旧工程，工程文件保持一致。通过宿主 MCP 实测选区、版本对比、合成联系表、3 秒 MP4 预览、单轨 WAV 和渲染响度。宿主缺少 ProgramFiles 变量时，渲染器会检查 Windows 标准浏览器安装目录。原生文件打开、系统通知、窗口恢复、macOS 及持续高分辨率负载仍待验证。

在仓库根目录运行 `npm test --prefix plugins/klarkxy/cutline` 执行插件测试，运行 `npm run check` 执行仓库校验。

## Data & access

- **状态：** 工程、媒体副本、版本、缓存和导出文件保存在 Host 提供的私有数据目录；导出任务副本保留至手动清理。
- **文件：** 本地路径按 MiniMax Code 进程的文件权限访问，可以指向私有数据目录之外。`fablecut_frame` 会就地读取提供的绝对路径、`/media/…` 或 `/library/…` 来源；`fablecut_import_media` 和 `fablecut_analyze_reference` 会将提供路径中的支持素材复制到受管目录，原件保持原样。`fablecut_import_project` 会读取用户提供文件夹中的 `project.json` 与引用素材，并将资源复制到本安装的数据区。工程与导出结果写入私有数据目录。
- **打开文件。** `files.subscribe` 接收 `.mp4`、`.mov`、`.webm`、`.mkv`、`.wav`、`.mp3`、`.m4a`、`.srt` 和 `.vtt`。音视频通过 `fablecut_import_media` 导入，字幕直接读取 UTF-8 文本，最大 2 MiB。`fablecut_captions` 还可读取指定绝对路径的字幕文件。文件入口仅用于导入，不提供通用文件管理。
- **网络与进程。** 编辑器和 MCP 使用宿主分配的本机地址。HTTPS 导入访问用户提供的主机及经过验证的重定向目标。独立导出由 Agent 管理 Node 和 Chrome 或 Edge，阻止外部网络请求。媒体处理调用 `ffmpeg`、`ffprobe`。可选的 `whisper-cli` 读取指定本地模型，仅转录已导入媒体。临时 WAV 和 JSON 在 `context.dataDir` 下生成并清理，转录结果和保存的工作流保留在该目录。转录全程在本机完成，无需 CDN 或远程服务。
- **审片数据。** 可见编辑器按需回传播放头、选区 ID 和合成路径，查询状态仅保存在内存中。`context.dataDir` 下的 `review-<projectId>` 保存批注历史，`previews/<jobId>` 保存预览和任务状态。预览会启动本机 Node 子进程及 Chrome 或 Edge，并使用已有 FFmpeg 工具。Electron 宿主需要能从 PATH 找到独立 Node。Windows 下若预览未能及时停止，Cutline 会用 `taskkill.exe` 结束自己启动的预览进程及其子进程。批注存储要求文件系统支持硬链接。完成的预览保留供复核，诊断解码结果使用有上限的内存缓存。
- **对话与工具。** Agent 可以从对话调用 32 个 MCP 工具。插件不主动发起 Agent 回合，不读取会话或宿主导航，也不调用 Connector 或宿主工具。**发送到对话** 通过 `host.composer.append` 将确认的引用加入草稿。内容可含工程名、片段名、素材文件名、轨道名、ID、时间、标记名和标题首行，由你决定何时发送。
- **窗口与设备。** `host.ui.subscribe` 接收主题和语言。偏好保存在浏览器本地存储中。编辑器隐藏时按工程和序列将播放头位置、缩放比例写入会话存储，供重新加载时恢复。插件仅申请 `device.notifications`。编辑器在后台完成导出或转录时可以发出系统通知，点击可聚焦窗口。需要时可在插件设置中开启通知。插件不使用麦克风和摄像头。

## 上游与维护

原始版权和 MIT 许可保留在 [LICENSE](LICENSE)。[upstream.json](upstream.json) 记录来源与版本，[PATCHES.md](PATCHES.md) 说明维护流程，[Skill](skills/cutline/SKILL.md) 及参考文档说明 Agent 工作方式。
