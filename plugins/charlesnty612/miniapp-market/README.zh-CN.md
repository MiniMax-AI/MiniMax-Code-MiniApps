# MiniApp 市场（`miniapp-market`）

[English](README.md) | 简体中文

MiniApp 市场是运行在 MiniMax Code 桌面端里的一个 Mini App。它列出已经合入
[`MiniMax-AI/MiniMax-Code-MiniApps`](https://github.com/MiniMax-AI/MiniMax-Code-MiniApps) 的社区
MiniApp，在安装前把每个插件要什么权限、需要多新的客户端、自带哪些能力摆出来，然后在本机完成安装、
更新、卸载和回滚。对 Agent 说「打开 MiniApp 市场」，页面就会在 `/market` 打开。

## 功能

- **发现已合入的社区目录。** 解析上游生成的两张目录表格 —— 中文在 `README.zh-CN.md`，英文在
  `README.md`，各自夹在 `<!-- miniapps-catalog:start -->` 与 `<!-- miniapps-catalog:end -->` 标记之间
  —— 再按插件 id 合并：先按中文表顺序排列，只在英文表出现的条目追加在后。每一行都会用该插件自己的
  `.minimax-plugin/plugin.json` 和 `miniapp/miniapp.json` 补全，并缓存 15 分钟到
  `context.dataDir/cache/catalog.json` 作为离线回退与二次读取缓存。每次打开市场页面都会直接向仓库
  拉取最新目录（也可以随时点击顶栏的 **拉取最新源** 按钮手动同步）；若远端不可达且本地存在缓存，则
  自动回退到缓存并给出提示。图标只从插件自己的仓库路径读取（`.png`、`.jpg`、`.jpeg`、`.webp`），
  缓存在 `context.dataDir/cache/icons/`。
- **安装前先看清它要什么。** 详情抽屉会列出插件声明的每一项权限并标注风险等级（高 / 中 / 低）、
  根据清单推算出的最低 MiniMax Code 版本、自带能力的数量（Skills、MCP 服务、Agent、应用、钩子、
  Host 绑定），以及插件自己的中英文 README。README 里的 `数据与访问` 小节（同时也识别 `数据与权限`、
  `隐私与数据安全` 与英文标题 `Data & access` 等常见别名）会被单独抽出来，作为高亮提示重复在正文
  之前；`测试环境` / `Tested environment` 也同样展示。两个摘要卡片会随当前选中的中英文 README 标签
  同步切换语言并渲染为 Markdown，让你最先读到的就是数据与访问说明。
- **只下载一个插件目录，而不是整仓库。** 有 git 时，它在 `context.dataDir/repo-cache` 里做一次
  不要 blob、只要 1 层历史、不检出工作区的稀疏克隆，把 `sparse-checkout` 只指向
  `plugins/<author>/<plugin-id>`，检出该路径后仅复制这一个目录。git 不可用或下载失败时，同一次安装
  会退回到 GitHub REST 目录树加 `raw.githubusercontent.com` 逐文件下载。设置面板可以把方式固定为
  `auto`、`git` 或 `api`。
- **管理本机安装。** 安装、更新、回滚都会先在目标旁边暂存新内容、校验通过，再用目录重命名换上；卸载
  则是先备份、把目录改名挪开再删除。任何会替换或删除已装插件的操作，都会先把现状备份到
  `context.dataDir/backups/<pluginId>/<backupId>/`（`payload/` 加 `meta.json`）。回滚就是恢复其中
  一份备份，恢复前还会为当前安装再存一份安全备份。每个插件保留的备份数可配置（1–20，默认 5）。
  插件变更限制在已验证的宿主配置：Windows 上的 MiniMax Code 3.1.26 及以上版本（其他平台返回
  `403 HOST_UNSUPPORTED`）。
- **保护自己，并提示即时生效变更。** `miniapp-market` 拒绝安装、覆盖、卸载或回滚它自己
  （`403 SELF_PROTECTED`）；每次改动都会在 `context.dataDir/pending-restart.json`（文件名保留以保持
  接口兼容）记一条近期变更，页面据此显示可手动关闭的「轻应用已更新」提示条 —— 变更已即时保存并
  立即生效，无需重启 MiniMax Code（若被更新的轻应用正在运行，重新打开即可加载新版本），并引导你
  前往「轻应用」页面。服务端要求显式确认：不带 `confirmPermissions: true` 不能安装，不带
  `confirm: true` 不能卸载，回滚则必须指定具体的 `backupId`。

所有内容都在 `/market` 这一个页面上：**发现**（完整社区目录，支持搜索、分类与权限筛选）、
**已安装**（本机实际存在的插件，包括目录里已不再列出的）、**可更新**（已装版本落后于目录的）、
**备份**（全部已存备份，可恢复或删除）。

## 安装

1. 把 `miniapp-market/` 整个目录（包括隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 的插件目录，
   目录名保持 `miniapp-market`，例如 `~/.minimax/plugins/miniapp-market/`。
   （或在 MiniMax Code 3.1.11+ 的插件页点击 **创建 → Mini App → 从 Git 仓库导入**，直接粘贴 `https://github.com/charlesnty612/miniapp-market`。）
2. 打开 MiniMax Code 左侧「轻应用」页面即可使用（较旧版本的 MiniMax Code 若未立即识别手动复制的插件，可重启一次客户端）。
3. 对 Agent 说「打开 MiniApp 市场」（或 "Open MiniApp Market"）。

MiniApp 市场写入的插件目录按以下顺序解析：设置里的 `customPluginsDir`、宿主围绕 `pluginRoot` 的
布局、从 `context.dataDir` 向上寻找与 `config.yaml` 或 `v2/` 并列的 `plugins/`、最后才是
`~/.minimax/plugins`。设置里会显示解析出的路径、由哪条规则选中、以及有没有找到 git，`customPluginsDir`
字段可以覆盖这个选择。

## 一次安装的过程

1. 页面拉取插件详情，其中带着 README、权限和最低版本。
2. 确认弹窗再次列出最低版本和权限清单；确认后发出带 `confirmPermissions: true` 的
   `POST /api/install`。
3. 安装器下载到 `<pluginsDir>/.miniapp-market-stage-<pluginId>-<随机串>/`，校验清单、UTF-8、可移植
   路径、无符号链接，以及最多 1024 个文件 / 单文件 16 MiB / 合计 64 MiB 的上限；已有安装则先备份，
   再用重命名换目录。
4. 结果返回 `restartRequired: false`（保留用于兼容旧接口的旧字段），顶部绿色提示条会保留到你手动关闭，提示变更已立即生效、无需重启并可前往「轻应用」页面（运行中的轻应用重新打开即可加载新版本）。

## 测试环境

- **MiniMax Code 3.1.26，Windows 11**，Node.js 24.22.0，git 2.55.0.windows.3。
- `miniapp/miniapp.json` 声明了 `"engines": { "mcode": ">=3.1.26" }`，因此更旧的宿主会屏蔽本轻应用。
  由于市场会直接写入宿主插件目录，这个下限取自已实测完整安装/更新/回滚流程的最旧宿主版本
  （Windows 11 + 3.1.26），而不是更低的 `surface.window` 要求。插件变更在运行时还要求 Windows，
  其他平台返回 `403 HOST_UNSUPPORTED`（仍可浏览）。
- 上游契约校验：在 `MiniMax-AI/MiniMax-Code-MiniApps` 仓库的
  `plugins/charlesnty612/miniapp-market/` 路径下运行 `scripts/validate.mjs`（`npm run check`），
  结果为 **0 错误、0 警告通过**。
- 自动化测试套件（`npm test` -> `node --test tests/*.test.mjs`，在 Node.js 24.22.0 / Windows 11 上运行）：**共 31 个套件 214 项测试 —— 213 项通过、0 项失败、1 项跳过**（`validateStagedPackage` 的大小写冲突用例因本地 NTFS 不区分大小写而自动跳过）：
  - `tests/catalog-parser.test.mjs`（76 项）：目录表解析、中英合并、权限归一化与风险等级、最低版本推算、围栏代码块感知的 `Data & access` / `Tested environment` / `数据与访问` / `测试环境` 抽取及双语 `readme.sections`、缓存 TTL、离线回退、图标磁盘缓存。
  - `tests/client-helpers.test.mjs`（7 项）：零 DOM 前端权限解析及前后端风险等级一致性、中英文 i18n 键值对齐、轻应用无需重启提示文案、后端错误码文案完整性。
  - `tests/config-and-local.test.mjs`（67 项）：URL 校验、`fetchText` 字节上限与 BOM 剥离、请求体限制、原子写入、四级插件目录解析、设置脱敏、重启待办、SemVer 比较、已装插件扫描、备份创建/列表/裁剪/删除、包清单宿主版本下限。
  - `tests/installer.test.mjs`（33 项）：暂存包校验、本地真实 `git` 稀疏检出（`--filter=blob:none --no-checkout --depth=1 --sparse`）、GitHub API 目录树 + raw 回退、限流与普通 403 区分映射、拒绝不可信目录 URL 覆盖、自我保护、未验证平台变更守卫（`403 HOST_UNSUPPORTED`）与并发锁（`409 MUTATION_BUSY`，含 `clearRepoCache`）。
  - `tests/server-http.test.mjs`（31 项）：回环 `start(context)` 完整 HTTP 往返，覆盖 `/market`、静态资源白名单（含 `permissions.js`）、`HEAD` 空响应体、`/api/bootstrap`、`/api/catalog`、`/api/plugin/:id`、`/api/install` 显式确认、更新 → 备份 → 回滚（`BACKUP_NOT_FOUND`）→ 卸载 → 删备份、未验证平台变更守卫（`403 HOST_UNSUPPORTED`）、令牌脱敏、清缓存、横幅关闭及 `dispose()` / `AbortSignal` 关闭。
- **早期桌面端人工实测（Windows 11，MiniMax Code 3.1.25，早于 3.1.26 下限）**：已在桌面端安装并打开 `/market`，实测通过
  打开即实时拉取与「拉取最新源」手动同步、搜索与分类/权限筛选、中英文 README 及「数据与访问」摘要
  渲染、安装确认流程，以及变更后顶部提示条跳转「轻应用」页面。
- **宿主侧安装/更新/回滚实测（Windows 11，MiniMax Code 3.1.26）**：在一个已有 10 个本地插件的宿主
  profile 上先记录全部插件目录的 SHA-256 基线，再用市场安装社区插件 `pomodoro-sit-timer`（v1.0.0，
  git 下载），用本地双版本 fixture 更新到 v1.0.1（API 下载，备份 `reason: update`），回滚到 1.0.0
  （安全备份 `reason: rollback`），最后卸载。宿主自己的 MiniApps 列表实时识别到了新插件、更新后的
  显示名，并在回滚后恢复（均在 1.5 秒内反映，无需重启 MiniMax Code）；原 10 个插件的文件树哈希全部
  `IDENTICAL`，卸载后无暂存残留，插件状态数据库也无测试插件记录。
- **支持范围与未验证项**：安装、更新、卸载与回滚仅限 Windows 上的 MiniMax Code 3.1.26 及以上版本
  （已在 Windows 11 + 3.1.26 完整实测）。更旧的宿主（含 3.1.20–3.1.25）会被 `engines.mcode` 下限屏蔽，
  非 Windows 平台会在运行时收到 `403 HOST_UNSUPPORTED`；macOS / Linux 行为仍未实测。

## 数据与权限

- **声明的宿主权限：无。** `miniapp/miniapp.json` 既没有 `permissions`，也没有任何旧版 `*Access`
  字段。因此本 Mini App 不运行 Agent 回合、不读取也不监听你的会话、不调用 MCP 或 Connector 工具、
  不使用麦克风 / 摄像头 / 通知、也不读取你当前位于宿主的哪个界面。页面只用到
  `window.miniapp.host.ui` 跟随宿主主题与语言、点击按钮时尝试调用
  `window.miniapp.host.navigation.open({ id: 'miniapps' })`（若当前宿主返回 `UNSUPPORTED_TARGET` /
  `TARGET_UNAVAILABLE` / `INVALID_ARGUMENTS`，则平滑弹出引导提示请用户从侧边栏进入「轻应用」页面）、
  以及可选的 `window.miniapp.window` 把页面弹出为独立窗口或收回面板。
- **`context.dataDir` 内读写的文件：**
  - `settings.json`（以 `0o600` 模式写入）：下载方式、备份数量、三个基础地址、可选的自定义插件目录，
    以及你在设置里填的 GitHub PAT。接口从不返回该令牌，只返回 `hasGithubToken`；服务端所有对外错误
    信息都会先抹掉它。在 Windows 上系统只把 POSIX 权限位当参考（`stat` 该文件会看到 `0o666`），
    那里真正起保护作用的是用户目录 ACL，而不是这个模式位。
  - `pending-restart.json`：记录用于展示顶部变更提示条的近期安装/更新/卸载/回滚动作（文件名以及旧的 `restartRequired` 字段为向后兼容保留，该字段恒为 `false`）。
  - `cache/catalog.json` 与 `cache/icons/*`：补全后的目录与下载的图标。
  - `repo-cache/`：用于取单个插件目录的稀疏 git 检出。
  - `backups/<pluginId>/<backupId>/`：`payload/`（插件目录副本，不含 `node_modules`）和
    `meta.json`。
- **`context.dataDir` 之外读写的文件：** 已装本地插件位于宿主数据目录下的 `plugins/<pluginId>/`
  （标准 profile 即 `~/.minimax/plugins/<pluginId>/`）。Mini App 公开 API 没有暴露插件管理接口，
  因此市场直接管理这个本地插件目录，沿用宿主本地插件的目录布局；在 MiniMax Code 3.1.26 上宿主会监听
  该目录并自动重扫，无需重启。程序会读它的 `.minimax-plugin/plugin.json` 与 `miniapp/miniapp.json`，
  用于报告已装版本、区分升级与重装。安装、更新、卸载、回滚随后会替换、删除或恢复这个目录 —— 只在
  上面说的显式确认之后，且总是先自动备份，用目录重命名完成替换而不做原地改写（安装、更新、回滚
  会先在目标旁边暂存新内容）。同目录下临时的 `.miniapp-market-stage-*` 与 `.miniapp-market-old-*`
  目录在结束后会被清理。插件目录按上面四级顺序解析；设置里会显示解析结果和它的来源，若宿主
  profile 把插件放在别处，可用 `customPluginsDir` 纠正。
- **网络主机：** 默认是 `raw.githubusercontent.com`（目录表、清单、README、图标以及逐文件下载）、
  `api.github.com`（API 兜底用的 REST 目录树）、`github.com`（git 远端），都指向
  `MiniMax-AI/MiniMax-Code-MiniApps`。三者都可以在设置里改（`rawBaseUrl`、`apiBaseUrl`、
  `gitCloneUrl`）。若填了 GitHub PAT，它只作为 bearer 令牌出现在 `api.github.com` 的目录树请求上，
  逐文件下载只带 User-Agent。没有任何第三方统计、埋点或 CDN 资源 —— 页面只加载自己的 `index.html`、
  `styles.css`、`app.js`、`i18n.js` 与 `permissions.js`，远端地址一律由你配置的基础地址拼出，绝不取自目录内容。
- **启动的子进程：** 只会调用 `git`，通过 `execFile` 传参数组，`windowsHide: true`、
  `GIT_TERMINAL_PROMPT=0`，从不经过 shell，命令行里也不会拼入用户输入：`git --version`
  （探测可用性，5 秒）、`git clone --filter=blob:none --no-checkout --depth=1 --sparse
  <gitCloneUrl> <repo-cache>`（180 秒）、`git -C <repo-cache> remote set-url origin
  <gitCloneUrl>`、`git -C <repo-cache> fetch --depth=1 origin main`（120 秒）、`git -C <repo-cache>
  sparse-checkout set --cone <plugins/author/id>`、`git -C <repo-cache> checkout -f FETCH_HEAD`
  （首次 fetch 失败时用 `HEAD`）。git 不可用时走 HTTPS API 兜底；若把方式固定为 `git`，则直接以
  `GIT_UNAVAILABLE` 失败，不会悄悄换路。
- **浏览器存储：** 只有界面偏好，存在两个 `localStorage` 键里 —— `miniappMarket.view.v1`
  （当前标签页、搜索词、分类与权限筛选）和 `miniappMarket.prefs.v1`（主题、语言，以及是否由你手动
  指定），在 `visibilitychange` 变为隐藏时以及 `pagehide` 时写入。没有目录数据、没有插件数据、
  没有令牌。

## 已知限制

- **运行中的轻应用需重新打开**：写入 `<pluginsDir>` 的安装、更新、卸载与回滚变更已立即生效，
  无需重启 MiniMax Code；但若目标轻应用当前正处于打开状态，需要重新打开它以加载新版本（较旧版
  本的 MiniMax Code 可能仍需重启才能加载新复制的插件）。页面会保留可关闭的提示条直至手动忽略。
- **Windows 文件占用：** 目标 MiniApp 正在 MiniMax Code 里打开时，替换或删除它的目录会失败，请求
  返回 `409 PLUGIN_IN_USE`（提示先关闭该 MiniApp），原有内容保持不动。
- `miniapp-market` 按设计不能安装、覆盖、卸载或回滚它自己。
- 每次打开页面会自动向社区仓库实时拉取最新源（`?refresh=1`），顶栏的 **拉取最新源** 按钮也会随时发起同步；
  15 分钟磁盘缓存作为离线回退使用。社区仓库不可达时会返回上一次缓存并带 `staleWarning`；完全没有
  缓存时目录请求以 `502` 失败。
- API 兜底受 GitHub 未认证限流影响（`429 GITHUB_RATE_LIMITED`），在设置里填 PAT 可以提高额度。
- 暂存包违反打包契约会被拒绝：最多 1024 个文件、单文件 16 MiB、合计 64 MiB、路径为可移植 ASCII、
  无符号链接、两份清单 `schemaVersion` 为 1、`package.json` 的 `mcode.schemaVersion` 为 2，且
  `plugin.json` 的 `name` 必须等于请求的插件 id。

## 文件结构

```text
.minimax-plugin/plugin.json  插件清单（名称、版本、图标、分类、示例问法）
package.json                 Mini App 声明（mcode.schemaVersion 2）
miniapp/miniapp.json         载荷根目录、Node 入口、/market 路由、窗口尺寸、engines.mcode
miniapp/client/              页面：index.html、assets/styles.css、assets/app.js、assets/i18n.js、assets/permissions.js
miniapp/client/client-api.ts 页面 API（window.miniapp）的类型声明，运行时不加载
miniapp/node/server.mjs      Node 入口：start(context) -> { dispose }，静态页面与 /api 路由
miniapp/node/config.mjs      设置、插件目录解析、原子写入
miniapp/node/catalog-service.mjs  目录解析、权限风险、最低版本、README 小节
miniapp/node/installer.mjs   稀疏检出与 API 下载、暂存、校验、替换、回滚
miniapp/node/local-plugins.mjs    已装插件扫描、SemVer 比较、备份存储
miniapp/node/http-utils.mjs  fetch 封装、URL 校验、JSON 响应
miniapp/node/miniapp-api.ts  运行时上下文的类型声明（运行时不加载）
tests/                       Node 内置测试套件（`catalog-parser`、`client-helpers`、`config-and-local`、`installer`、`server-http`）
catalog.json                 上游目录生成器读取的条目
icon.png                     插件图标
```

## 许可证

[MIT](./LICENSE)
