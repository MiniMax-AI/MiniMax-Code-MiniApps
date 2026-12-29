# 小柴生图（`xiaochai-studio`）

[English](README.md) | 简体中文

用小柴生图 API 的密钥生成图片和视频。Mini App 会加载带价格的实时模型目录；支持文生图、带最多 4 张参考图的改图、按所选模型支持的时长/画幅/清晰度提交异步视频任务，并可跟踪每个任务、把完成的结果下载到本机，提供带预览、下载、再次使用和删除的本地记录。

## 安装

把本目录（包含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录下的 `xiaochai-studio/`（默认 `~/.minimax/plugins/xiaochai-studio/`），或从本地目录安装。重启 MiniMax Code 后打开 **小柴生图**，或让 Agent 帮你打开。`miniapp/miniapp.json` 使用了 `surface.window`，因此需要 MiniMax Code 3.1.2 或更高版本。

## 配置与使用

1. 在 <https://rainbowchaii.com/open/> 登录并创建 API Key（`sk-xc-…`）。账户需要有余额；图片按张、视频按秒计费，失败的任务会自动退款。
2. 打开 Mini App，点击 **配置 API Key**（或 **API 设置**），粘贴密钥并点 **保存并验证**。密钥会先通过余额接口校验，再保存到本机。
3. 在 **图片** 页签选择模型、填写提示词，可设置尺寸、数量并添加最多 4 张参考图后生成；在 **视频** 页签选择模型后，时长、画幅和清晰度会按该模型的目录信息联动。**记录** 页签列出所有任务，可预览、下载、再次使用、复制提示词和删除。
4. 表单草稿会保存在 Mini App 的数据目录中，重新打开页面时自动恢复。

## 测试环境

- MiniMax Code 3.1.30，Windows 11（10.0.26200，x64），内置浏览器视口 873×777，深色系统主题，宿主 Node v24.21.0。
- 宿主校验：安装包 `publish` 成功，`inspect` 显示运行时 `running`，`open` 正常显示页面。
- 客户端验收：页面结构和语义地标正常渲染；Node 服务从线上目录加载到 92 个图片模型和 142 个视频模型；视频页签可切换，时长/画幅/清晰度选项随所选模型变化；保存无效密钥时正确返回服务商的 401 提示且不会落盘；没有配置密钥时点生成会打开 API 设置弹窗；提示词草稿刷新页面后仍能恢复；未出现横向溢出，检查期间无控制台报错。
- 未验证：保存有效密钥并显示账户余额；真实生图、改图、生视频、扣费与结果下载（编写时没有可用的已充值密钥）。界面目前只支持参考图，不支持参考视频和参考音频。

## 数据与访问权限

- 权限：未声明任何权限（省略 `permissions`）。不发起 Agent 轮次，不读取会话，不调用工具或 Connector，不使用麦克风、摄像头、系统通知，不读取宿主导航状态，不注册文件处理器。
- 文件：Node 服务从包内读取自己的 `miniapp/client/index.html`、`styles.css` 和 `app.js`；只在宿主提供的 `dataDir` 内读写：`credentials.json`（API Key）、`tasks.json`（任务记录、提示词与参数）、`draft.json`（表单草稿）、`models-cache.json`（公开模型目录缓存，10 分钟有效期）和 `outputs/`（下载的结果图片与视频，文件名分别为 `<任务ID>-N.<扩展名>` 和 `<任务ID>.<扩展名>`）。删除记录时会同时删除对应结果文件。不读取宿主文件。
- 网络：Node 服务只向 `api-hk.rainbowchaii.com` 发起 HTTPS 请求——`GET /api/canvas/v1/models`、`GET /api/canvas/open-api/balance`、`POST /api/canvas/v1/images/generations`、`POST /api/canvas/v1/images/edits`、`GET /api/canvas/v1/images/{id}`、`POST /api/canvas/v1/videos`、`GET /api/canvas/v1/videos/{id}`——并从这些响应返回的地址下载结果媒体。页面本身只请求同源的 `/api/*` 和 `/assets/*`；设置弹窗里到 `rainbowchaii.com` 的链接只有点击时才会打开。
- 进程：不启动任何子进程。
- 凭据与状态：API Key 以明文保存在 `dataDir` 下的 `credentials.json`（本机磁盘），只会作为 `Bearer` 令牌发送给 `api-hk.rainbowchaii.com`，保存后不再返回给页面，也不会写入日志；页面只拿到末 4 位提示。浏览器 `localStorage` 只保存当前页签名称。全部持久状态都在 `dataDir` 内。页面打开且存在进行中的任务时，页面每 4 秒向 Node 服务查询一次，Node 服务对每个任务最多每 8 秒查询一次服务商。待完成任务在重启后会按任务编号恢复跟踪；图片任务最多跟踪 20 分钟，视频任务最多跟踪 45 分钟。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
miniapp/miniapp.json          负载根目录、Node 入口、页面路由、窗口默认值
miniapp/client/index.html     由 /studio 提供的页面结构
miniapp/client/styles.css     样式（通过 prefers-color-scheme 支持明暗主题）
miniapp/client/app.js         页面逻辑
miniapp/node/server.mjs       Node 入口：start(context) -> { dispose }，API 路由与持久化
miniapp/node/miniapp-api.ts   运行时上下文的类型声明，运行时不加载
catalog.json                  社区仓库使用的双语目录元数据
icon.png                      插件图标
LICENSE                       MIT 许可证
```

## 许可证

[MIT](./LICENSE)
