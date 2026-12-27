# Super Kanban · MiniMax Code 轻应用

**简体中文** · [English](README.md) · [安装](#安装) · [升级](#升级和卸载) · [权限](#数据与访问权限)

把对话里的待办变成任务卡，明天回来接着做。手动记任务无需读取对话或使用模型。

轻应用 `0.2.1`，适用于 MiniMax Code 桌面端 `>=3.1.20`。无需安装 DSH。

## 安装

📦 **安装**　轻应用 →「创建」旁的下拉箭头 → 从 Git 仓库导入。粘贴下面的地址，预览并确认权限后点「导入」。

```text
https://github.com/topmindspace/dsh-super-kanban/tree/minimax-dist/super-kanban
```

🚀 **打开**　轻应用 → 已安装 → Super Kanban → 使用。

🤖 **也可以交给智能体**　在 MiniMax Code 的本地对话里发这句话。

```text
请从 https://github.com/topmindspace/dsh-super-kanban/releases 找到最新的 minimax-v 正式版，下载 Super Kanban 轻应用 ZIP 和校验文件。校验通过后告诉我版本和权限，等我确认再安装。已有旧版先停下，不要覆盖。
```

<details>
<summary>希望以后能在客户端检查更新？通过作者市场安装</summary>

没有「添加插件市场」入口时，用上方的 Git 导入即可。

在「添加插件市场」填入仓库地址 `topmindspace/dsh-super-kanban`，Git 版本填 `minimax-dist`，拉取目录留空。确认市场名 `topmindspace-super-kanban`，选择 Super Kanban 安装。

这是作者维护的第三方市场。开启「自动同步」可能自动更新本地未修改的插件。只选一种安装方式，避免重名。

</details>

## 升级和卸载

🔄 **从作者市场安装**　管理 → 市场 → 检查更新，按提示点「更新」。

**从 Git 导入或手动安装**　[直接导入](https://code.minimax.cn/docs/miniapp/authors/share)不会自动升级。先备份，再用新版 ZIP 替换旧版。重复导入可能重名。

升级前暂停同步，在「维护与备份 → 备份到文件」选「备份记录和已存文件」。重开后核对旧卡和交付文件，再恢复同步。

<details>
<summary>下载 ZIP、手动安装、回退或卸载</summary>

[下载 ZIP](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.1/super-kanban.zip) · [校验文件](https://github.com/topmindspace/dsh-super-kanban/releases/download/minimax-v0.2.1/super-kanban.zip.sha256) · [交给智能体安装](https://code.minimax.cn/docs/miniapp/authors/quickstart#finished)

1. 两个文件放在同一目录。macOS 运行 `shasum -a 256 -c super-kanban.zip.sha256`，应显示 `OK`。Windows 用 PowerShell 运行 `Get-FileHash -Algorithm SHA256 .\super-kanban.zip`，与校验文件逐位核对。不一致就停止。
2. 完全退出客户端。升级时先把旧的 `super-kanban/` 移到 `plugins/` 之外保留。找不到旧版时先停下。
3. 把解压得到的整个 `super-kanban/` 放入客户端数据目录的 `plugins/`，保留隐藏文件。默认清单为 `~/.minimax/plugins/super-kanban/.minimax-plugin/plugin.json`。重开客户端，登录并启用。
4. 卸载手动版时退出客户端并移走插件目录。要回退，另存最新备份，再恢复旧包和升级前的备份。

</details>

## 从一条回复跟进到验收

以虚构回复“登录按钮已修复，英文界面还没复测”为例。

1. 在已有本地对话右侧点「添加标签页 → 轻应用 → 我的轻应用 → Super Kanban → 使用」。
2. 点「今日 → 会话收件箱 → 提取当前会话」，勾选“复测英文界面”，保存到新卡或原卡。
3. 点「继续此任务 → 追加到对话」，核对草稿后自己发送。完成后在「交付文件」中核对版本，最后验收任务。

[从其他工具建卡](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/LOCAL-TOOLS.md) · [项目拆分、今日重点和复盘](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md)

## 自动跟进和 AI 授权

| 操作 | 何时读取或发送 |
| --- | --- |
| 跟踪此会话 | 默认关闭。开启后在轻应用运行时接收该会话的新动态，关掉收件箱仍会继续 |
| 开启自动发现 | 默认关闭。宿主可能推送各会话的回复。只为单独跟踪或关联在办任务的对话生成本机建议，其余仅处理元数据 |
| 暂停跟踪 | 停止接收并保留提案。页面卸载也会停止跟踪。解除卡片关联不会取消单独开启的跟踪 |
| 检查关联会话有没有更新 | 在最近 50 条里核对时间，选择后读取最新回复。无法回放离线期间的中间轮次 |
| AI 提炼 → 确认提炼 | 每次发送提取的标题和最多 4,000 字符的最新最终回复。手改内容和粘贴的前文不随请求发送 |

跟踪不会自动调用 AI、改卡或验收。要清除会话列表和未保存的提案，返回列表点「清空并停止」。

## 数据与访问权限

- **对话。** `session:read` 覆盖全部用户对话，即使你只点了一条。在「轻应用 → 已安装 → 应用操作 → 查看详情」检查「读取你的对话」。部分版本直接使用权限开关。撤权后可能要到下一次读取才收到拒绝，已保存的卡片仍保留。
- **智能体。** 提炼、排序、拆分和复盘按次确认后通过 `agent:run` 请求宿主，可能使用远程模型和额度。智能体可能有文件、命令和工具权限。看板要求只返回文字、拒绝工具授权并尝试取消工具调用。预授权操作仍可能执行，停止或超时也可能已计费。
- **本机。** 宿主启动 Node 服务，仅在 `127.0.0.1` 提供页面和接口。看板和已存文件写入 `context.dataDir/super-kanban/`。导入会读取所选文件、日志或本机工具历史。轻应用不直接启动外部程序、调用已安装的工具或连接器，不用麦克风或摄像头，不发系统通知，不注册文件扩展名，不跟踪你当前查看的宿主页面。

**同机配对默认关闭。** 要和 DSH 自动同步，打开「维护与备份 → 保持两边更新 → 后台自动同步 → 允许同机配对」。首次配对还要在两端确认同步范围。升级前已有的配对会在开启后恢复。

开关保存在 `context.dataDir/super-kanban/paired-exchange.json`。开启后，轻应用可在应用目录外的 `~/.super-kanban-exchange/` 创建、读写和清理加密交换文件。关闭后不再访问该目录，保留配对关系。需要解绑时，先在两端断开配对，再关闭开关。

## 备份与跨应用迁移

DSH 和 MiniMax Code 默认各自保存。在「更多看板操作 → 维护与备份」按目的选择。

| 目的 | 怎么做 |
| --- | --- |
| 恢复本应用 | 用含已存文件的完整备份。恢复会替换看板。JSON 仅含明文记录 |
| 复制到 DSH | 两端均需支持迁移。在「复制到另一个应用」导出迁移包，到另一端预览并追加 |
| 持续更新 | 同机同账户可在「保持两边更新」用配对码连接两个看板，之后自动同步。跨设备需按顺序传手动同步包。首次包含整个看板的可迁移内容 |

会话关联、设置和删除操作留在原端。备份不含定时设置和简报历史。只导入可信文件。手动导出的 `.skpack` 可选口令加密，忘记口令无法恢复。[迁移与同步步骤](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/WORKFLOWS.md#把进度带到另一个应用)

## 从源码构建

在[本版源码](https://github.com/topmindspace/dsh-super-kanban/tree/minimax-v0.2.1)根目录使用 Node.js `>=22.19.0` 运行。

```sh
npm ci --prefix platform --ignore-scripts
npm run build:minimax --prefix platform
node platform/scripts/check-minimax.mjs
```

成品目录为 `dist/minimax/super-kanban/`，同级有 ZIP 和校验文件。React 和 ReactDOM 的 MIT 许可在 `miniapp/client/`。

## 测试环境

**0.2.0 实测 · MiniMax Code 3.1.30，macOS arm64。** 从手动安装的 beta.13 升级，核对版本、旧任务数量、今日草稿、刷新、停止与重启。两项权限保持「下次询问」。测试账号未显示第三方市场入口。Windows 桌面端和真实模型待验。

早期版本的实测记录

- **MiniMax Code 3.1.30，macOS arm64。** 验证过启动、授权和撤权、与 DSH 双向同步、向 DSH 传输 512 MiB 附件、回退和升级。测试账号的最近会话列表为空，带回复的场景用合成数据验证，未调用真实模型。
- **MiniMax Code 3.1.29，macOS arm64。** 验证过独立窗口、会话侧栏、单会话跟踪、提炼和 JSON 恢复。

宿主需支持 `node:sqlite` 和[回环认证](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps/blob/main/docs/runtime.md#loopback-authentication)。启动时如果宿主允许无凭据的本机请求，看板会关闭服务。[常见问题](https://github.com/topmindspace/dsh-super-kanban/blob/main/docs/TROUBLESHOOTING.md)
