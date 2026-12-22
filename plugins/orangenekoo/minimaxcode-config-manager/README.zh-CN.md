[English](README.md) | **简体中文**

# MiniMax Code 配置管理器

MiniMax Code 的 Mini App，用于在本机选择、加密备份、预览并恢复用户级配置：模型与供应商、默认模型偏好、用户 MCP 和 `AGENTS.md` 个人规则。所有操作都在本机完成，不会上传任何数据。

![导出页：选择要导出的配置项](docs/screenshots/export.png)

*导出页（合成演示数据）。标记「敏感」的项目必须加密导出；界面语言默认跟随 MiniMax Code，也可在右上角手动切换。*

![导入页](docs/screenshots/import.png)

*导入页：选择 `.mcodebackup` 备份文件后预览并应用更改。*

## 安装与打开

本仓库的 `miniapps/minimaxcode-config-manager/` 目录就是完整的 MiniMax Plugin 包。

1. 在 MiniMax Code 中安装：打开插件市场 →「创建」→「轻应用」→「从 Git 仓库导入」，填入本仓库插件目录链接（`https://github.com/OrangeNekoo/MiniMax-Code-MiniApps/tree/add-minimaxcode-config-manager/plugins/orangenekoo/minimaxcode-config-manager`），预览后导入；也可以把整个目录复制到 `<dataDir>/plugins/minimaxcode-config-manager/`。
2. 确认插件已启用，然后在插件中打开「MiniMax Code 配置管理器」Mini App 页面。
3. 页面默认进入「导出配置」页签，可通过顶部页签在导出与导入之间切换。
4. 右上角语言选择默认「跟随应用」：简体中文界面显示简体中文，英文界面显示 English，并兼容未来的繁体中文语言代码；也可手动切换为简体中文、繁體中文或 English。

## 流程图

```mermaid
flowchart TD
  A["打开配置管理器"] --> B["扫描当前档案：config.yaml、mcp.json、AGENTS.md"]
  B --> C{"导出还是导入？"}
  C -->|导出| D["勾选配置项（默认开启加密）"]
  D --> E{"是否选中敏感项？"}
  E -->|是| F["保持加密，选择保存位置，并单独保存一次性恢复密钥"]
  E -->|否| G["选择保存位置（明文或加密均可）"]
  F --> H["原子写入 .mcodebackup 文件"]
  G --> H
  C -->|导入| I["选择 .mcodebackup 文件"]
  I --> J{"是否为加密备份？"}
  J -->|是| K["在页面内的掩码对话框中输入恢复密钥"]
  J -->|否| L["校验格式与字段白名单"]
  K --> L
  L --> M["预览差异：新增、冲突、不变、不可用"]
  M --> N["勾选项目并确认"]
  N --> O["原子替换，并保留本机加密回滚副本"]
  O --> P["完成：新对话生效"]
```

## 可备份的内容

只读取当前档案的用户级文件；文件需要解析成功且至少包含一个支持的非空字段，对应项目才会出现在列表中。

| 来源 | 可选内容 | 恢复规则 |
| - | - | - |
| `config.yaml` → `custom_provider` | 供应商名称、协议、模型标识、允许的模型参数、服务地址；`options.apiKey` 单独列出 | 按供应商与模型标识合并；地址或协议变化时不沿用旧凭据 |
| `config.yaml` → 默认模型偏好 | `defaultModel`、`defaultModelThinking`、`defaultModelVariant` | 仅在目标模型存在时应用；未知字段不带入 |
| `mcp.json` → `mcpServers` | 用户 MCP 服务的名称、描述、类型、启用标记、命令、参数、URL 及允许的环境变量与请求头 | 恢复后默认禁用；不执行、不测试连接 |
| 用户级 `AGENTS.md` | 配置档案根目录的非空 UTF-8 规则文件 | 仅作为文本处理，默认保留本机版本 |

以下内容不会被读取或导出：插件、定时任务、聊天记录、记忆、会话、登录态、OAuth 令牌、项目配置等。

## 使用说明

### 导出

1. 打开「导出配置」页签，勾选要导出的配置项。非敏感项默认勾选；敏感项（模型密钥、用户 MCP、个人规则）默认不勾选。
2. 默认开启加密。只要选中了敏感项就必须保持加密，界面和后台都会拒绝明文导出——请开启加密或取消勾选敏感项。
3. 点击「导出配置」，页面会生成 `.mcodebackup` 备份并通过浏览器下载保存到本机。
4. 加密导出时，页面内对话框会显示一次性恢复密钥。请把它单独存放到密码管理器或安全位置；恢复密钥不会写入备份，丢失后无法找回。
5. 取消密钥确认会中止导出，不生成下载文件。

### 导入

