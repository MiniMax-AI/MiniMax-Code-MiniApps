# 提示词增强器 (`prompt-enhancer`)

把一句话改写成可以直接交给编码助手的完整提示词。

[English](./README.md) | 简体中文

改写模板固定内置在应用里：保持你的语言、不替你作答，把请求展开成范围、交付物、格式和验收标准。
可用模型与推理等级来自 MiniMax Code 自己的运行时配置，每次改写都通过本机 `mcode` CLI 执行，
用的是你已经登录的账号。

界面刻意做得很小：一个输入框、一个模型选择器、一个发送按钮，加一个每次启动都是关闭的开关。
改写完成后输入框里就是改写后的提示词，右上角会出现一个撤销按钮，点一下就把你原来那句放回去。

## 安装

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，命名为
`prompt-enhancer/`（默认是 `~/.minimax/plugins/prompt-enhancer/`，具体位置见根 README 的
Install 一节）。重启 MiniMax Code 后让 Agent "打开提示词增强器"。

`mcode` CLI 随 MiniMax Code 一起安装，必须能被应用进程找到；找不到时页面会提示
"找不到 mcode 命令"，不会静默失败。

## 权限

每次改写都是一个真实的 `mcode exec` 进程，因此沿用 CLI 自己的权限策略。

**默认：命令行不带 `--permission` 参数。** 此时由 CLI 套用它的 `smart` 策略：改写本身不需要工具，
凡是要改动状态的操作，CLI 不会不问就执行。内置的 system 提示词也明确要求代理不使用工具、
不读文件、不查看工作目录。

**可选：勾选「免确认执行」会加上 `--permission off`。** 该策略会自动批准代理想执行的所有动作，
包括写文件和跑命令。`mcode` CLI 的文档说明 `off` 和 `full` 只适用于隔离环境，所以这个开关
每次启动都是关闭的，勾选是你明确的一次操作，且不会被记住。

两种情况下子进程都用 `--cwd` 指向宿主数据目录里的一个临时子目录，不会从你的项目目录启动；
超时或应用被停止时会被结束。

## 测试环境

- MiniMax Code 3.1.20，macOS 15.8.1（arm64），从本目录安装并通过 Agent 打开。
- 客户端验收覆盖：模型清单从运行时配置读出；模型选择器可从模型下钻到推理等级；一次改写完整
  往返（输入原句 → 得到改写提示词 → 撤销恢复原句）；所选推理等级以 `--effort` 传给 CLI。
- 默认权限策略（不带 `--permission` 参数）下也实测过：调用能正常完成并返回改写后的提示词。
- 未验证：Windows；没有配置任何模型的宿主；`mcode` CLI 不在 PATH 上的宿主。

## 数据与权限

- 文件：读取 MiniMax Code 的运行时配置文件 `config.yaml` 来生成模型清单，位置由
  `MAVIS_DATA_DIR`、`MINIMAX_DATA_DIR`、`__MAVIS_PARENT_DATA_DIR` 或 `MCODE_CONFIG_DIR`
  决定，否则是 `~/.minimax/config.yaml`。**该布局不是受支持的 API，可能随版本变化。**
  不读其他文件，也不往宿主给的数据目录之外写任何东西。
- 网络：页面自身不发网络请求；被拉起的 `mcode` CLI 走你自己已登录的 MiniMax Code 账号与服务商。
- 进程：每次改写拉起一次 `mcode` CLI（`mcode exec`）并等待其结束。命令行是 `mcode exec --model
  <model> --system-prompt-file <内置 system 提示词> --input - --cwd <临时目录> --max-steps 2
  --output-format text -o <临时文件>`，选了推理等级时再加 `--effort <level>`，只有勾选了「免确认执行」
  才会再加 `--permission off`。超时或应用被停止时会结束该子进程。它写出的临时文件留在宿主给的数据
  目录里，读取后立即删除。
- Agent 回合：无。读取的会话：无。调用的工具：页面自身不调用；被拉起的 `mcode` 进程可能使用 CLI
  自己的工具，遵循上面写的权限策略。
- 麦克风、相机、通知：无。读取宿主导航：无。
- 状态：输入的文本作为视图状态存在页面 localStorage 里，重载后恢复；不保存其它内容。

## 文件

```text
.minimax-plugin/plugin.json               插件清单
package.json                              Mini App 声明
miniapp/miniapp.json                      运行时载荷根、Node 入口、页面路由
miniapp/client/index.html                 /dashboard 上返回的页面
miniapp/client/styles.css                 页面样式
miniapp/client/app.js                     页面逻辑：模型选择、改写、撤销、权限开关
miniapp/node/server.mjs                   Node 入口：start(context) -> { dispose }
miniapp/node/prompts/system-prompt.md     固定的改写 system 提示词
miniapp/node/prompts/user-prompt-template.md  固定的改写 user 提示词模板
tests/prompts.test.mjs                    提示词替换与命令行参数的单测
icon.png                                  插件图标
```

## 许可证

[MIT](./LICENSE)
