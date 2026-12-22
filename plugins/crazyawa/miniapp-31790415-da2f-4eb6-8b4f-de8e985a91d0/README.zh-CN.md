# Java 复盘本（`miniapp-31790415-da2f-4eb6-8b4f-de8e985a91d0`）

[English](./README.md)

粘贴带编号的 Java 学习内容（问题、代码片段、概念清单），应用按编号整理成条目；每条给出简明解释、
示例代码和易错点，并标记「已掌握 / 需复习」，方便连续复盘。

- 编号：`①②③④`、`（1）`、`1.`、`1、` 都能识别；代码块里的数字不会被当成新条目。
- 内置讲解库：匿名内部类、引用数据类型与 `String`、接口继承与依赖、向上转型与多态、
  `ArrayList` 扩容、双大括号初始化，离线即时出讲解。
- Agent 生成：其余条目点「AI 讲解」，由本机 MiniMax Code Agent 生成同样三段内容并保存。
- 复盘：输入 `④` 可直接定位该条；「开始复盘」按「需复习 → 未标记 → 已掌握」逐条过，讲解默认隐藏。
- 存储：全部在本机，不连外部账号，不发网络请求。

## 安装

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，目录名为
`miniapp-31790415-da2f-4eb6-8b4f-de8e985a91d0/`（默认 `~/.minimax/plugins/<plugin-id>/`，详见仓库根
README 的 Install 一节）。重启 MiniMax Code 后让 Agent「打开 Java 复盘本」。

## 使用

1. 在「导入内容」粘贴带编号的内容，点「解析并导入」；重复导入同编号会更新而不是重复建条。
2. 在「指定复习条目」输入如 `④`，点「定位」。
3. 点「开始复盘」：讲解默认隐藏，点「显示讲解」对照，再标记「已掌握 / 需复习」并翻到下一条。

## Tested environment

- MiniMax Code 3.1.24，Windows 11（build 10.0.26300，x64）；由工作区包发布后在应用内 Browser 打开。
- 页面实测：`①②③④` 与 `1.` 编号解析（含代码块内数字不误判）、导入与重复导入、定位 `④`、
  复盘浮层（显隐讲解、标记、翻页）、状态筛选、搜索空状态、浅色与深色主题、刷新后数据仍在。
- 实测了一次真实 Agent 生成：内置库未覆盖的条目由本机 Agent 生成三段式讲解并保存。
- 包声明了 `permissions` 与 `engines.mcode >= 3.1.20`，需要 MiniMax Code 3.1.20 或更高版本。
- 未验证：Agent 停在问卷（questionnaire）时的续答路径，以及用户在插件设置里关掉「Agent 运行」后的拒绝路径。

## Data & access

- 文件：启动时读取自身的 `miniapp/client/`；在 Host 提供的 `context.dataDir` 写入一个 JSON
  文档（`state.json`，写入时先写临时文件再改名）；解析失败的文件改名为
  `state.corrupt-<时间戳>.json` 保留，不会静默覆盖。
- 网络：无。页面与 Node 服务只走 Host 分配的 loopback 端口。
- 进程：无。
- Agent 调用：声明 `permissions.agent: ["run"]`，每次点「AI 讲解」发起一次
  `context.agent.run`；提示词要求不使用工具；若停在问卷，页面渲染后用 `context.agent.answer` 续答。
- 读取会话：无。调用工具与 Connector：无。麦克风、相机、通知：未使用。Host 导航读取：未使用。
  处理文件扩展名：无。
- 状态：条目、标记与讲解存在 `context.dataDir/state.json`；筛选、搜索、主题、展开状态等视图偏好
  存在页面 local storage。

## License

[MIT](./LICENSE)
