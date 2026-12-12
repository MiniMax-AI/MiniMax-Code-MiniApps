# 架构与维护

## 目录

```text
.minimax-plugin/plugin.json    插件声明
miniapp/miniapp.json           官方 Mini App 声明
servers.mcp.json               MCP 挂载配置
skills/mail/SKILL.md           邮箱操作说明
src/client/mail/              从 Dela 复制并适配的邮箱组件
src/client/ui/                组件所需的 Dela 设计系统
src/client/api.ts             页面与本地 Node HTTP 接口
src/server/index.ts           启停、HTTP、静态页面和 MCP 入口
src/server/mailbox.ts         账号、同步、草稿与发送操作
src/server/protocol.ts        ImapFlow / Nodemailer 连接选项
src/server/parse.ts           Dela MIME 正文与附件解析
src/server/store.ts           账号隔离、缓存结构和原子写入
src/server/credentials.ts     Windows 系统加密
src/server/compose.ts         附件暂存和发信 HTML 清理
src/server/mcp.ts             Agent 可调用的受限工具
src/shared/                   数据类型、输入校验、宿主类型
packages/mail/                可直接安装的独立成品
```

客户端和服务端只共同依赖 `shared`；源码不能跨项目导入。`npm run boundaries` 自动检查依赖方向和 Electron 引用。

## 复用与适配

基于 Dela 提交 `bcaa76dd1976f21567bfe8c644c00172098195f3`，复制 `src/modules/mail/view` 的邮箱布局、列表、阅读器、写信编辑器、回收站、草稿离开确认、日期格式，以及所需 UI 组件和 `main/parse.ts`。

移除学校预设、Electron 桥接、全局页面导航和原项目数据库。保留 Dela 的组件划分，HTTP 替换跨进程调用，SSE 推送同步状态与草稿变化。文件选择改为标准文件输入，附件下载使用页面下载链接。

不迁入 Dela 针对原项目的远程草稿清理操作。Agent 的 `prepare_email` 只创建本地文字草稿，发信需要用户在界面中点击发送。MCP 阅读不改变未读状态；页面阅读会标记已读。

## 存储与发送

每个账号使用邮箱地址、IMAP 用户名、主机和端口的摘要作为独立目录标识。邮件元数据与草稿使用 JSON 原子写入；正文和附件单独保存，避免每次操作重写所有邮件内容。没有额外数据库服务或原生数据库依赖。

IMAP 的 UID 只在同一文件夹的 UIDVALIDITY 下稳定。服务器重建文件夹时，即使 UID 相同也可能是另一封邮件。因此同步和按需读取都核对 UIDVALIDITY，变更后分配新的本地邮件 ID。

发信前保存请求 ID、内容摘要及待确认状态。SMTP 接受后记录成功，再尝试保存已发送副本。超时或连接中断可能发生在服务器接收邮件之后，因此不自动重试。10 分钟内相同内容会被合并；同一请求 ID 或草稿的发送记录持续阻止重复提交。

所有业务操作顺序执行，账号切换不会与旧账号同步交错写入。宿主中止信号关闭连接并等待收尾。启动只加载本机状态、注册接口，不自行登录或发送邮件。

## 官方契约依据

于 2026-12-10 核对：

- [Mini App 概览](https://agent.minimax.cn/docs/miniapp/overview)
- [包结构](https://agent.minimax.cn/docs/miniapp/authors/package)
- [Node API](https://agent.minimax.cn/docs/miniapp/reference/node-api)
- [Agent 集成](https://agent.minimax.cn/docs/miniapp/authors/agent)
- [ImapFlow API](https://imapflow.com/docs/api/imapflow-client/)
- [Nodemailer SMTP](https://nodemailer.com/smtp)

运行入口导出 `start(context)` 与 `dispose()`，监听 `context.listen` 的指定地址和端口。成品依赖全部打包；宿主不执行 npm install，不依赖工作区路径。数据使用 `context.dataDir`，静态文件使用宿主提供的运行副本 `context.pluginRoot`。
