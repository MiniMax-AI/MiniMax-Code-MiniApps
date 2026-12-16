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
- **RDP**：两套可切换引擎——**WASM（默认）** 在页面里以 WebAssembly 跑 IronRDP，不需要外部进程；服务端证书在首次连接时钉住（见下文「服务端身份」），并且**不代填凭据**：会话直接落到远端登录界面，口令在那里输入。**guacd（回退）** 由 Node 侧连你填的 guacd，适合内建引擎打不通的主机；由 guacd 在 Node 进程内完成认证，所以需要 NLA 的主机可以走这条；它同样校验证书，除非你为该主机打开「允许不受信任的服务端证书」。
- **VNC**：页面内 noVNC，Node 侧带一个小的 RFB 中继处理页面做不了的 VNC 认证。
- **主机清单**：增删改、收藏、复制；按类型给默认端口（22 / 3389 / 5900）；记录最近连接时间。
- **凭据库**：口令与私钥用 AES-256-GCM 加密，密钥文件放在插件自己的数据目录里。
- **求助 Agent**：把选中的终端输出或失败的会话交给 Agent 回合，可选模型；回复可直接复制。另一个按钮把提示词放进输入框，由你自己发送。
- **剪贴板**：应用内粘贴/复制，以及 RDP、VNC 通道的远端剪贴板。
- 明暗主题跟随宿主，可手动覆盖。

## 要求

- MiniMax Code **3.1.20 或更新**（清单声明了 permissions 与 engines.mcode >= 3.1.20）。
- SSH 与 VNC 无额外依赖；WASM RDP 也不需要。
- **guacd** 引擎需要一个可连的 guacd（默认 127.0.0.1:4822）；本应用不安装也不启动它。端到端验证过的是 **guacd 1.6.0**（配 FreeRDP 2.11.7）；更早的 1.5.x 未验证（测试虚拟机里 1.5.5 打包版在帧编码阶段于 libguac 崩溃）。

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
- **RDP / Windows 11 目标（guacd，需 NLA）**：内网一台真实 Windows 11 主机，RDP 要求 NLA（仅 TLS 的 X.224 协商被拒绝，HYBRID_REQUIRED_BY_SERVER；TLS|CredSSP 协商为 CredSSP/HYBRID），自签 RDP 证书（CN=计算机名，无 SAN）。guacd 1.6.0 + FreeRDP 2.11.7（Linux 虚拟机内），ignore-cert=false。把该证书导入 guacd 宿主系统 CA 库、并以证书名称作为主机地址后，经 NLA 登录到 Windows 桌面。证书未受信任时连接被拒（guacd：Certificate validation failed / SSL/TLS connection failed (untrusted/self-signed certificate?)；界面显示「RDP 服务端证书校验未通过」）。证书已受信任但地址填 IP 时因名称不匹配被拒（CERTIFICATE NAME MISMATCH）。打开该主机「允许不受信任的服务端证书」开关时可连上并显示告警带（仅此时发送 ignore-cert=true）。
- **RDP / Windows 目标（内建 WASM 引擎）**：项目所有者在 Windows 11（NLA 关）上的**手工测试**到达了 Windows 登录界面（非自动化）；上面那台 NLA 主机上内建引擎在任何登录界面或证书确认之前就失败：服务端拒绝仅 TLS 的协商并重置连接，界面显示「连接被对端重置」（原始：「内建引擎连接失败：TLS 握手失败：read ECONNRESET」）。
- **VNC**：Linux 上的 x11vnc，VNC 口令认证，键鼠正常。

未验证：**其它 Windows 版本**（只测了一台 Windows 11 主机，Windows Server / Windows 10 及其他构建未测；目标机的 edition/build 也未读取，仅做了连接侧测试）；**guacd 1.5.x 与其他 guacd 构建**（只验证 guacd 1.6.0 + FreeRDP 2.11.7）；**macOS 宿主**；**远程 guacd** 与 **guacd over TLS**；**Agent 授权弹窗**（3.1.24 上 agent:run 默认开启，不产生授权请求）。

