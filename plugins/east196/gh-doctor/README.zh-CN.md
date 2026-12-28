# gh 环境检查器（`gh-doctor`）

检查本机的 GitHub CLI（`gh`）是否安装、当前版本以及登录状态。缺什么，页面就给出对应的下一步：
按当前平台给出安装命令，并提供 `gh auth login` 的交互引导——选哪个账户、用哪种认证方式，都由你
自己决定。

你也可以指定一个仓库目录。该目录只有在获得你的授权后才会被读取，而且授权只对这一个路径有效。

English version: [README.md](./README.md)。

## 安装

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，命名为 `gh-doctor/`
（默认为 `~/.minimax/plugins/gh-doctor/`，具体位置见根目录 README 的安装说明）。重启 MiniMax
Code，然后让 Agent 打开「gh 环境检查器」这个 Mini App。

GitHub CLI 是独立的前置条件：从 <https://cli.github.com/> 安装，并确保 `gh` 在 `PATH` 中。如果
没有安装，本应用会如实显示为未安装，并给出安装指引链接。

## 使用

1. 填写要检查的仓库目录（可选）。留空表示只检查本机环境。
2. 授予检查所需的权限，每一项都可以单独撤销：
   - **本机命令执行** —— 允许页面执行只读的 `gh`、`git` 命令。
   - **浏览器登录** —— 允许设备码登录时打开系统默认浏览器。
   - **仓库访问范围** —— 允许页面读取你指定的目录；换目录需要重新授权。
3. 运行检查。每一项单独展示：`gh` 是否安装及路径、当前版本、认证状态；授权目录后还会追加目标
   目录、`origin` 远程地址与仓库信息。
4. 如果尚未登录，按登录指引操作。本应用不会代填密码、不会接收或保存令牌，也不会假定你已经有
   GitHub 账户。

## 测试环境

- MiniMax Code 3.1.30，Windows 11 (x64)。从本目录安装，通过 Agent 打开，页面正常渲染。
- 在该环境下完成的客户端验收：授予并撤销本机命令执行与仓库访问授权；一次检查正确返回安装路径
  （`C:\Program Files\GitHub CLI\gh.exe`）、版本（`2.89.0`）与"尚未登录"状态；对测试仓库读取到
  `origin` 远程地址；未授权目录显示"待授权"；重载页面后授权与上次结果仍然保留。页面控制台与网络
  日志中没有错误。
- 未验证：设备码登录的完整浏览器授权闭环（需要你自己的 GitHub 账户与浏览器确认），以及暗色主题的
  渲染效果。

## 数据与权限

- 读取的文件：本包自己的 `miniapp/client/index.html`；`PATH` 中的 `gh` 可执行文件；以及你授权的
  目录的 Git 配置（通过 `git remote get-url origin` 读取）。
- 写入的文件：只有 `context.dataDir/gh-doctor-state.json`，保存授权决定、上次检查结果和一小段历史
  记录。本应用不写其他任何文件。如果你启动设备码登录，GitHub CLI 会把凭据写入它自己的存储
  （Windows 凭据管理器，或 `~/.config/gh/hosts.yml`）；这是 CLI 自身的行为，本应用既不读取也不
  保留该凭据。
- 网络：本应用自身不建立任何连接。它启动的命令会访问 `api.github.com`（认证状态、仓库信息），在
  设备码登录时访问 `github.com`。
- 启动的进程：`gh --version`、`gh auth status`、
  `gh repo view --json nameWithOwner,url,visibility,defaultBranchRef`、`git remote get-url origin`，
  以及只有你主动发起时才会运行的 `gh auth login --web`。全部以参数数组方式调用，不经过 shell，有
  时间上限，并随本应用一起终止。
- 不运行 Agent 回合，不读取会话，不调用任何工具或 Connector。
- 不使用麦克风、摄像头与系统通知，不读取 Host 导航，不处理文件扩展名。
- 状态存放于 `context.dataDir`（视为不透明路径）。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
miniapp/miniapp.json          运行时负载根目录、Node 入口、页面路由
miniapp/client/index.html     /dashboard 上提供的页面
miniapp/node/server.mjs       Node 入口：start(context) → { dispose }
miniapp/node/gh-service.mjs   检查项、授权处理与登录引导
miniapp/node/miniapp-api.ts   运行时上下文的类型声明
icon.png                      插件图标
catalog.json                  仓库 README 表格所用的目录条目
```

## 许可

[MIT](./LICENSE)
