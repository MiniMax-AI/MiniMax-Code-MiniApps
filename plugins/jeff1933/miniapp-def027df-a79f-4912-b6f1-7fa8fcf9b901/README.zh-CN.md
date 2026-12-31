# 2FA 验证器（`miniapp-def027df-a79f-4912-b6f1-7fa8fcf9b901`）

[English](README.md) | 简体中文

本机运行的 TOTP 两步验证器，适用于 GitHub 等网站的 2FA 登录。输入 Base32 密钥或粘贴
`otpauth://` 链接后，页面会显示当前 6 位验证码、剩余有效时间和复制按钮。验证码由只依赖标准库的
Python 后端计算；生成的账户可以保存在本机，下次打开直接查看。

## 运行要求

- MiniMax Code 3.1.20 或更高版本（包内声明了 `engines.mcode`，并通过
  `window.miniapp.host.ui` 跟随宿主主题）。
- 同一台电脑上装有 Python 3。Node 入口会在常见安装位置
  （`%LOCALAPPDATA%\Programs\Python`、`%ProgramFiles%\Python`、`C:\Python3xx`、
  `C:\Users\*\AppData\Local\Programs\Python`）和 `PATH`（`py -3`、`python`、`python3`）
  中查找 Python 3。只使用 Python 标准库，无需安装任何第三方包。

## 安装

把本目录（包括隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，目录名为
`miniapp-def027df-a79f-4912-b6f1-7fa8fcf9b901/`（默认是 `~/.minimax/plugins/miniapp-def027df-a79f-4912-b6f1-7fa8fcf9b901/`），重启 MiniMax Code 后让 Agent 打开
“2FA 验证器”；也可以通过插件 ZIP 安装。

## 使用

1. 在 GitHub 的 **Settings → Password and authentication → Two-factor authentication** 中复制
   **Setup key**（Base32 字符串），或粘贴从二维码识别出的 `otpauth://totp/...` 链接。
2. 粘贴到输入框，点击 **生成验证码**。
3. 读取 6 位验证码（可点击 **复制验证码**），回填到 GitHub。
4. 时间步结束时验证码会自动刷新（GitHub 为 30 秒）。
5. 点击 **保存到本机** 可把账户保存在这台电脑；“已保存的账户”里可以随时查看，删除需要两步确认。

## 已验证环境

- MiniMax Code 3.1.26，Windows 11 x64（OS 内部版本 10.0.26300），按用户安装了 Python 3.12.10。
  本包要求 MiniMax Code 3.1.20 或更高版本。
- 已发布并在内置浏览器中打开，深色主题渲染正常，控制台无报错、无失败请求。
- 页面实测：手动 Base32 密钥与 `otpauth://` 链接输入；空输入、非法字符、过短密钥的校验提示；
  生成的验证码与独立 Python TOTP 计算交叉核对一致；Python 端通过 SHA1/SHA256/SHA512 的
  RFC 6238 测试向量；复制提示；保存账户；刷新后账户仍在；刷新后自动恢复所选账户；两步确认删除；
  30 秒边界自动刷新；Ctrl+Enter 生成与清空。
- 未在界面中验证：浅色主题外观（测试时宿主为深色主题）。

## 数据与访问

- 文件：读取自身的 `miniapp/client/` 与 `miniapp/node/` 文件；在 Mini App 私有目录
  `dataDir` 中读写 `accounts.json`（已保存账户，含 Base32 密钥）。不读写其他文件。
- 网络：无外部网络请求。Node 入口只通过 `127.0.0.1` 上的随机端口和随机令牌调用 Python 子进程。
- 进程：启动一个 Python 子进程（`python -B -u miniapp/node/totp_service.py`）计算 TOTP，
  `dispose()` 时终止。
- Agent 回合：无。读取会话：无。调用工具或 Connector：无。
- 麦克风、摄像头、系统通知：无。读取宿主导航：无。处理的文件扩展名：无。
- 状态：已保存账户（名称、密钥、位数、周期、算法、issuer、account、时间戳）保存在
  `context.dataDir` 下的 `accounts.json`；浏览器 `localStorage` 只保存所选账户 id 作为视图偏好。
- 页面 API：可用时调用 `window.miniapp.host.ui.getState()` 与 `host.ui.subscribe()` 跟随宿主主题，
  不调用其他 `window.miniapp` 能力。

## 文件说明

```text
.minimax-plugin/plugin.json    插件清单
package.json                   Mini App 声明
miniapp/miniapp.json           payload 根、Node 入口、页面路由、engines 约束
miniapp/client/index.html      /totp 页面
miniapp/client/styles.css      主题变量与布局样式
miniapp/client/app.js          页面逻辑：输入、倒计时、复制、已保存账户
miniapp/node/server.mjs        Node 入口：HTTP 服务、账户存储、Python 代理
miniapp/node/totp_service.py   本地 Python HTTP 服务（仅标准库）
miniapp/node/totp_core.py      RFC 6238 TOTP 与 otpauth:// 解析（仅标准库）
icon.png                       插件图标
catalog.json                   目录元数据
README.md / README.zh-CN.md    文档
LICENSE                        MIT 许可证
```

## 许可证

[MIT](./LICENSE)