## 数据与访问（Data & access）

### 读写哪些文件

数据都放在插件自己的数据目录（context.dataDir，由宿主管理）里，不读不写目录外的任何文件，该位置按不透明处理。

- hosts.json（与 hosts.json.bak）：主机清单
- settings.json：RDP 引擎选择、guacd 地址与端口、RDP 尺寸与色深、改分辨率方式、重连退避
- sessions.json：重载后要恢复的标签列表（不含终端内容）
- credentials.enc.json：口令与私钥，AES-256-GCM 加密
- vault.key：上面那个文件的 256 位密钥，十六进制，0600
- known-hosts.json：钉住的服务端身份——按 host:port 记录你确认过的 SSH 主机密钥或 RDP 证书的算法与 SHA-256 指纹，不含机密

### 服务端身份（主机密钥与证书）

两种远程协议都会确认自己连到的是哪台机器，并且决定**在 Node 进程里**做出，发生在交出任何凭据之前。

- **SSH**：ssh2 客户端带 hostVerifier 运行，所以每条连接都会校验 ssh-ed25519 / rsa-sha2-* 主机密钥（服务端给什么就验什么）。首次到达一台主机时密钥交换会**暂停**，页面请你确认算法与 SHA256:… 指纹；你回答之前不做任何认证。
- **RDP，内建引擎**：由本侧终止 TLS，因此能读到服务端证书并按同样方式钉住：首次连接先问，之后变更即拒绝。
- 结论按 host:port 存进 known-hosts.json。之后的连接必须出示同一指纹：
  - **指纹相同**：直接连接，不再询问；
  - **指纹不同**：拒绝，报文里同时给出记录值与本次出示值，且不覆盖已钉住的记录。中间人攻击是这个样子，重装服务器或更换证书也是这个样子。
- **更换钉住记录是单独的、刻意的动作**：主机编辑 → *已钉住的主机身份* → **重置指纹**。只有你确认那台机器真的换过之后，下一次连接才会重新询问。
- 拒绝确认（或超过 150 秒未回答）会结束该次连接，且不写入任何记录。
- **RDP，guacd 引擎**：TLS 握手由 guacd 完成，证书策略就是 ignore-cert 参数。它**默认为关**，即 guacd 会校验证书，自签名证书会连接失败。每台主机有一个显式开关，**允许不受信任的服务端证书（仅 guacd 引擎）**（allowUntrustedCert）；打开时 RDP 面板会常驻一条告警，说明服务端身份未经确认。它不影响内建引擎，后者用的是钉住。校验开启时，guacd 用运行 guacd 那台机器的系统 CA 信任库校验证书，并把连接用的地址与证书名称比对：Windows 的 RDP 证书是自签的、只有 CN=计算机名（无 SAN），所以必须先把这张证书装进 guacd 宿主的信任库**并且**用该名称作主机地址，否则连接失败（见下文「用 guacd 连接需要 NLA 的 Windows 主机」）。证书校验失败发生在 TLS 握手阶段，口令不会送达该 RDP 服务端；guacd 不读取 known-hosts.json。
- 由 Node 依系统信任库认可的证书链（即 CA 签发）会直接接受并钉住，不询问。自签名的 RDP 证书——Windows 与 xrdp 默认就是——一律要问。

### 用 guacd 连接需要 NLA 的 Windows 主机

要求 NLA 的 Windows RDP 主机必须用 **guacd** 引擎。内建引擎不带凭据连接（CredSSP 保持关闭），在这类主机上会在登录界面之前、证书确认之前就失败。

每台主机的 **允许不受信任的服务端证书（仅 guacd 引擎）** 开关关闭时（默认），网关发 ignore-cert=false：guacd 用运行 guacd 那台机器的系统 CA 信任库校验证书，并把连接用的地址与证书比对。Windows RDP 主机用自签证书（CN=计算机名，无 SAN），默认不被任何信任库认可；要只信任这一张证书而不关校验，按下面做：

