# Agent 额度看板

[English](README.md)

在同一个 Windows 桌面悬浮窗查看 MiniMax M Plan、Codex、OpenCode 和 OpenDesign 的剩余额度。悬浮窗支持缩放、深灰与纯白配色、背景透明度调整，也可缩成一组额度圆环。完整看板还能查看 MiniMax Code 本机近 30 天的 Agent Token 用量。

![额度看板预览，使用模拟数据](docs/preview.png)

## 安装与使用

1. 将完整目录（包括隐藏的 `.minimax-plugin/`）复制到 `<MiniMax Code 数据目录>/plugins/agent-quota-dashboard/`，默认数据目录是 `%USERPROFILE%\.minimax`。MiniMax Code 3.1.11 起，也可用插件页的 Git 仓库导入功能安装已发布的版本。
2. 打开「Agent 额度看板」，在「数据访问」中勾选「启用读取」。
3. 点「悬浮窗」将看板放到桌面。点「外观」调节配色与透明度。点右下箭头缩成一组圆环，每家只显示最短额度窗口。点任意圆环恢复窗口，拖动任意圆环可移动整组。

OpenCode Go、Go Plus 和 Go Teams 共用同一个额度接口。看板显示接口实际返回的剩余额度和重置时间，套餐名可在 OpenCode Console 的计费页面查看。

### 授权 MiniMax M Plan

1. 在 M Plan 套餐详情获取要查询的账号的订阅 Key。[中国站](https://platform.minimax.cn/console/plan) · [国际站](https://platform.minimax.io/console/plan)
2. 在看板的本地凭据文件 `%USERPROFILE%\.minimax-quota\credentials.json` 的 JSON 对象中加入以下字段。也可以用环境变量 `MINIMAX_QUOTA_CREDENTIALS` 指定本地文件。请将凭据文件留在本机，放在插件目录和代码仓库之外。

   ```json
   {
     "minimaxMPlan": "<你的订阅 Key>",
     "minimaxMPlanRegion": "cn"
   }
   ```

   中国站的 Key 填 `cn`，国际站的 Key 填 `global`。省略站点字段时使用中国站。
3. 打开看板的「数据访问 → 启用读取」。M Plan 卡片显示该订阅 Key 对应账号的额度。只撤销 M Plan 授权时，从凭据文件删除 `minimaxMPlan` 并刷新看板。要停止全部读取，关闭「启用读取」。

## 测试环境

- 目标平台为 Windows，桌面悬浮窗至少需要 MiniMax Code 3.1.2。
- 开发环境的 MiniMax Code 版本为 3.1.21.236。Node.js 使用合成凭据和接口回放验证了授权开关、国内外站点、替换和移除 Key、额度解析。真实 M Plan 账号及桌面端的原生窗口交互仍待验证。

## 数据与权限

「启用读取」默认关闭。开启后，看板可见时会查询订阅额度并每分钟刷新，完整看板也会读取本机用量。关掉开关即停止新的刷新并清空显示，已发出的查询可能在后台完成。

- MiniMax M Plan 只使用用户为看板配置的订阅 Key，由 Node 向 `www.minimax.cn` 或 `www.minimax.io` 的 [公开额度接口](https://platform.minimax.cn/docs/m-plan/faq#如何查看-m-plan-用量) 发出只读请求。看板不读取 MiniMax Code 登录凭据。
- 完整看板只读 Agent 信息及 SQLite 中的本机 Token 用量统计。数据目录解析和具体文件见英文版。Agent 信息与本机用量留在设备上。
- Codex 启动本机 `codex --disable plugins app-server` 查询账号与限额，连接由 Codex 自己管理。
- OpenCode 从现有环境变量、凭据文件或本机 OpenCode 登录记录读取 Key，只发送到 `opencode.ai` 额度接口。
- OpenDesign 从环境变量、凭据文件或本机 `.amr/config.json` 读取控制台 Key，只发送到 `amr-api.open-design.ai`。
- 看板仅把数据访问开关和窗口偏好写入 Mini App 私有目录中的 `widget-settings.json`。Windows 悬浮窗可启动随包附带的 PowerShell 脚本来拖动和裁剪窗口。

看板不读取对话内容、发起 Agent 对话或调用 MCP 工具，也不访问主窗口导航、麦克风、摄像头或系统通知。
