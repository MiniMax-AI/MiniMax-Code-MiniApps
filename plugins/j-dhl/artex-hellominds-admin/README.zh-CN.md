# Artex (`artex-hellominds-admin`)

Artex 是一个面向你自己部署的 [HelloMinds](https://www.hellominds.ai/) 平台的管理台：它通过
operator 通道或公开的 Builder API 读取平台状态、管理单个 Mind、与 Mind 对话，并内置一个离线
的逆向样本分析工作台。

[English](./README.md)

## 安装

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，命名为
`artex-hellominds-admin/`（默认 `~/.minimax/plugins/artex-hellominds-admin/`），重启 MiniMax Code
后对 Agent 说 "打开 Artex"。

## 配置

Artex 需要一个凭据才能访问平台。在应用的**设置**页里配置：

- **Builder API key** —— 粘贴 HelloMinds builder 控制台签发的 Builder API Key。密钥保存在
  Host 托管的数据目录中，不会出现在页面里，以 `X-Api-Key` 发送。
- **operator 通道** —— 如果你自建了 HelloMinds 部署，填写它的 base URL（默认
  `http://127.0.0.1:3099`）以及部署自身环境文件的路径，该文件需包含
  `HELLOMINDS_OPERATOR_KEY`。密钥在运行时读取，以 `x-operator-key` 发送，同样不会出现在页面里。
- **模式** —— `auto`（默认）优先使用 operator 通道，没有配置时回退到 Builder API Key；
  `operator` 与 `builder` 可固定其中一种。

仪表盘、总览路由和 Raw API 控制台需要 operator 通道；其余功能两种通道都可用。

## 功能

- **仪表盘** —— 平台计数（Mind、技能、应用、工具、圈层、会话）、积分总量、物种分布、最常装备的
  技能与应用，以及部署自身的系统状态。
- **Mind** —— 按名称、物种、状态、启用状态检索与筛选；打开一个 Mind 查看档案、认知余额与用量、
  已装备的技能/应用/工具、边、权限、支付、圈层与会话，并进行管理：发放、设置或扣减积分，启用或
  停用，重命名，装载或卸载技能与应用，加入圈层。
- **对话** —— 与 Mind 建立会话并收发消息，回复由 Mind 自身生成。
- **样本** —— 离线分析：十六进制/Base64 解码、香农熵、文件签名识别、字节直方图、可打印字符串与
  启发式标记。样本可以保存，也可以把证据与样本作为结构化评审请求发给 Mind，并要求它给出
  CONFIRMED / LIKELY / UNVERIFIED 的结论标注。
- **圈层与审计** —— Mind 所属的圈层，以及每次 owner 级写入的审计记录。
- **Raw API** —— 调用当前通道暴露的任意路由；路径被限制在通道前缀内，请求由 Node 服务发起而
  不是浏览器。

## 已测试环境

- MiniMax Code 3.1.29，macOS 27.2（arm64）。以本地 Mini App 包安装，通过 Agent 打开，页面正常
  渲染。
- 客户端验收覆盖：仪表盘渲染实时平台计数与物种分布；点击一行 Mind 打开详情（余额、用量、已装备
  项目）；建立会话并发送消息；离线分析十六进制样本并给出熵、文件签名、字节直方图与可打印字符串；
  保存样本后刷新页面仍然存在，删除后回到空状态；Raw API 调用返回 HTTP 200。检查了浅色与深色主题，
  页面没有控制台错误。
- 未验证：Windows 与 Linux 客户端；除自建部署以外的其他平台（Builder API 回退路径只在请求层面
  验证）；两个客户端同时写入同一份样本列表。

## 数据与访问

- 文件：读取自身的 `miniapp/client/*` 文件；在 Host 托管的运行时数据目录（`context.dataDir`）写入
  `settings.json` 与 `cases.json`。该位置由 MiniMax Code 管理，对插件不透明。写入是原子的（先写
  临时文件再改名），权限 0600，因为设置文件可能保存 Builder API Key。另会读取用户在设置中指定的
  环境文件（须包含 `HELLOMINDS_OPERATOR_KEY`），该路径由用户提供，并依赖部署未公开的文件布局。
- 网络：页面只与自身 Node 服务通信（Host 分配的回环端口）。Node 服务访问设置里配置的平台 base
  URL——自建部署（默认 `http://127.0.0.1:3099`），或使用 Builder API Key 时的公开 HelloMinds
  Builder API 主机。
- 进程：无。
- Agent 运行：无。读取会话：无。调用工具：无。连接器：无。
- 麦克风、摄像头、通知：未使用。Host 导航读取：未使用。处理的文件扩展名：无。
- 状态：设置与样本存放在 Host 托管的数据目录。页面仅在浏览器会话存储中保留当前视图与选中的
  Mind，并在页面隐藏时保存。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
catalog.json                  目录条目（英文与中文）
miniapp/miniapp.json          负载根目录、Node 入口、页面路由
miniapp/client/index.html     /dashboard 上提供的页面骨架
miniapp/client/app.js         单页客户端
miniapp/client/styles.css     客户端样式，浅色与深色主题
miniapp/node/server.mjs       Node 服务：页面、JSON API、Raw 控制台
miniapp/node/minds-api.mjs    两种通道的平台客户端
miniapp/node/store.mjs        数据目录中的设置与样本持久化
miniapp/node/analyze.mjs      离线样本分析
```

## 许可证

MIT，见 [LICENSE](./LICENSE)。
