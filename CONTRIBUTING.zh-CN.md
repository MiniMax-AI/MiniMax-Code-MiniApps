# 贡献 MiniApp

[English](CONTRIBUTING.md) | 简体中文

欢迎分享你为 MiniMax Code 制作的小工具、游戏和其他有趣作品。

1. Fork 本仓库，在 `plugins/<你的 GitHub username>/<plugin-id>/` 下放入完整插件包。用户名目录统一使用小写。
2. 从 `examples/hello-miniapp/` 复制开始。保留 `.minimax-plugin/` 隐藏目录、`package.json`、`miniapp/` 和运行所需资源。插件应能独立复制使用，不依赖仓库里的其他目录。具体规则见 `docs/package-contract.md`、`docs/runtime.md`、`docs/client.md`、`docs/agent.md`、`docs/tool.md` 和 `docs/security.md`（英文）。
3. 添加简短的英文 `README.md`，可另附 `README.zh-CN.md` 并互相链接。说明用途、安装与使用方式、已验证的客户端版本和系统，以及需要的配置、文件访问、网络请求、会运行的 Agent 任务、会读取的会话、会调用的工具，是否使用麦克风、摄像头或系统通知，打开哪些文件扩展名，以及是否读取你当前所在的 MiniMax Code 页面。欢迎附上截图或 GIF。`miniapp/miniapp.json`（`permissions`）中只声明代码实际用到的权限；代码调用了未声明的能力时，`npm run check` 会报出来。如果用到了需要较新客户端的能力（如 `permissions`、`fileHandlers`、`surface.window` 或 `engines.mcode` 下限），请在 `## Tested environment` 中写明不低于最低要求的 MiniMax Code 版本（见 `docs/package-contract.md` 的 “Minimum client version”）。
4. 添加你有权使用的 `LICENSE`，保留第三方代码和素材要求的署名。
5. 在插件目录内填写双语 [`catalog.json`](docs/catalog.md)，不改根目录 README 中的生成表格。运行 `npm run check`（需要 Node.js 22 或更高版本）直到没有错误，再提交 Pull Request。

插件目录名应与 `.minimax-plugin/plugin.json` 的 `name` 一致。**插件 ID 在整个仓库中唯一**，因为安装到客户端时不保留作者目录。重名时可加上作者前缀。

提交可直接运行的文件；如果需要构建，附上源码和构建说明。不要提交 `node_modules/`、密钥、真实会话记录、个人数据或运行缓存。截图和示例请使用合成数据或充分脱敏的数据。

提交前在 MiniMax Code 中手动安装、打开并检查主要功能，在 PR 中写明测试环境和结果；未验证的部分如实说明。如果 PR 描述是 AI 写的，请自己写开头一到三句，测试结果和未验证的部分保持可见，其余内容放进 `<details><summary>…</summary> … </details>` 折叠起来；`</summary>` 后要空一行，否则里面的 Markdown 不会渲染。更新已有作品时，保留插件 ID，并按改动更新版本与使用说明。

使用 AI 编码助手时，它会自动读取 `AGENTS.md`；`docs/` 里是同一套规则的人类可读版本。
