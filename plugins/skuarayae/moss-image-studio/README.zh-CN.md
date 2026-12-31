# MOSS-Image 轻应用

[English](README.md) | 简体中文

一个在本机运行的 **MOSS-Image**（OpenMOSS 13.5B）文生图 Mini App。它在 Node 服务里把 ComfyUI 官方的“MOSS-Image：文本生图”工作流提交给本机 ComfyUI，左侧填提示词和参数，右侧查看结果，生成记录与表单草稿都留在本机。

## 功能

- **提示词 / 反向提示词**：提示词最多 2000 字，反向提示词最多 600 字（默认 `nsfw, worst quality, bad anatomy, watermark, jpeg artifact`）。
- **画面比例与尺寸**：8 种比例（1:1 到 21:9），0.5 / 1.0 / 1.5 百万像素。
- **提示词润色**：默认开启，先由本地 Qwen 3.5 文本编码器把提示词扩写成详细的英文描述（约多花 20–30 秒）；关闭后直接把提示词交给模型。
- **步数与种子**：采样步数 4–50（默认 25）；种子可留空随机。
- **单任务**：任务排队/生成中，或 ComfyUI 正在执行其它任务时，“生成图片”按钮禁用并显示已用时。
- **结果与历史**：“最近生成”保留历史，点击切换查看；“沿用这组参数”把该次结果的参数回填表单。
- **连接状态**：右上角显示本机生成服务是否已连接，可点“重新检测”；未连接时禁用生成按钮并提示先在 Kano 中启动 ComfyUI。

## 运行前提

本 Mini App 不安装模型或服务，需要同一台电脑上已有一个运行中的 **ComfyUI**，并放好 **MOSS-Image** 文件：

- ComfyUI 监听 `http://127.0.0.1:8188`（ComfyUI 默认端口；地址写在 Node 服务里，应用内没有设置项可改）。
- 来自魔搭 `Comfy-Org/MOSS-Image` 的三个文件：
  - `models/diffusion_models/moss_image_sft_int8_convrot.safetensors`
  - `models/text_encoders/qwen3.5_9b_w4a8_gptq.safetensors`
  - `models/vae/flux2-vae_small.safetensors`

工作流模板来自 ComfyUI 官方“MOSS-Image：文本生图”模板的 API 格式提示词。

## 安装与打开

把整个目录（含隐藏的 `.minimax-plugin` 目录）复制到 MiniMax Code 数据目录下的 `plugins` 目录（默认 `~/.minimax/plugins/`），Windows 为 `C:\Users\<用户名>\.minimax\plugins\moss-image-studio`。重启 MiniMax Code 或启用该插件后，在插件列表中打开 Mini App **MOSS-Image 轻应用**。请先启动 ComfyUI（例如在 Kano 中启动测试时使用的 ComfyUI 整合包）；若标题栏仍显示未连接，点一下“重新检测”。

## 测试环境

- **MiniMax Code**：3.1.31，Windows 11（x64，10.0.26300）。
- **服务**：Kano 托管的 ComfyUI 0.50.0，`http://127.0.0.1:8188`（Python 3.13.5，PyTorch 2.14.1 CUDA 13.0），NVIDIA GeForce RTX 5070 12 GB；模型文件为上述 int8 / w4a8 版本。
- **已在真实 Mini App 页面中验证**：默认开启提示词润色的端到端文生图（25.5 秒，1024×1024，25 步）；生成中按钮禁用并显示已用时；刷新后结果、历史、表单草稿仍在（应用运行时重启后也保留）；空提示词被表单校验拦截且不会提交任务；“沿用这组参数”回填正确；浅色与深色主题均可读；浏览器控制台 0 错误、网络请求 0 失败。
- **未验证**：生成服务未连接时的界面分支（需停止 ComfyUI，未实机演练）；窄视口（<860px 单列布局）未单独截图。
- 不使用 Agent 回合、会话读取、工具调用、Connector 或设备权限。

## 数据与访问

- **保存的状态**：任务记录 `jobs.json` 与进行中标记 `active.json` 原子写入 Host 提供的插件数据目录；浏览器 `localStorage` 只保存表单草稿和当前选中的结果 id。
- **读取的文件**：Node 服务通过 ComfyUI 的 `/api/view` 取回生成的图片给页面显示；不写用户文件。
- **网络**：Node 服务只访问本机 ComfyUI `http://127.0.0.1:8188`（`/api/system_stats`、`/api/queue`、`/api/prompt`、`/api/history/<id>`、`/api/view`）；页面只通过同源相对路径访问自己的 Node 服务；不访问其他主机。
- **启动子进程**：无。
- **Agent 回合 / 读取会话 / 调用工具**：无。
- **麦克风、摄像头、通知**：未使用。
- **读取 Host 导航**：未使用。
- **处理的文件扩展名**：无。
- **`miniapp/miniapp.json` 声明的权限**：无。

## 已知限制

- 仅支持固定 MOSS-Image 模板的文生图（不含图生图、LoRA 选择、批量队列、删除历史）。
- 依赖同机 8188 端口的 ComfyUI，应用不会管理或启动 ComfyUI。
- 图片由 ComfyUI 保存在它自己的输出目录，本应用只负责列出和展示。

## 许可证

MIT，见 [LICENSE](LICENSE)。
