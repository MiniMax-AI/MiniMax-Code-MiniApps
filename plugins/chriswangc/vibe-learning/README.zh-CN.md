# Vibe Learning

问一句，AI 边讲边画一张图讲给你听。

Vibe Learning 是 MiniMax Code 的一个 Mini App。它完全跑在你自己这台电脑上，用你自己的
MiniMax Code 账号和额度；Mini App 本身不往任何第三方服务发数据。

## 它能做什么

- **首页** — 写一句你想弄懂的东西，它建好一个学习项目。
- **后台查资料** — 第一个回答还在写的时候，AI 同时去查这个题目，起好标题、写好底稿、想出几个
  可以接着问的问题；页面不刷新就换上新标题。
- **学习页** — 每个回答都是一段讲解加一张 AI 自己画的 SVG 图。讲的是有先后的事时，图分几页
  亮出来，每一步的说明就写在图旁边。
- **就着一段问** — 选中一段没看懂的地方，按「问 AI」，回答落在挂在那一段旁边的备注卡片里，还能
  接着追问。
- **复述** — 点回答右上角的复述图标，用自己的话把模型讲一遍，AI 把你讲的画出来、和正确的对比、
  改正；改好的图可以收进首页的「思维模型」。
- **只在本机** — 你的问题、回答和存的资料都在这台电脑的 Mini App 数据目录里。

页面和回答都是中文。

## 怎么装、怎么用

1. 在 MiniMax Code 的 Mini App 列表里安装这个插件。
2. 从插件列表打开它，或者让 Agent 帮你打开 Vibe Learning。
3. 在首页写下想学的东西，按「开始」；学习页会自己开始回答。

回答要等一会儿：AI 想得比较久，页面上会显示计时。

## 移植自 Vibe Learning

这个 Mini App 移植自 Tasihi89 的开源项目 [Vibe Learning](https://github.com/Tasihi89/vibe-learning)
（MIT 协议）。原版是驱动 `claude -p` 的独立 macOS 应用；这一版保留界面、回答格式、画图规矩和
数据格式，只把那一处换成 MiniMax Code 的 Agent（`context.agent.run`）。

原版的 MIT 许可证在
[`miniapp/client/LICENSE-vibe-learning-MIT.txt`](miniapp/client/LICENSE-vibe-learning-MIT.txt)；
页面用到的开源库（`marked`、`DOMPurify`、`KaTeX`）的许可证在
[`miniapp/client/vendor/`](miniapp/client/vendor/)。

## Tested environment

见英文版 README 的 `## Tested environment` 一节。

## Data & access

见英文版 README 的 `## Data & access` 一节。

要点：AI 每要动一次手，宿主就会问一次，页面上出现一张卡片（写着要用的工具、原因、参数）。只有你点
「允许一次」才会放行，点「拒绝」就不放行，没有任何自动批准；15 分钟没人回答就按拒绝算。宿主自己
的全局权限模式如果直接放行，就不会问。
