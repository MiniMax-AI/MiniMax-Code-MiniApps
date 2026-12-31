# 透明画板（Transparent Drawing Board）

一个透明画布：可以浮在 MiniMax Code 页面或整个桌面之上，用鼠标随手画画，后面的界面依然可见。歪扭的手绘线可以修成直线、平滑曲线或保留折角的折线；能把当前页面和笔画合并保存成笔记图；还可以把草稿交给 H3 图像模型生成成图。

[English](README.md)

## 功能

- **随手绘图**：钢笔、橡皮、直线、箭头、矩形、椭圆；8 个预设颜色 + 自定义颜色；线宽 1–24；撤销/重做、清空。笔画和偏好自动保存，下次打开自动恢复。
- **矫正模式**：手绘线自动修成直线、平滑曲线，或保留头发这类折角的折线；交叉处自动修剪线头。
- **叠加到桌面**：把画布弹成无边框、透明、置顶的窗口铺在桌面上，在任意软件界面之上画；支持置顶/取消置顶、铺满屏幕、透明切换、收起回侧栏。
- **存笔记图**：在 Windows 的叠加窗口模式下，「存笔记图」会截取窗口后面的屏幕画面，再把当前笔画叠上去，合成一张 PNG 笔记图。
- **H3 生图**：把草稿提交给 H3 图像模型，内置 5 种风格（日系赛璐璐、黑白漫画、水彩手绘、厚涂插画、精修线稿），还能自己补充提示词；生成结果即时展示并保留本地图库。

## 安装

把整个文件夹（包括隐藏目录 `.minimax-plugin/`、`package.json`、`icon.png` 和 `miniapp/`）复制到 MiniMax Code 的插件目录，目录名为 `miniapp-075b444c-654b-4995-b7ae-30a8d8130f46/`（默认是 `~/.minimax/plugins/`）。重启 MiniMax Code 后在 Mini App 列表里打开，或让 Agent 打开「透明画板」。

## Tested environment

- MiniMax Code 3.1.31，Windows 11（x64）。
- 已从本包安装并在 `/dashboard` 打开验证：各绘图工具、矫正模式（直线修直、曲线平滑、保留折角的折线）、叠加窗口下的笔记图保存（2240×1260 PNG，屏幕与笔画合成）、H3 生图全流程（上传草稿、生成、保存并显示在图库）。
- 未在 macOS 和 Linux 上测试。存笔记图功能仅支持 Windows（使用 PowerShell 截屏）；其他功能跨平台。

## Data & access

- **读取的文件**：自身的 `miniapp/client/` 文件；`context.dataDir` 下的 `drawing.json` 与已生成图片；H3 生图时还会读取本机 MiniMax Code 安装目录中的文件：在 `MCODE_DATA_HOME`（默认 `~/.minimax`）下查找 `bin/mcode-tools-cn.cmd` 或 `bin/mcode-tools-global.cmd`（直接在 `bin/` 或其下一级子目录里），从中解析 `MCODE_AUTH_BROKER_ENDPOINT` 与 `MCODE_AUTH_BROKER_CAPABILITY_FILE`，读取 capability 文件，并连接本机 auth-broker 命名管道租用访问令牌。这些 Host 文件没有受支持的公开 API，读取依赖未公开的内部布局，布局变化后可能失效。
- **写入的文件**：只写入 `context.dataDir`：`drawing.json`（笔画与偏好）、`ai/`（临时草稿输入，上传后删除）、`generated/gen-*`（生成图）、`exports/`（导出的 PNG 与笔记图）、`captures/`（临时截屏，读取后删除）以及 `capture-screen.ps1`（启动时写出的截屏脚本）。
- **网络**：`https://agent.minimax.cn/minimax-cloud/api/v1/connectors/tools/call`（matrix 图像工具：`matrix_upload_temp_url`、`matrix_generate_image`、`get_asset_url`）；草稿 PNG 上传到该接口返回的签名上传地址（`upload_host`），成图从返回的资源地址下载。不访问其他主机。
- **进程**：Windows 上点击「存笔记图」时会启动 `powershell.exe`，参数为 `-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File <dataDir>/capture-screen.ps1` 截取屏幕区域。参数以数组传递；几何参数通过环境变量传入，不进入命令行。
- **Agent 轮次**：无。**读取会话**：无。**通过权限调用的 MCP / Connector 工具**：无（生图由本应用 Node 进程用租到的令牌直接调用 HTTP 接口）。**麦克风 / 摄像头 / 通知**：无。**Host 导航读取**：无。
- **状态**：存在 `context.dataDir` 的 `drawing.json`。
- **权限**：`miniapp/miniapp.json` 声明了 `engines.mcode: ">=3.1.20"`，没有声明 `permissions` 条目；页面用 `window.miniapp.window` 移动、缩放、置顶自己的窗口，以及弹出为独立窗口。

## License

[MIT](./LICENSE)
