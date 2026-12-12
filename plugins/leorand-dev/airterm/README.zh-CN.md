# AirTerm

在 MiniMax Code 里管 SSH、RDP 与 VNC 主机：一个列表、一键连接，终端和远程桌面都开在对话旁边。连接失败或报错看不懂时，点「求助 Agent」把相关文本交给 Agent 解释。

English: [README.md](README.md)

## 界面截图

截图全部使用合成数据：主机地址取自文档专用网段（RFC 5737）或本机回环的演示目标，账号一律 `demo`；画面里不含任何真实主机、账号或凭据。

![主机清单：SSH、RDP、VNC 三种条目，以及每台 RDP 主机会用的引擎](docs/screenshots/01-hosts.png)

![SSH 会话：页面内终端、PTY 尺寸，以及工作区上方的会话标签](docs/screenshots/02-ssh-terminal.png)

![RDP 走内建 WASM 引擎：远程桌面在页面里渲染并到达 Windows 登录界面，不依赖 guacd，也没有外部进程](docs/screenshots/03-rdp-wasm.jpg)

![VNC 会话：页面内 noVNC，下方是常驻的明文传输告警与剪贴板面板](docs/screenshots/04-vnc.png)

![求助 Agent：发送前可编辑的全文，以及由 agent.models() 填充的模型下拉](docs/screenshots/05-ask-agent-models.png)

![求助 Agent 的运行过程页签：每个事件一行——回合开始、每次工具调用与耗时成败、已提交的消息、回合结果](docs/screenshots/06-ask-agent-trace.png)

## 能做什么

- **SSH**：页面内完整终端（xterm.js），口令或私钥（可带 passphrase），PTY 尺寸自适应，多标签。
- **RDP**：两套可切换引擎——**WASM（默认）** 在页面里以 WebAssembly 跑 IronRDP，不需要外部进程；**guacd（回退）** 由 Node 侧连你填的 guacd，适合内置引擎打不通的主机。
- **VNC**：页面内 noVNC，Node 侧带一个小的 RFB 中继处理页面做不了的 VNC 认证。
- **主机清单**：增删改、收藏、复制；按类型给默认端口（22 / 3389 / 5900）；记录最近连接时间。
- **凭据库**：口令与私钥用 AES-256-GCM 加密，密钥文件放在插件自己的数据目录里。
- **求助 Agent**：把选中的终端输出或失败的会话交给 Agent 回合，可选模型；回复可直接复制。另一个按钮把提示词放进输入框，由你自己发送。
- **剪贴板**：应用内粘贴/复制，以及 RDP、VNC 通道的远端剪贴板。
- 明暗主题跟随宿主，可手动覆盖。

## 要求

- MiniMax Code **3.1.20 或更新**（清单声明了 permissions 与 engines.mcode >= 3.1.20）。
- SSH 与 VNC 无额外依赖；WASM RDP 也不需要。
- **guacd** 引擎需要一个可连的 guacd（默认 127.0.0.1:4822）；本应用不安装也不启动它。

## 安装与打开

1. 在 MiniMax Code 里安装本包，然后从插件列表打开 **AirTerm**（或让 Agent 打开）。
2. 添加主机：名称、类型（SSH / RDP / VNC）、地址与端口、用户名、凭据。
3. 点「连接」，会话以标签形式打开。
4. RDP 若内置引擎连不上，在「设置 → RDP 引擎」切到 guacd 并填地址与端口。

## 已测试环境（Tested environment）

作者实测：

- **MiniMax Code 3.1.24.185**，**Windows 10.0.26300**（x64，Electron 42）：可安装、可打开、可运行。
- **SSH**：Linux 上的 OpenSSH，口令认证与私钥认证（有/无 passphrase），PTY 尺寸调整，断开重连。
- **RDP / WASM 引擎**：Linux **xrdp** 会话，画面渲染、键鼠、尺寸调整正常。
- **RDP / guacd 引擎**：guacd 1.6.0（源码编译）→ xrdp，含 reconnect 方式改分辨率。
- **VNC**：Linux 上的 x11vnc，VNC 口令认证，键鼠正常。

未验证：**Windows 作为 RDP 目标**（所有 RDP 测试都打在 Linux xrdp 上，NLA/CredSSP 对真实 Windows 主机未测）；**macOS 宿主**；**远程 guacd** 与 **guacd over TLS**；**Agent 授权弹窗**（3.1.24 上 agent:run 默认开启，不产生授权请求）。

## 数据与访问（Data & access）

- **读写哪些文件**：只在宿主管辖的插件数据目录（context.dataDir）里写 hosts.json（与 hosts.json.bak）、settings.json、sessions.json、credentials.enc.json、vault.key；不读不写目录外的任何文件。
- **凭据**：AES-256-GCM 加密，密钥以十六进制存在 vault.key（0600 / Windows 上 icacls 收紧 ACL）。**没有主密码、没有锁定态**：能读数据目录就能解密。
- **网络**：Node 侧向你填写的主机地址端口发起出站 TCP（默认 22 / 3389 / 5900）；选 guacd 引擎时再连你配置的 guacd（默认 127.0.0.1:4822）。页面不直连这些主机，只连同一来源的 WebSocket（/ws/ssh、/ws/vnc、/ws/rdp、/ws/rdp-wasm）。无遥测、无分析、不访问其他主机。
- **子进程**：只在 Windows 上跑一次 icacls 收紧密钥文件 ACL（尽力而为，失败忽略）；没有别的子进程，SSH 用内置 ssh2 在进程内跑，不调用 ssh 命令、不起 shell、没有 node_modules。
- **Agent 回合**：声明 permissions.agent: ["run"]。「求助 Agent」把选中文本与主机名/状态通过 window.miniapp.agent.run 发到本应用自己的会话，模型来自 agent.models()；另一按钮用 host.composer.append 交给你自己发送。**不列出、不读取任何对话**（未声明 session 权限）。
- **不使用**：麦克风、摄像头、通知、Host 导航读取、Connector / MCP 工具；不声明 fileHandlers，不接管任何文件扩展名。
- **剪贴板**：读只靠 paste 事件（你按 Ctrl+V），写只靠 document.execCommand(copy)；RDP/VNC 通道在远端与页内文本框之间转发纯文本。
- **浏览器存储**：只有一个 localStorage 键 airterm.theme（明暗覆盖）。

## 第三方组件

完整署名见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)：noVNC（MPL-2.0，保留逐文件头与其 BSD/OFL 附件）、pako（MIT）、Apache Guacamole 客户端（Apache-2.0）、IronRDP（MIT）、xterm.js（MIT）、ssh2（MIT）。全部随包内联，运行时不用包管理器。

## 限制

- 对真实 Windows 主机的 RDP、macOS 宿主未验证。
- guacd 引擎需要自备 guacd。
- 凭据加密但没有主密码保护。
- 重载只恢复标签列表，不恢复已建立的连接。