1. **在 Windows 主机上**读取并导出 RDP 证书的公开部分：`Get-ChildItem 'Cert:\LocalMachine\Remote Desktop'` → `Export-Certificate -Cert <证书> -FilePath rdp-host.cer`，记下 SHA-256 指纹。
2. **在 guacd 主机上**（Debian/Ubuntu）：`sudo install -m 0644 rdp-host.cer /usr/local/share/ca-certificates/rdp-host.crt`，再 `sudo update-ca-certificates`；用 `openssl x509 -in /etc/ssl/certs/rdp-host.pem -noout -fingerprint -sha256` 与第 1 步核对，并 `openssl verify -CAfile /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/rdp-host.pem`。RHEL/Fedora：放到 `/etc/pki/ca-trust/source/anchors/` 后 `update-ca-trust extract`。Docker 里要在镜像中做——`docker cp` 进容器的文件在重建后会丢。撤销：删掉该文件并 `update-ca-certificates --fresh`。
3. **用证书名称访问主机**：AirTerm 主机记录的地址填证书 CN 里的计算机名（不要填 IP），并在 guacd 宿主上解析它，例如在 `/etc/hosts` 加 `<主机IP> <计算机名>`。填 IP 与这张证书不匹配（无 SAN）——即使证书已受信任也会被拒（CERTIFICATE NAME MISMATCH）。

若 guacd 在 WSL2、Docker 或另一台机器上：从 guacd 看 127.0.0.1 是它自己。AirTerm 的 guacd 地址/端口要指向可达端点（guacd 默认只听本机，需 `-b 0.0.0.0` 或在 guacd.conf 里设 bind_host），guacd 连 Windows 要用可达地址（WSL2 用 Windows 的 vEthernet 地址、Docker Desktop 用 host.docker.internal、远程宿主用局域网地址），并在 Windows 防火墙放行该来源子网到 TCP 3389。开关打开时才会发 ignore-cert=true，那是唯一跳过证书校验的方式，RDP 面板会一直显示告警带。

### 凭据

**没有任何凭据进入 Client JavaScript。** 保管库在 Node 进程内读取并在那里使用：

- **VNC**：中继自己完成 RFB 安全握手，交给页面的已经是认证过的流。
- **RDP，guacd**：口令通过本机 guacd 连接交给 guacd。
- **RDP，内建引擎**：完全不使用凭据。CredSSP/NLA 只能由页面完成，那意味着把口令交给页面，所以改为不带凭据连接，由你在远端登录界面输入口令（口令直接进远端会话，从不经过本应用的 API）。面板会一直标明这一点。需要先过 NLA 才出登录界面的主机得用 guacd 引擎。
- **SSH**：口令或私钥解密进内存后交给 ssh2，隧道一旦建起就从会话记录里丢掉。
- 只有一处例外：为内建引擎预填用户名时，页面会拿到**用户名**（属主机清单数据，不是机密）。

### 网络

