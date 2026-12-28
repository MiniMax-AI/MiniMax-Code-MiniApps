# UI 动效模式库（`ui-motion-library`）

32 个 UI 交互与动效模式的参考库。每个模式都带一份**可运行的演示**、**可直接复制的 HTML / CSS /
JavaScript**，以及两条判断依据：何时用、注意什么。

[English](README.md)

## 它能做什么

- **32 个模式、7 个分类**：入场与出场、悬停与按压、导航与切换、加载与进度、反馈与通知、数据与表单、招牌手法（CSS 滚动驱动揭示、字符扰动、流光描边）
- **全局缓动曲线编辑器**：拖动两个三次贝塞尔控制点，所有标注「跟随全局曲线」的演示会同时重新配速；旁边是时长滑块（80–800ms）与 5 个曲线预设（标准 / 缓入 / 缓出 / 对称 / 线性）
- 每个模式的 **HTML / CSS / JS** 一键复制
- **分类过滤、关键词搜索、全部重播**
- **浅色 / 深色主题**跟随系统，可手动覆盖
- **尊重 `prefers-reduced-motion`**：规则会穿透到每个演示的 Shadow DOM，`requestAnimationFrame`
  驱动的演示直接落到最终状态；工具栏里另配手动开关

每个演示运行在独立的 Shadow DOM 中，样式互不污染；复制出去的代码可直接用于你自己的项目。

## 安装

把本目录（含隐藏的 `.minimax-plugin/`）复制到 MiniMax Code 插件目录，命名为
`ui-motion-library/`（默认 `~/.minimax/plugins/ui-motion-library/`，具体路径见根 README 的
Install 一节）。重启 MiniMax Code，然后让 Agent「打开 UI 动效模式库」。

## 测试环境

- MiniMax Code 3.1.29，Windows 11（10.0.26200，64 位）。本包从该目录安装、发布到宿主运行时，并在应用内打开。
- 客户端验收覆盖：首屏渲染（32 张模式卡片、7 个分类分区、语义化标题与控件）、JavaScript 驱动的演示（数字滚动收敛到 12,840、字符扰动还原原文、徽标 3 → 4）、折叠面板与抽屉开合、标签指示器位移、代码面板切换、复制到剪贴板。
- 全局控制验证：曲线预设改写了页面上的 `--mo-ease`；时长滑块经真实键盘操作从 320ms 变为 520ms；分类过滤生效；搜索「滑入」精确命中 3 张卡片；减少动效开关置位 `data-reduce="true"`；主题切换后浅色渲染正确。
- 验收期间页面控制台无报错，无请求失败。
- 未验证：macOS 与 Linux 客户端，以及 3.1.29 之前版本的行为。

## 数据与访问

- 文件：Node 入口启动时只读取本包自己的 `miniapp/client/index.html`；不写文件，也不读取包外任何文件。
- 网络：无。页面不加载任何外部资源、不发起任何请求，标记、样式、脚本与图标全部在本包内。
- 进程：不启动任何子进程。
- Agent 运行：不使用。未声明 `permissions.agent` 权限，也不会调用 Agent。
- 读取会话：不使用。未声明 `permissions.session` 权限。
- 调用的工具与连接器：无。未声明 `permissions.tool` / `permissions.connector` 权限。
- 麦克风、摄像头、通知：均不使用。
- 宿主导航读取：不使用。
- 处理的文件扩展名：无。
- 状态：页面仅在浏览器 `localStorage` 的 `ui-motion-library.v1` 下保存视图偏好（时长、缓动曲线、主题、当前分类、搜索词、减少动效偏好）。本包不保留服务端状态，也不写入 `context.dataDir`。
- 权限：`miniapp/miniapp.json` 未声明任何权限项，因为本包不调用任何宿主 API。

## 文件清单

```text
.minimax-plugin/plugin.json   插件清单
package.json                  Mini App 声明
catalog.json                  供仓库根 README 表格生成的目录条目
miniapp/miniapp.json          负载根目录、Node 入口、页面路由
miniapp/client/index.html     /dashboard 提供的页面
miniapp/client/client-api.ts  页面 API 的类型声明；运行时不加载
miniapp/node/server.mjs       Node 入口：start(context) → { dispose }
miniapp/node/miniapp-api.ts   运行时上下文的类型声明
icon.png                      插件图标
LICENSE                       MIT
```

## 许可证

[MIT](./LICENSE)