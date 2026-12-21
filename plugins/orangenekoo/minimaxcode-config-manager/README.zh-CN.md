[English](README.md) | **简体中文**

# MiniMax Code 配置管理器

MiniMax Code 的 Mini App，用于在本机选择、加密备份、预览并恢复用户级配置：模型与供应商、默认模型偏好、用户 MCP 和 `AGENTS.md` 个人规则。所有操作都在本机完成，不会上传任何数据。

![导出页：选择要导出的配置项](docs/screenshots/export.png)

*导出页（合成演示数据）。标记「敏感」的项目必须加密导出。*

![导入页](docs/screenshots/import.png)

*导入页：选择 `.mcodebackup` 备份文件后预览并应用更改。*

## 安装与打开

本仓库的 `miniapps/minimaxcode-config-manager/` 目录就是完整的 MiniMax Plugin 包。

1. 在 MiniMax Code 中安装：打开插件市场 →「创建」→「轻应用」→「从 Git 仓库导入」，填入本仓库插件目录链接（`https://github.com/OrangeNekoo/MiniMax-Code-MiniApps/tree/add-minimaxcode-config-manager/plugins/orangenekoo/minimaxcode-config-manager`），预览后导入；也可以把整个目录复制到 `<dataDir>/plugins/minimaxcode-config-manager/`。
2. 确认插件已启用，然后在插件中打开「MiniMax Code 配置管理器」Mini App 页面。
3. 页面默认进入「导出配置」页签，可通过顶部页签在导出与导入之间切换。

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
  J -->|是| K["在系统原生对话框中掩码输入恢复密钥"]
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
3. 点击「导出配置」，在系统窗口中选择 `.mcodebackup` 保存位置（覆盖已有文件需要确认，且不允许保存在配置档案目录内）。
4. 加密导出时，系统窗口会显示一次性恢复密钥。请把它单独存放到密码管理器或安全位置；恢复密钥不会写入备份，丢失后无法找回。
5. 校验通过后原子写入文件，页面显示导出结果。

### 导入

1. 切换到「导入配置」。**允许修改本机配置**开关默认关闭；仅在确实要恢复时打开，启用前会出现系统原生确认。关闭时仍可选择文件、解密和预览，但不能应用项目或执行回滚；导出不受影响。
2. 开启开关后，点击「选择文件并预览」。
3. 在系统窗口中选择 `.mcodebackup` 文件。加密备份会要求在掩码输入框中输入恢复密钥；密钥错误或文件损坏会停止并提示原因，不修改任何配置。
4. 查看差异预览：每项显示「新增」「冲突」「不变」或「不可用」，只有新增和冲突项可以勾选，冲突项默认不覆盖。
5. 点击「应用配置」并确认。后台会复核文件是否被其他程序修改，写入期间保留本机加密回滚副本，原子替换文件并在成功后清理临时材料。
6. 完成后新配置在新对话中生效；恢复的 MCP 服务默认禁用，需要到设置中手动启用。

## 安全说明

- 加密备份使用 AES-256-GCM：每次导出生成独立的 256 位随机密钥和 96 位随机数；`config.yaml` 与 `mcp.json` 经过严格的字段白名单校验，格式头作为附加认证数据参与认证。
- 明文备份只包含白名单内的非敏感字段；手工篡改、夹带敏感字段的备份会被拒绝导入。
- 恢复密钥的展示与输入只发生在原生系统对话框中，不会进入页面、聊天或日志，也不会写入备份文件。
- 本机配置写入偏好默认关闭，保存在 Mini App 私有的 `context.dataDir/config-manager-preferences.json`；缺失或无效时按关闭处理。Node、Python 写入和回滚逻辑都会再次检查开关；关闭时也会阻止待恢复回滚。
- 本机回滚副本使用独立随机密钥加密，密钥由当前用户的凭据服务保护：Windows 使用 DPAPI，macOS 使用钥匙串，Linux 使用 Secret Service（通过 Python `keyring`）；凭据服务不可用时拒绝写入，不会降级为明文副本。
- 请只恢复来自可信来源的备份；导入的 `AGENTS.md` 可能改变之后对话中的模型行为。

## 环境要求

- 支持 Mini App 的 MiniMax Code 桌面端（已在 3.1.26.252 上检查）。
- 本机辅助进程需要 Python 3 及 `PyYAML`、`cryptography`、`tkinter`；它会依次查找 `~/anaconda3/envs/normal`、`~/miniconda3/envs/normal` 下的 `python.exe`，找不到时回退到 `python3`。macOS/Linux 还需要 Python `keyring` 来保护回滚副本。Node.js 由 Mini App 宿主提供。

## 测试环境

- Windows 11 x64；MiniMax Code 桌面端 3.1.26.252；Node.js v24.22.2；Python 3（Anaconda `normal` 环境），已安装 PyYAML、cryptography、tkinter。
- 1.0.4 版本：19/19 项隔离单元测试通过（`python -I -B tests/test_core.py`），涵盖默认关闭写入、回滚门禁与设置持久化。使用合成配置档案在无头 Chromium 中验证了页面与页签切换：导出页列出 6 类 / 11 项并默认勾选非敏感项；导入页显示文件选择入口。
- 本次未验证：Tk 原生对话框、真实 MiniMax Code 桌面端窗口交互、macOS/Linux 上的加密导出导入往返，以及失败与回滚路径。

## 数据与访问

- 读取：当前 MiniMax Code 档案的用户级 `<profile>/config.yaml`、`<profile>/mcp.json` 和 `<profile>/AGENTS.md`（由本机 Python 辅助进程执行）。
- 配置档案定位方式：辅助进程根据宿主注入的数据目录和插件路径向上查找最近的 `.minimax*` 目录，或读取 `MINIMAX_DATA_DIR`、`MAVIS_DATA_DIR` 环境变量来确定当前档案；这依赖未公开约定的磁盘布局，布局变化时可能需要更新。
- 写入：仅在独立写入开关已启用，且用户逐项确认后才原子替换上述三个文件；在用户选择的路径写入 `.mcodebackup` 备份；在 Mini App 隔离的 `dataDir` 下保存加密回滚副本和临时文件。
- 网络：无外部请求，不访问任何外部主机；Node 运行时只监听宿主分配的本地回环地址和端口，用于提供页面与同源 API。
- 启动的进程：每个运行时启动一个本机 Python 辅助进程（`miniapp/node/bridge.py`，`shell: false`），用于解析、加解密和 Tk 原生对话框。
- Agent 调用、会话读取、宿主工具、Connector、麦克风、摄像头、通知、宿主导航：均未使用。
- 状态：回滚副本保存在 Mini App 数据目录，密钥由 Windows DPAPI、macOS 钥匙串或 Linux Secret Service 保护。

## 开源协议

[Apache License 2.0](LICENSE)
