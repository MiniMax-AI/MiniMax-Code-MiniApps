# 显微图比例尺工作台（`microscopy-scale-bar-studio`）

English | [简体中文](README.zh-CN.md)

批量为文件夹里的显微图像叠加**纯白、无文字的比例尺**，导出处理后的副本，并按文件名顺序生成
PowerPoint 演示文稿。

应用会读取每张图的标定元数据（OME-XML 的 `PhysicalSizeX`、`NominalMagnification`、`LensNA`、
`WorkingDistance`，以及 Olympus SIS 标签），由你指定其中**参数正确的一张作为元数据样本**，据此
算出每张图的比例尺长度，并把自身参数与样本不一致的图标出来。原图不会被修改。

![元数据样本面板](docs/screenshot-sample-panel.png)

![图像清单与逐图计算出的比例尺，以及叠加标尺后的预览](docs/screenshot-image-table.png)

*截图使用合成演示图像（`demo_field_01..03.tif`），不含真实显微数据。*

## 安装

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，命名为
`microscopy-scale-bar-studio/`（默认为 `~/.minimax/plugins/microscopy-scale-bar-studio/`，具体位置见
仓库根 README 的安装说明）。重启 MiniMax Code 后，对 Agent 说「打开 显微图比例尺工作台」。

### 运行条件：本机需要 Python 3

图像解码、标定解析、比例尺绘制与 PPTX 组装都在本机 Python 3 进程中完成。应用会在页头显示
解释器与各库版本；找不到 Python 时会给出明确提示。

```bash
pip install pillow tifffile numpy python-pptx
```

- Python 3.8 及以上。
- `pillow` 负责解码与重新编码图像，`tifffile` 读取 Olympus TIFF 页，`numpy` 支撑像素处理，
  `python-pptx` 写出演示文稿。缺少 `python-pptx` 时仍会导出图片，并说明演示文稿已跳过。

Windows 的文件夹选择器使用系统自带的「浏览文件夹」对话框，因此只在 Windows 上出现；文件夹
路径始终可以手动填写。

## 使用

1. **选择图像文件夹** —— 填写绝对路径，或使用系统选择器。
2. **操作授权** —— 分别确认三项：读取本地图像元数据、写入导出目录、创建演示文稿。每一项都同时
   在页面与服务端生效。
3. **指定元数据样本** —— 选出参数正确的那张。面板会列出文件夹里出现了几组不同的像素尺寸，便于
   判断哪一组可信。
4. **设置比例尺** —— 长度（µm，或按 1-2-5 取整）、位置、粗细、边距、输出格式，以及缺失元数据
   时的策略（继承样本参数或要求人工确认）。
5. **核对清单** —— 每张图列出自身 µm/px、实际采用的 µm/px、标尺的 µm 与像素长度，以及状态
   （与样本一致 / 与样本不一致 / 继承样本 / 待人工确认）。点击文件名可预览叠加标尺后的效果。
6. **导出** —— 处理副本与演示文稿写入导出目录。

## 测试环境

- MiniMax Code 3.1.21 on Windows 11（10.0.26200）。本包声明了 `surface.window`，因此需要
  MiniMax Code 3.1.2 及以上。
- Python 3.8.10、Pillow 10.4.0、tifffile 2023.2.28、numpy 1.24.4、python-pptx 1.0.2。
- 该会话完成的客户端验收覆盖：初始空状态、扫描 12 张 Olympus TIFF、指定样本、生成带标尺的
  预览、导出 12 张图片与 13 页演示文稿、未授权时的拒绝路径、刷新后文件夹/授权/逐图决策仍然
  保留，以及服务重启后重新打开页面。控制台无报错，网络日志无失败请求。
- 生成的演示文稿用桌面版 PowerPoint 打开验证：13 页、16:9、每页一张图且按文件名排序、标题
  28pt 加粗居中、页码位于右下角。

## 数据与权限

- **读取的文件：** 用户选择的图像文件夹内的图像像素与元数据（`.tif`、`.tiff`、`.png`、`.jpg`、
  `.jpeg`、`.bmp`）。Node 服务只读取本次扫描由它自己列出的图像，不读取该文件夹以外的任何文件，
  也从不修改原图。
- **写入的文件：** 仅用户选择的导出目录。应用写入新的副本（每张输入对应一个输出；若演示文稿
  内嵌 JPEG 副本则另建 `pptx_jpeg/`）以及 `.pptx`。所有文件都先写入同目录下的临时文件再改名
  落位，中断运行不会留下写了一半的文件。导出目录中同名文件会被本次导出替换，导出目录之外的
  文件一律不动。
- **网络：** 无，不发起任何外部请求。
- **进程：** `python` 运行随包的辅助脚本 `miniapp/node/scalebar_helper.py`（文件夹、图像等路径
  全部写进 JSON 参数文件，不进入命令行）；`powershell` 运行随包的
  `miniapp/node/pick_folder.ps1` 显示 Windows 文件夹选择器；`explorer.exe` 在用户点击时打开
  导出目录。三者都不经过 shell。
- **Agent 轮次：** 无。
- **读取的对话：** 无。
- **调用的工具：** 无。
- **麦克风、摄像头、通知：** 无。
- **读取宿主导航：** 无。
- **状态：** `context.dataDir/state.json`，记录所选文件夹、已授予的授权、扫描结果、样本、逐图
  决策、导出设置与最近一次导出位置，均以「临时文件 + 改名」的方式原子写入。页面同时把同一份
  视图状态保存在浏览器存储中，刷新后清单即可恢复。

## 文件清单

```text
.minimax-plugin/plugin.json    插件清单
package.json                   Mini App 声明
miniapp/miniapp.json           载荷根目录、Node 入口、页面路由
miniapp/client/index.html      页面：扫描、样本、设置、图像清单、导出
miniapp/client/app.js          页面逻辑：状态、计算、请求
miniapp/client/styles.css      页面样式（浅色与深色）
miniapp/node/server.mjs        Node 入口：start(context) -> { dispose }、路由、状态
miniapp/node/scalebar_helper.py  元数据解析、比例尺绘制、演示文稿组装
miniapp/node/pick_folder.ps1   Windows 文件夹选择器
miniapp/node/miniapp-api.ts    运行时上下文的类型声明
icon.png                       插件图标
```

## 许可证

[MIT](./LICENSE)
