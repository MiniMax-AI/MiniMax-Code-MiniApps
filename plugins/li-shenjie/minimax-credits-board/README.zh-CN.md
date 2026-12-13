# 积分到期看板（`minimax-credits-board`）

在一个看板上显示你的 MiniMax Code 积分：当前余额、每一笔积分的到期时间，以及今天的签到状态。

[English](README.md)

## 显示内容

- **三张概览卡**：剩余积分、累计发放与已消耗，以及下一笔还有余额的积分还剩几天到期。
- **临期提醒**：当有积分在 7 天内到期时给出提示。
- **签到周期**：第 1 到第 7 天，每天对应积分和领取状态，今天高亮。
- **每一笔积分的表格**：发放时间、到期时间、剩余天数（带进度条）以及未消耗的余额。可按「全部」「7 天内到期」「30 天内到期」筛选，也可按到期时间或剩余积分排序。
- 右上角刷新按钮，页面可见时每分钟自动刷新一次。

每次刷新都会实时读取积分，所以看板始终跟随当前余额，而不是显示一份固定快照。若某次刷新失败，看板会继续显示上一次成功读取的结果，并在状态行里说明。

## 安装

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，命名为
`minimax-credits-board/`（默认是 `~/.minimax/plugins/minimax-credits-board/`，具体位置见仓库根
README 的 Install 小节）。重启 MiniMax Code 后，让 Agent 打开「积分到期看板」即可。

本机必须已登录 MiniMax Code：看板读取的是本机已登录账号的积分，未登录时不会显示任何数据。

## 测试环境

- MiniMax Code 3.1.24，Windows 11（x64）。从本目录安装，发布到 Host，在文件面板中打开，页面成功渲染真实账号数据。
- 客户端验收覆盖：页面加载到真实账号数据（29 笔积分及其到期时间），「7 天内到期」筛选把表格收敛到仍有余额的批次，控制台没有 error 或 warning。
- 未验证：macOS 与 Linux、国际站（`agent.minimax.io`）、没有签到历史的账号，以及本机登录令牌过期后的行为。

## 数据与访问

- **读取的文件**：`<用户主目录>/.minimax/auth/prod/<region>/mcode-public/auth.json`，即 MiniMax Code
  的登录状态，用于取得请求所需的访问令牌。看板在 `auth/prod` 目录下查找该文件，并用其中的 region
  目录名选择对应的 API 主机。Host 没有提供读取该文件的正式 API，因此这里依赖未公开的磁盘布局：若
  后续客户端版本改变该路径，看板会提示你重新登录，而不会显示错误的数字。令牌只存在于 Node 进程内，
  不会传到页面、不会写进日志、也不会出现在错误信息里。
- **写入的文件**：只有 `context.dataDir/credits-snapshot.json`，保存最近一次成功读取的结果，先写临时文件再改名落盘。机器上不写其他任何文件。
- **网络请求**：`https://agent.minimax.cn/minimax-cloud/api/v1/credit/details` 与
  `https://agent.minimax.cn/minimax-cloud/api/v1/signin/status`（国际站为 `https://agent.minimax.io/...`），
  都是你自己 MiniMax Code 账号的只读接口，不访问其他主机。
- **启动的进程**：无。
- **Agent 运行**：无，看板不会要求 Agent 做任何事。
- **读取的对话**：无。
- **调用的工具与 Connector**：无。
- **麦克风、摄像头、系统通知**：均未使用。
- **读取 Host 导航状态**：未使用。
- **处理的文件扩展名**：无。
- **状态存放**：最近一次读取结果存放在 `context.dataDir`（见上）。页面只在浏览器存储中保留你选择的筛选与排序方式。
- **声明的权限**：无。看板不需要 Agent、session、tool、device、Host 或 Connector 授权。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
catalog.json                  用于生成根 README 表格的目录条目
miniapp/miniapp.json          运行时负载根、Node 入口、页面路由
miniapp/client/index.html     /dashboard 上提供的页面
miniapp/node/server.mjs       Node 入口：start(context) -> { dispose }
icon.png                      插件图标
```

## 许可证

[MIT](./LICENSE)
