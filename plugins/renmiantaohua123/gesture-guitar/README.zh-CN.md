# 手势吉他（`gesture-guitar`）

对着摄像头用手势弹吉他：左手姿势决定音高，右手拨动触发拨弦，内置曲目跟弹并实时判定。手部追踪、
手部模型和音频合成都 在本机完成，断网可用，画面不会离开你的电脑。

[English](README.md)

## 安装

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录下，命名为
`gesture-guitar/`（默认是 `~/.minimax/plugins/gesture-guitar/`；具体位置见仓库根目录 README 的
安装说明）。重启 MiniMax Code，然后让 Agent "打开手势吉他"。

## 使用

1. 在画面上方选择输入来源：**摄像头**、**视频文件**（拖入或选择一段录好的视频）、或**演示**
   （只用键盘：数字键 `1`–`7` 选音，`空格` 拨弦）。
2. 点**开始演奏**。摄像头模式下，页面在这一刻才开启摄像头并显示实时画面。点**停止**结束并释放摄像头。
3. 左手决定音高：伸出 1–5 根手指 = Do/Re/Mi/Fa/Sol，拇指和小拇指张开（食指、中指收起）= La，五指全闭 = Si。
4. 右手：单指拨动触发一次拨弦。右侧面板可切换音高来源、拨弦范围、触发手、拨弦手势、音量、余音时长和左右手对调。
5. 曲目：选曲目和速度后点**播放**。应用会演奏旋律并显示带歌词的简谱，你跟着弹，应用统计命中和连击。
   关掉**引导音**就是自己弹，应用只判对错。

音色为 Karplus-Strong 实时物理建模合成，不使用采样素材。

## Tested environment

- 最低客户端版本：MiniMax Code 3.1.9。`miniapp/miniapp.json` 声明了
  `deviceAccess: ["camera"]`（3.1.9）和 `surface.window`（3.1.2），更早的客户端会拒绝安装。
- 已在 MiniMax Code 3.1.24-preview.5852（内部预览构建；macOS 26.6.2，arm64）上验证：从已安装的包
  通过宿主打开。
  - 页面正常渲染，随包的手部模型加载成功（GPU delegate）。
  - 演示模式：按 `3` 选中 Mi（E4），按 `空格` 触发了一次拨弦。
  - 曲目模式：《小星星》正常播放（92 BPM，56 个音）并能干净停止。
  - 控制台无报错；共 10 个网络请求，全部指向宿主的本机回环端口，没有外部请求。
- 本次未验证：摄像头手势追踪（需要真实摄像头和用户授权）、视频文件模式、实际出声效果、
  公开版 3.1.x 构建、Windows。

## Data & access

- 摄像头：摄像头模式只在你点**开始演奏**后调用 `navigator.mediaDevices.getUserMedia({ video })`。
  画面只在页面内由随包的手部模型处理，不录制、不存储、不外发。点**停止**会结束所有轨道。
- 麦克风：不使用（`audio: false`）。
- 系统通知：不使用。
- 文件：Node 入口只读取自身 payload 里的 `miniapp/client`。视频文件模式下，页面通过 object URL 读取
  你选择或拖入的本地视频，不上传、不写回。不写任何文件。
- 网络：无。手部模型、WASM、曲目数据和合成全部随包内置，可离线运行。
- Agent 任务、会话读取、工具调用、读取当前页面：均无。manifest 只声明 `deviceAccess: ["camera"]`。
- 进程：不拉起任何子进程。
- 状态：仅内存（音频引擎和页面状态），不持久化。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
miniapp/miniapp.json          payload 根、Node 入口、页面路由、设备权限
miniapp/client/               页面：手势追踪、映射、音频合成、曲目
miniapp/client/vendor/        MediaPipe Tasks Vision 运行时、WASM 和手部模型
miniapp/node/server.mjs       Node 入口：start(context) -> { dispose }，伺服页面 payload
miniapp/node/miniapp-api.ts   运行时上下文的类型声明；运行时不加载
icon.png                      插件图标
catalog.json                  双语目录条目
```

## 第三方

`miniapp/client/vendor/` 下打包了 MediaPipe Tasks Vision（Apache-2.0），详见
[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## 许可

[MIT](./LICENSE)
