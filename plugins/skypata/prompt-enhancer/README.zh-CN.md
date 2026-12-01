# 提示词增强器 (`prompt-enhancer`)

把一句话改写成可以直接交给编码助手的完整提示词。

[English](./README.md) | 简体中文

改写模板固定内置在应用里：保持你的语言、不替你作答，把请求展开成范围、交付物、格式和验收标准。
可用模型与推理等级来自 MiniMax Code 自己的运行时配置，每次改写都通过本机 `mcode` CLI 执行，
用的是你已经登录的账号。

界面刻意做得很小：一个输入框、一个模型选择器、一个发送按钮。改写完成后输入框里就是改写后的
提示词，右上角会出现一个撤销按钮，点一下就把你原来那句放回去。

## 安装

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，命名为
`prompt-enhancer/`（默认是 `~/.minimax/plugins/prompt-enhancer/`，具体位置见根 README 的
Install 一节）。重启 MiniMax Code 后让 Agent "打开提示词增强器"。

`mcode` CLI 随 MiniMax Code 一起安装，必须能被应用进程找到；找不到时页面会提示
"找不到 mcode 命令"，不会静默失败。

## 测试环境

- MiniMax Code 3.1.20，macOS 15.8.1（arm64），从本目录安装并通过 Agent 打开。
- 客户端验收覆盖：模型清单从运行时配置读出；模型选择器可从模型下钻到推理等级；一次改写完整
  往返（输入原句 → 得到改写提示词 → 撤销恢复原句）；所选推理等级以 `--effort` 传给 CLI。
- 未验证：Windows；没有配置任何模型的宿主；`mcode` CLI 不在 PATH 上的宿主。

## 数据与权限

- 文件：读取 MiniMax Code 的运行时配置文件 `config.yaml` 来生成模型清单，位置由
  `MAVIS_DATA_DIR`、`MINIMAX_DATA_DIR`、`__MAVIS_PARENT_DATA_DIR` 或 `MCODE_CONFIG_DIR`
  决定，否则是 `~/.minimax/config.yaml`。**该布局不是受支持的 API，可能随版本变化。**
  不读其他文件，也不往宿主给的数据目录之外写任何东西。
- 网络：页面自身不发网络请求；被拉起的 `mcode` CLI 走你自己已登录的 MiniMax Code 账号与服务商。
- 进程：每次改写拉起一次 `mcode` CLI（`mcode exec`）并等待其结束；超时或应用被停止时会结束
  该子进程。它写出的临时文件留在宿主给的数据目录里，读取后立即删除。
- Agent 回合：无。读取的会话：无。调用的工具：无。
- 麦克风、相机、通知：无。读取宿主导航：无。
- 状态：输入的文本作为视图状态存在页面 localStorage 里，重载后恢复；不保存其它内容。

## 文件

```text
.minimax-plugin/plugin.json               插件清单
package.json                              Mini App 声明
miniapp/miniapp.json                      运行时载荷根、Node 入口、页面路由
miniapp/client/index.html                 /dashboard 上返回的页面
miniapp/client/styles.css                 页面样式
miniapp/client/app.js                     页面逻辑：模型选择、改写、撤销
miniapp/node/server.mjs                   Node 入口：start(context) -> { dispose }
miniapp/node/prompts/system-prompt.md     固定的改写 system 提示词
miniapp/node/prompts/user-prompt-template.md  固定的改写 user 提示词模板
icon.png                                  插件图标
```

## 许可证

[MIT](./LICENSE)
