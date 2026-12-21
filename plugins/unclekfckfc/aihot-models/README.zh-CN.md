# AIHOT 全球模型版（`aihot-models`）

一个看 AI 大模型动态的看板，数据来自 [AIHOT](https://aihot.news) 的公开接口：收录全球与国产大模型的发布、升级与能力变化。页面提供计数表、搜索框、地区与事件类型筛选和条目列表；右上角「刷新」按需拉取最新快照，并存进 Mini App 自己的数据目录。

English README: [README.md](./README.md)

## 安装与打开

把本目录（含隐藏的 `.minimax-plugin/` 文件夹）复制到 MiniMax Code 的插件目录下，命名为 `aihot-models/`（默认 `~/.minimax/plugins/aihot-models/`），重启 MiniMax Code 后让 Agent 打开「AIHOT 全球模型版」；或在 MiniMax Code 里用 `miniapp` 工具发布并打开。

## 展示内容

来自 AIHOT「模型」分类（`ai-models`，中文，`lang=zh`）的两块：

- **精选 · 近 7 天**：近 7 天精选条目，带 AIHOT 评分与推荐理由。
- **全部动态 · 近 24 小时**：近 24 小时的全部条目。

每张卡片带原文与「AIHOT 阅读页」链接（仅 `http`/`https` 可点），并有两个关键词线索标签：

- **地区**：全球 / 国产 / 两者都有 / 未判定 —— 看标题和来源名里的厂商关键词。
- **事件类型**：发布 / 升级 / 能力变化 / 其他 —— 看标题里的动词关键词。

两个标签都是线索，不是逐条核验过的结论；没命中任何关键词的标为「未判定」。

## Tested environment

- MiniMax Code 3.1.27.254，Windows 11（x64）。
- 从工作区包发布并在内置浏览器打开：首次加载 28 条；搜索 `Gemini` 得 8 条；按「国产」筛选得 7 条；空结果提示与「清除筛选」可用；点「刷新」返回「数据没变」（`POST /api/refresh` 200）；重载后仍保留快照。控制台无报错，页面请求均成功。
- 最低客户端：本包没有声明 `docs/package-contract.md`「Minimum client version」表里的任何字段（没有 `permissions`、`engines.mcode`、`surface.window`、`fileHandlers`、`agents` 或旧版 `*Access`），因此按该表没有高于基础 Mini App 支持的最低版本要求；只在 MiniMax Code 3.1.27.254 上实测过。

## Data & access

- 网络：Node 服务只向 `https://aihot.news/api/v1/items` 发 GET 请求（`category=ai-models`、`lang=zh`，带 `User-Agent: aihot-api/2.0.0` 和 `Accept: application/json`）；不访问其它主机。页面只调用自己的服务（`/api/data`、`/api/refresh`）。
- 文件：读取自己的 `miniapp/client/index.html`；读写 `context.dataDir` 下的 `snapshot.json`（先写同目录临时文件再改名）。
- 子进程：无。
- Agent 轮次、读取的会话、调用的工具与 Connector：无。
- 麦克风、摄像头、通知、读取 Host 导航、处理的文件扩展名：无。
- 状态：条目快照（`fetchedAt` 加 AIHOT 原始条目）存在 `context.dataDir/snapshot.json`；页面的筛选与搜索偏好存在 `localStorage` 的 `aihot-models.view.v1`。
- 凭据或令牌：不使用、不保存。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明（mcode.miniApp）
miniapp/miniapp.json          载荷根目录、Node 入口、页面路由
miniapp/client/index.html     页面（HTML、CSS 与客户端脚本都内联在 / ）
miniapp/node/server.mjs       Node 入口：start(context) → { dispose }
catalog.json                  仓库目录条目（en、zh-CN）
icon.png                      插件图标
```

## 许可

[MIT](./LICENSE)
