# 邮箱

[English](README.md) | 简体中文

在 MiniMax Code 中连接自己的 IMAP / SMTP 邮箱，阅读、回复、富文本写信、下载附件和保存本地草稿。界面与邮件解析复用 [Dela](https://github.com/Chang-Yo/Dela)，应用独立运行，没有学校预设。

![邮箱文件夹与邮件列表，账号已遮挡](docs/preview.png)

## 安装与使用

需要 MiniMax Code **3.1.20 或更新版本**。通过 MiniMax 的本地目录或 GitHub 安装入口，选择本插件目录 `plugins/chang-yo/mail`，然后打开「邮箱」。成品已包含运行依赖，无需安装 Node.js 或运行 npm。

填写邮箱地址、登录用户名、密码或应用授权码，以及 IMAP / SMTP 主机名、端口。按服务商要求选择 TLS 或 STARTTLS，主机名不带 URL 协议或路径。SMTP 可单独填写登录信息。「连接并同步」会验证两项连接并同步邮件，不发送测试邮件。暂不支持只能通过 OAuth 登录的账号。

离开应用前请点击「保存草稿」。宿主重新加载隐藏页面时，尚未保存的编辑内容可能丢失。发送前核对收件人与正文，再手动点击「发送」。如果服务商会自动保存已发送邮件，可关闭发送副本选项。

在 MiniMax 的本地会话中通过 `@` 挂载「邮箱」，即可使用附带的 MCP 与 `mail` Skill。七个工具为 `mail_status`、`list_mail_folders`、`search_mail`、`read_mail`、`sync_mail`、`list_mail_drafts`、`prepare_email`。Agent 可以查信、阅读正文和准备文字草稿；添加附件和发送仍由用户在界面完成。MCP 不提供发信、删信或读取密码的工具。工具返回的邮件会交给当前会话及其模型处理。

## 功能范围

- 一次连接一个账号，账号缓存相互隔离。退出连接删除凭据，保留本地邮件与草稿。
- 每个文件夹缓存最新 300 封邮件，搜索覆盖已缓存的主题、发件人与已有预览。正文按需读取，单封上限 2 MB，最多保留 100 封正文缓存。
- 支持富文本、回复、写信时插入图片、附件上传下载、本地草稿和本地回收站。回收站操作不会删除服务器原件。收到的 `cid:` 内嵌图片目前显示占位提示。
- 可选通过 IMAP 保存已发送副本；发送记录用于避免重复提交。投递结果未知时先查证，保存副本失败不会触发重发。
- 限额为单附件 10 MB、每封发件附件共 20 MB、暂存附件共 200 MB、本地草稿 200 份。

## Tested environment

人工测试环境为 **MiniMax Code 3.1.24.242**、Windows 11 IoT Enterprise LTSC **10.0.26100**、x64。作者于 2026-12-10 确认 0.1.0 版本端到端试用的主要功能正常。本次社区包 0.1.1 只调整说明与打包，应用源码保持一致。

自动测试使用 Windows、Node **24.21.0**、虚构账号和本机 TLS IMAP / SMTP 服务，覆盖邮件解析与附件、草稿、发送记录、部分投递与投递未知、账号隔离、HTTP/MCP、HTML 清理和成品入口。测试不访问真实邮箱，也不使用浏览器自动化。0.1.0 运行代码的上游 [Check](https://github.com/Dela-Agent-Project/mail-miniapp/actions/runs/48555988809) 与 [Release](https://github.com/Dela-Agent-Project/mail-miniapp/actions/runs/48556365368) 已通过。

macOS/Linux、其他真实邮箱服务商、长时间同步与隐藏页面回收仍待人工验证。作者的试用反馈不等于逐项完成了[验收清单](docs/acceptance.md)。

## Data & access

**文件与存储：**账号配置、邮件缓存、本地草稿与回收站、发送记录和附件保存在宿主提供的 `context.dataDir`。邮件与附件是普通本地文件，没有整体加密。Windows 凭据使用当前系统用户的 DPAPI 加密；其他系统仅在进程内存中保留凭据，进程停止后需重新填写。应用读取自己的安装资源，只上传用户选择的文件，并通过页面提供附件下载；不读取宿主文件或其他无关目录。浏览器存储只保存文件夹显示偏好，不保存凭据或邮件内容。

**网络：**Node 直接连接用户填写的 IMAP / SMTP 主机与端口，校验证书并要求 STARTTLS 成功升级。HTTP/MCP 只监听宿主提供的本机回环地址与端口。收到的 HTML 经清理后在隔离的 iframe 中显示，远程图片默认关闭；启用远程内容后，邮件指定的图片或字体主机可能收到请求并获知用户的网络地址。点击邮件链接会访问目标网站。应用不设置统计或遥测端点。

**进程与宿主访问：**Windows 下通过隐藏的系统 `powershell.exe` 调用 DPAPI 加解密凭据，秘密经标准输入传递，不放入命令行参数。应用不发起 Agent 任务、不读取会话或宿主导航、不调用宿主工具与 Connectors，不使用麦克风、摄像头或通知，不注册文件打开处理器，也不请求可选宿主权限。提供 MCP 工具本身不会让应用读取全部会话。

## 构建与许可证

直接安装的成品位于 `plugins/chang-yo/mail`；完整构建工程与测试位于 [`sources/chang-yo/mail`](../../../sources/chang-yo/mail/)。进入源码目录，使用 `.node-version` 中的 Node 版本执行：

```sh
npm ci
npm run check
npm run build
npm run package
npm run verify:package
```

生成结果位于源码工程内部的 `packages/mail`。复现步骤见[开发文档](docs/development.md)，模块边界见[架构说明](docs/architecture.md)。独立开发仓库为 [Dela-Agent-Project/mail-miniapp](https://github.com/Dela-Agent-Project/mail-miniapp)。

按 [GPL-3.0-only](LICENSE) 发布。[NOTICE](NOTICE) 保留 Dela 与 UI 原作者署名，依赖许可证随 `THIRD_PARTY_NOTICES.txt` 和 `LICENSES/` 提供。