- Node 侧向你填写的主机地址端口发起出站 TCP（默认 22 / 3389 / 5900）；只有在选中 guacd 引擎时，才再连你配置的 guacd（默认 127.0.0.1:4822）。
- 内建 RDP 引擎的连接会变成**到 RDP 主机本身的 TLS**（minVersion / maxVersion 都是 TLS 1.2，因为 Windows 自动生成的 RDP 证书对 TLS 1.3 无效）。服务端证书就是在这一步读取，身份判定也在这里做出，判定通过连接才继续。随后该证书随 RDCleanPath 响应（certChain）交给页面内引擎，用来继续同一条 RDP 连接。认证不在那里发生：内建引擎不代填凭据，也不做 CredSSP（enable_credssp 保持关闭、口令字段为空），口令由你在远端登录界面输入。在身份被接受之前，不会向 RDP 服务端发送任何内容。
- 页面不直连这些主机，只连同一来源的 WebSocket（/ws/ssh/…、/ws/vnc/…、/ws/rdp/…、/ws/rdp-wasm/…），由 Node 转发字节。
- 本地监听是一个 node:http 服务，绑定 context.listen.host / context.listen.port；它提供页面、静态载荷、/api/* 路由与 WebSocket 升级。
- 无遥测、无分析、无更新检查、不访问其他主机。

### 子进程

- **icacls**：仅 Windows，尽力而为，用来去掉 ACL 继承并把 vault.key 的访问权授予当前用户（/inheritance:r /grant:r <user>:F，4 秒超时）；失败忽略。
- 没有别的子进程。SSH 用随包内联的 ssh2 库在进程内跑，不用 ssh 命令、不起 shell、没有 node_modules。

### Agent 回合

- 清单声明 permissions.agent: ["run"]。
- **求助 Agent** 把你选中的文本（加上主机名与连接状态）通过 window.miniapp.agent.run 发到本应用自己会话里的一个 Agent 回合，模型由选择器决定（agent.models()）；回复流式显示在浮层里。另一个按钮改用 host.composer.append，提示词由你自己发送。
- **不列出、不读取任何对话**：未声明 permissions.session。Agent 回合消耗用户自己的模型额度，用户规则允许 Agent 做的事同样适用。

### 不使用

不使用麦克风、摄像头、通知（navigator.mediaDevices、new Notification）；不读取 Host 导航；不使用 Connector、MCP 工具或 context.tool 调用；不声明 fileHandlers，不接管任何文件扩展名。

### 剪贴板

剪贴板只用到不需要浏览器授权的方式：

- **读**：只靠 paste 事件，即你在应用里按 Ctrl+V，应用再把内容填进粘贴框。
- **写**：只用 document.execCommand('copy')，写入应用内文本框或远端剪贴板通道。
- RDP 与 VNC 的剪贴板通道在远端会话与这些页内文本框之间转发纯文本。

### 浏览器存储

只有一个 localStorage 键 airterm.theme，保存明暗覆盖。浏览器里不存其他东西。

## 第三方组件

完整署名见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)：noVNC（MPL-2.0，保留逐文件头与其 BSD/OFL 附件）、pako（MIT）、Apache Guacamole 客户端（Apache-2.0）、IronRDP（MIT）、xterm.js（MIT）、ssh2（MIT）。全部随包内联，运行时不用包管理器。

## 限制

- macOS 宿主未验证；Windows 只测了一台 Windows 11 主机（见上）。
- guacd 引擎需要自备 guacd。
- 凭据加密但没有主密码保护（见「数据与访问」）。
- **内建 RDP 引擎做不了 NLA/CredSSP。** 它需要把口令放进页面，而本应用不这么做。它能连的是会先给出登录界面的主机（NLA 关，或「RDP 安全层」）；对要求 NLA 的主机会在登录界面之前失败（服务端拒绝它仅 TLS 的协商），这类主机只能走 guacd 引擎，那里凭据留在 Node 侧。
- **服务端身份按 host:port 钉住，不是按主机记录。** 改名、复制、导出再导入主机都会保留它的钉住记录——这是有意的——删除主机记录也不会删掉钉住记录。指纹一旦变化一律拒绝，直到你在主机编辑里重置。
- **guacd 的证书判定是 guacd 自己的。** ignore-cert 关闭时，结论来自运行 guacd 那台机器的 CA 信任库，且名称校验用连接时填的地址，所以自签名证书（xrdp、Windows）在那里会失败，直到你把该证书导入 guacd 的 CA 库并用证书名称作地址，或打开该主机的开关（见「用 guacd 连接需要 NLA 的 Windows 主机」）。
- **首次连接会等你**：最长 150 秒。始终不回答则连接断开、不钉住任何记录，下次再连会重新询问。
- 重载只恢复标签列表，不恢复已建立的连接。
