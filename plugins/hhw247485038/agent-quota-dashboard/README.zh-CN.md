# Agent 额度看板

[English](README.md)

在同一个 Windows 桌面悬浮窗查看 MiniMax Code、Codex、OpenCode 和 OpenDesign 的剩余额度。悬浮窗支持缩放、深灰与纯白配色、背景透明度调整，也可缩成一组额度圆环。完整看板还能查看 MiniMax Code 本机近 30 天的 Agent Token 用量。

![额度看板预览，使用模拟数据](docs/preview.png)

## 安装与使用

1. 将完整目录（包括隐藏的 `.minimax-plugin/`）复制到 `<MiniMax Code 数据目录>/plugins/agent-quota-dashboard/`，默认数据目录是 `%USERPROFILE%\.minimax`。MiniMax Code 3.1.11 起，也可用插件页的 Git 仓库导入功能安装已发布的版本。
2. 打开「Agent 额度看板」，在「数据访问」中勾选「启用读取」。
3. 点「悬浮窗」将看板放到桌面。点「外观」调节配色与透明度。点右下箭头缩成一组圆环，每家只显示最短额度窗口。点任意圆环恢复窗口，拖动任意圆环可移动整组。

OpenCode Go、Go Plus 和 Go Teams 共用同一个额度接口。看板显示接口实际返回的剩余额度和重置时间，套餐名可在 OpenCode Console 的计费页面查看。

## 测试环境

- 目标平台为 Windows，桌面悬浮窗至少需要 MiniMax Code 3.1.2。
- 开发环境的 MiniMax Code 版本为 3.1.21.236。候选包在 Node.js 中验证了运行时和数据访问开关，仍需在桌面端安装验证拖动、停靠、缩放与关闭。

## 数据与权限

「启用读取」默认关闭。开启后，看板可见时会查询订阅额度并每分钟刷新，完整看板也会读取本机用量。关掉开关即停止新的刷新并清空显示，已发出的查询可能在后台完成。

- MiniMax Code 只读本机登录、Agent 信息及 SQLite 中的 Token 用量统计。数据目录解析和具体文件见英文版。账户凭据只用于向 `agent.minimax.cn` 和 `www.minimaxi.com` 查询。Agent 信息与本机用量留在设备上。
- Codex 启动本机 `codex --disable plugins app-server` 查询账号与限额，连接由 Codex 自己管理。
- OpenCode 从现有环境变量、凭据文件或本机 OpenCode 登录记录读取 Key，只发送到 `opencode.ai` 额度接口。
- OpenDesign 从环境变量、凭据文件或本机 `.amr/config.json` 读取控制台 Key，只发送到 `amr-api.open-design.ai`。
- 看板仅把数据访问开关和窗口偏好写入 Mini App 私有目录中的 `widget-settings.json`。Windows 悬浮窗可启动随包附带的 PowerShell 脚本来拖动和裁剪窗口。

看板不读取对话内容、发起 Agent 对话或调用 MCP 工具，也不访问主窗口导航、麦克风、摄像头或系统通知。