1. 切换到「导入配置」。**允许修改本机配置**开关默认关闭；仅在确实要恢复时打开，启用前会出现页面内确认。关闭时仍可选择文件、解密和预览，但不能应用配置或执行回滚；导出不受影响。
2. 开启后点击「选择文件并预览」，在页面内文件选择框中选择 `.mcodebackup` 文件。加密备份会要求在页面内的掩码输入框中输入恢复密钥；密钥错误或文件损坏会停止，不修改任何配置。
3. 查看差异预览：每项显示「新增」「冲突」「不变」或「不可用」，只有新增和冲突项可以勾选，冲突项默认不覆盖。
4. 点击「应用配置」并再次确认。后台会复核文件是否被其他程序修改，写入期间保留本机加密回滚副本，原子替换文件并在成功后清理临时材料。
5. 完成后新配置在新对话中生效；恢复的 MCP 服务默认禁用，需要到设置中手动启用。

## 安全说明

- 加密备份使用 AES-256-GCM：每次导出生成独立的 256 位随机密钥和 96 位随机数；`config.yaml` 与 `mcp.json` 经过严格的字段白名单校验，格式头作为附加认证数据参与认证。
- 明文备份只包含白名单内的非敏感字段；手工篡改、夹带敏感字段的备份会被拒绝导入。
- 恢复密钥的展示与输入只发生在当前页面的页内对话框中，不会离开本机页面、进入聊天或日志，也不会写入备份文件；密钥确认对话框关闭前不会触发下载。
- 本机配置写入开关默认关闭，保存在 Mini App 私有的 `context.dataDir/config-manager-preferences.json`；文件缺失或损坏时按关闭处理。服务端的 `apply-preview`、`apply` 和回滚接口都会再次检查开关；关闭后也会阻止待恢复回滚。
- 本机回滚副本使用独立随机密钥加密，密钥由当前用户的系统凭据服务保护：Windows 使用 DPAPI（PowerShell 内置），macOS 使用钥匙串（`security`），Linux 使用 Secret Service（`secret-tool`）；凭据服务不可用时拒绝写入，不会降级为明文副本。
- 请只恢复来自可信来源的备份；导入的 `AGENTS.md` 可能改变之后对话中的模型行为。

## 环境要求

- 支持 Mini App 的 MiniMax Code 桌面端（3.1.20 及以上，已在 3.1.26.252 上检查）。
- 无需 Python、Conda、Tk 或任何第三方依赖：Node 入口只使用宿主提供的 Node.js 运行时与 Node 内置模块，唯一第三方库 `yaml` 已随包内嵌在载荷中（`miniapp/node/vendor/yaml`，ISC 许可）。插件安装流程不会执行任何依赖安装脚本。

## 测试环境

- Windows 11 x64；MiniMax Code 桌面端 3.1.26.252；Node.js v24.22.2。
- 1.1.0 版本：8 组 Node 隔离测试通过（`node --test tests/test_core.mjs`），覆盖严格 YAML/JSON 解析、敏感项脱敏与加密、导出导入往返、默认关闭写入门禁、回滚、绝对路径 MCP 拦截、默认模型校验、语言偏好持久化和 HTTP 服务同源接口。
- 本次未验证：真实 MiniMax Code 桌面端窗口内与 `window.miniapp.host.ui` 的语言联动、macOS/Linux 上的系统凭据服务与加密导出导入往返，以及浏览器下载行为。

## 数据与访问

- 读取：当前 MiniMax Code 档案的用户级 `<profile>/config.yaml`、`<profile>/mcp.json` 和 `<profile>/AGENTS.md`（由 Node 服务进程直接读取）。
- 配置档案定位方式：服务进程根据宿主注入的数据目录和插件路径向上查找最近的 `.minimax*` 目录，或读取 `MINIMAX_DATA_DIR`、`MAVIS_DATA_DIR` 环境变量来确定当前档案；这依赖未公开约定的磁盘布局，布局变化时可能需要更新。
- 写入：仅在默认关闭的本机写入开关已启用、且用户逐项确认后才原子替换上述三个文件；`.mcodebackup` 备份由页面下载保存；在 Mini App 隔离的 `dataDir` 下保存加密回滚副本、非敏感偏好文件、语言偏好和临时文件。
- 网络：无外部请求，不访问任何外部主机；Node 运行时只监听宿主分配的本地回环地址和端口，用于提供页面与同源 API。
- 启动的进程：不启动常驻辅助进程。仅在 Windows 上写入/读取回滚副本时短时调用系统自带 PowerShell 执行 DPAPI；macOS 调用系统自带 `security`，Linux 调用 `secret-tool`。
- 宿主接口：页面会读取 `window.miniapp.host.ui` 的主题与已生效界面语言（不申请任何权限），用于跟随 MiniMax Code 切换简体中文、繁体中文和 English。
- Agent 调用、会话读取、宿主工具、Connector、麦克风、摄像头、通知、宿主导航：均未使用。
- 状态：回滚副本保存在 Mini App 数据目录，密钥由 Windows DPAPI、macOS 钥匙串或 Linux Secret Service 保护。

## 开源协议

[Apache License 2.0](LICENSE)
