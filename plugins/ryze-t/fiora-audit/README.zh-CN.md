# Fiora 代码审计

[English](README.md) | 简体中文

Fiora 是一个本地运行、证据优先的静态安全审计 Mini App。它结合确定性规则扫描、项目画像、模型辅助判定、语义探索、独立对抗复核、组合检查、影响面复核和 AI 自动标注，并把发现追溯到源码位置。审计结果只保存在 Mini App 的 Host 数据目录，不修改被审计仓库。

## 安装与使用

通过 MiniMax Code 的 Mini App 安装流程安装本包，然后用示例查询“打开 Fiora 代码审计”打开，或从已安装 Mini App 列表选择 **Fiora 代码审计**。

1. 输入本机仓库的绝对路径。
2. 选择模型，或保持默认的当前会话模型。
3. 点击“开始审计”。首次审计会请求授权运行 Host Agent，选择允许/始终允许后继续。
4. 查看进度或结果视图；已完成的审计支持 Markdown/JSON 导出和删除，审计记录支持搜索与分页。

Mini App 不会修改被审计仓库。Mini App 内部无需额外配置；运行时需要 MiniMax Code 已有可用模型/Provider，并提供本机仓库路径。它需要支持 Agent 运行的 MiniMax Code；无需在 Mini App 内配置 API Key、Connector、安装 npm 依赖或执行构建。

## 测试环境

- 要求 MiniMax Code 3.1.20 或更高版本（在 `miniapp/miniapp.json` 的 `engines.mcode` 中声明）。
- 本地打包校验使用 macOS arm64 和 Node.js 26.7.0。隔离 payload 测试会把声明的 `miniapp/` 运行资产复制到干净的临时包和空数据目录，启动 Node 服务，并用 stub Agent 走通页面、审计列表、扫描器、暂停/恢复和导出路径。
- 浏览器检查覆盖审计记录列表（含搜索与分页）、详情进度/结果渲染和阶段条布局。本次打包校验没有运行真实模型驱动的完整审计。

## 数据与访问

- **读取文件：** 只读用户输入的仓库路径下的本地源码；Mini App 会展示每个 Agent 的 `permission.requested` 权限请求，只有用户选择后才回复 `allowOnce` 或 `deny`；Mini App 本身不修改被审计仓库。
- **写入文件：** 审计账本、经验条目、playbook、进化日志和导出文件写入 Host 提供的 `dataDir`，状态采用原子写；`miniapp/node/vendor/` 是只读运行时依赖。
- **网络：** Mini App Node 运行时不发起外部 HTTP 请求；模型调用通过 MiniMax Code Host Agent 及其已配置的模型/Provider 完成。
- **子进程：** 不创建子进程。
- **Agent 调用：** 项目画像、AI 判定、语义探索、对抗复核、组合检查、影响面复核和 AI 自动标注会调用 Host Agent（`context.agent`）；包声明 `permissions.agent: ["run"]`，首次运行需要用户授权。
- **读取对话：** 不读取任何会话内容。
- **调用工具：** Host Agent 的文件读取/搜索/列表工具，以及 Agent 通过用户可见权限提示请求的其他工具；不会自动批准任何工具请求。
- **麦克风 / 摄像头 / 通知：** 未使用。
- **Host 导航：** 不读取。
- **状态存储：** 保存在 Host 提供的 `dataDir` 下（`audits/`、`lessons.json`、`auto-playbooks.json`、`playbooks.json`、`evolution-log.json`）。

## 文件

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
miniapp/miniapp.json          payload 根、Node 入口、页面路由和权限
miniapp/client/index.html     提供 /dashboard 的页面
miniapp/node/server.mjs       Node 入口：start(context) -> { dispose }
miniapp/node/                 扫描、审计编排、报告和进化模块及内置运行时依赖
icon.png                      插件图标
README.md                     英文说明
README.zh-CN.md               中文说明
catalog.json                  社区目录元数据
LICENSE                       MIT 许可
```

内置运行时依赖的第三方许可与声明保留在 `miniapp/node/vendor/` 下。

## 许可证

[MIT](./LICENSE)
