# MiniMax Pet

[English](README.md) | 简体中文

MiniMax Pet **0.10.5** 是 MiniMax Code 的桌宠。鼠标移到桌宠附近或用键盘聚焦快捷栏，即可打开会话、查看 MiniMax 订阅额度或浏览任务动态。

- **会话**　先选项目，再从按工作区分组的近期会话中查看最新回复和实时进度。可回到主窗口继续使用原会话的工具。给与桌宠绑定的会话写草稿时，由宿主确认交接。点 **+** 可以在桌宠写草稿、复制到剪贴板并跳转到主窗口（打开所选项目最近的会话，默认工作区则打开主页），在主窗口新建或粘贴发送。
- **任务**　点铃铛查看桌宠头顶的卡片叠层，再点叠层展开。运行中的卡片会显示调用工具等进度。点箭头可打开对应会话，停止快捷键会定位到主窗口的运行中会话。每条完成提醒有弹出和收起动画，显示五秒后独立收起。未查看记录会在重开桌宠后保留，查看对应回复后再消除。
- **交付物**　回复中交付的文件显示为卡片。点击卡片会跳到 MiniMax Code 主窗口的对应会话，在那里查看交付物。跳转失败或被取消时，原因显示在回复下方。
- **额度**　圆环展示 MiniMax 订阅五小时剩余额度，展开后同时显示五小时和每周的用量周期。
- **外观**　支持选择内置桌宠或导入图集。内置薄荷机器人、MiniMax Code 章鱼娘、麦芽糖、MMX 章鱼娘、「潮音 · MiniMax 老师」和「MiniMax娘 · 甶丶」（`octopus-minimax-fuzhu`），默认是薄荷机器人。支持相应姿势的图集可眨眼和短暂看向附近指针。面板可调整尺寸、语言、主题跟随和异常提醒时长。详见[素材及署名](ARTWORK.md)。

- **潮音动画**　根据会话状态切换思考和打字。闲时会先吹凉咖啡再喝、打盹约一分钟，或戴耳机听歌五秒。打盹醒来后伸懒腰三秒。点击或拖动可打断伸展，鼠标停在角色身上时会在伸展结束后开始跳跃。

## 安装和打开

1. 将整个 `plugins/minimax-ai/minimax-pet/` 目录（含 `.minimax-plugin`）复制到 `<MiniMax Code 数据目录>/plugins/minimax-pet/`。默认数据目录为 `~/.minimax`。
2. 在 MiniMax Code 打开 MiniMax Pet，从面板选择「放到桌面」。在面板的「外观」「任务」和「设置」中配置桌宠。
3. 可在「设置」里按需选择「启用额度查询」。全新安装或从没有这项设置的版本升级时默认关闭。桌宠在浮窗中时，可右键角色并返回 MiniMax Code 面板来打开设置。

## 测试环境

- 插件清单的接口基线为 MiniMax Code **3.1.6**。会话跳转及主题、语言跟随使用 **3.1.11** 起提供的接口。
- 0.10.5 用模拟会话验证了两项修复：轮询恢复的异常提醒从宿主记录的失败时间起保留一小时；切换项目后不再显示上一项目的会话状态。
- 0.10.4 在 0.10.3 基础上新增社区桌宠外观「MiniMax娘 · 甶丶」（`octopus-minimax-fuzhu`）；该图集已在 Windows 11 的 MiniMax Code **3.1.22** 通过导入验收（macOS 与 Linux 实机悬浮窗未验证）。
- 0.10.3 使用模拟会话和额度数据做回归测试。Windows 原生拖动和非 Windows 的宿主拖动均通过模拟桥接测试。动画构建已在 Windows 11 上的 MiniMax Code 3.1.20.234 中加载。本次未验证全新安装、真实账号及 macOS、Linux 的实机悬浮窗交互。
- 较早的拖动修复和「潮音」图集已在 Windows 11 x64 与 MiniMax Code **3.1.19.232** 上验证。

## 数据与访问

- **会话**　用 `session.read` 列出可见会话及其工作区，读取所选回复并监听任务及工具进度。MiniMax Code 3.1.20 起通过 `window.miniapp.session` 提供，更早的宿主使用 `window.mcode.miniapp.agent`。项目分组也来自这份列表，桌宠不读取宿主的文件或数据库。全局监听聚合近期会话，最多同时详细监听三个任务。插件不会发起 Agent 回合或调用工具。`message.append`（3.1.20 起为输入框接口）经宿主确认后把草稿交给绑定的会话，新会话草稿仅在提交时写入剪贴板。`host.navigation.open` 跳转到主页、已知会话（含所选项目最近的会话）或交付物卡片所在的会话，`host.ui.subscribe` 获取主题和语言，桌宠不读取宿主当前页面。
- **额度**　选择「启用额度查询」后，桌宠浮窗可见时才定期查询。与仅调用公开 `session.read` 接口、不读取宿主文件的会话功能不同，宿主尚未提供公开的额度接口，因此该可选功能会直接读取宿主本机登录凭据文件——这一做法依赖宿主未公开承诺的目录与文件结构，后续客户端调整布局时可能失效。具体而言，Node 会从 `context.dataDir` 的父级目录（或 `MINIS_MAX_DATA_DIR`、`MAVIS_DATA_DIR`、`MINIMAX_DATA_DIR`、`DATA_DIR`）按 `v2/sqlite` 目录标记定位当前宿主数据根目录（未命中时回退 `~/.minimax`），读取其中的 `local-runtime.auth.json`、`auth/**/auth.json` 与 `auth/**/auth-state.json`（跳过 `refresh/` 临时刷新目录），并用账号令牌向 MiniMax 查询订阅：国内账号访问 `agent.minimax.cn` 和 `www.minimaxi.com`，海外账号访问 `agent.minimax.io` 和 `platform.minimax.io`。区域取自本机账号资料；存在多份处于已认证状态的资料时，优先使用与当前会话（`local-runtime.auth.json`）一致的那份，否则优先按正式环境、再按最近更新时间选择有效资料。页面仅收到状态、套餐级别、剩余额度和重置时间。关闭该设置会停止轮询、取消正在进行的请求并清除已显示的额度。
- **存储和进程**　偏好、导入图集、未读会话标识、标题和短预览、和已读标记放在 `context.dataDir`。页面通过宿主分配的回环地址连接 Node。Windows 用 `powershell.exe -NoProfile -NonInteractive -EncodedCommand` 执行内置的拖动辅助代码，插件停止时关闭辅助进程。
- **设备**　不使用麦克风、摄像头和系统通知。

## 开发与许可

随包的 `minimax-pet` Skill 包含 v1/v2 图集格式和 Node.js 校验工具。打包与检查见 [PROVENANCE.md](PROVENANCE.md)，素材署名见 [ARTWORK.md](ARTWORK.md)，许可见 [LICENSE](LICENSE)。
