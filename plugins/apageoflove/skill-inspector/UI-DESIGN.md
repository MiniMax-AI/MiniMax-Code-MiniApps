# Skill Inspector 界面说明

[使用说明](./README.zh-CN.md) · [English](./README.md) · [图标](./ICON-DESIGN.md)

## 侧栏里先看什么

发现数包括文件跳过提示。例如 59 条结果里可能有 56 条只是二进制文件没读。**发现列表** 按级别和规则分组，默认折叠提示；另两类展开，先列出位置和命中内容。点开一条才显示原文。针对指令文本，还要保留上下文，让读者分得清示例和要求。

**概览** 中的文件数和 **覆盖明细** 的条目数口径不同。前者只数文件，后者按原因分组，还可能列出跳过的目录。每组最多显示 50 项。命令按类型合并，域名和包外路径各自去重；每张清单先列 5 行，每行可查看最多 20 个来源文件。展开只改变视图，不改导出的数据。

**差异与历史** 用同一套分组显示新增、消失和变更。列表中路径是打开报告的按钮，星标负责收藏，垃圾桶负责快捷删除。关键词、来源、日期和只看收藏一起决定全选范围。改筛选条件立即清空选择，在新结果返回前禁用选择；翻页保留选择。批量操作条贴在标签栏下方。

标签栏吸顶，状态条吸底。最近一次单删或批删可以在 10 秒内撤销。清空全部和会删除报告的保留上限调整需要确认，不能撤销。标题旁的信息图标用 `aria-label` 和 `title` 标作“简介”。

## 布局和键盘

- 1280px 下概览三列并排。620px 侧栏改成单列，输入框和扫描按钮仍同排。390px 下表单上下排列，级别、规则各占一行。
- 历史行依次是复选框、路径、星标、删除，第二行是来源、本地扫描时间和非零计数。长路径单行省略，`title` 保留全文。
- 使用系统字体，正文 14px，元数据和等宽代码 13px，标题和级别数字 24px。普通控件高 36px，粗指针环境为 44px。键盘焦点环 2px。遵循 `prefers-reduced-motion`。
- 级别同时用文字和色点标出。计数不用颜色表达含义，星标状态由空心或实心区分。错误文字、无效输入边框和确认框左边线使用 `--review`。

## 颜色

变量定义在 [styles.css](./miniapp/client/styles.css)。两套配色共用布局，跟随系统浅深色设置。

### 浅色

| 变量 | 颜色 |
| --- | --- |
| `--bg` | `#FFFFFF` |
| `--surface` | `#FFFFFF` |
| `--surface-2` | `#F4F4F4` |
| `--surface-hover` | `#F4F4F4` |
| `--surface-pressed` | `#E8E8E8` |
| `--surface-disabled` | `#F4F4F4` |
| `--text` | `#1A1A1A` |
| `--muted` | `#5C5C5C` |
| `--disabled-text` | `#767676` |
| `--line` | `#E0E0E0` |
| `--control-line` | `#8C8C8C` |
| `--control-line-hover` | `#5C5C5C` |
| `--primary` | `#1A1A1A` |
| `--on-primary` | `#FFFFFF` |
| `--primary-hover` | `#000000` |
| `--primary-pressed` | `#333333` |
| `--focus-ring` | `#1A1A1A` |
| `--review` | `#B42318` |
| `--watch` | `#7F6000` |
| `--note` | `#5C5C5C` |

### 深色

| 变量 | 颜色 |
| --- | --- |
| `--bg` | `#1A1A1A` |
| `--surface` | `#242424` |
| `--surface-2` | `#262626` |
| `--surface-hover` | `#2E2E2E` |
| `--surface-pressed` | `#383838` |
| `--surface-disabled` | `#242424` |
| `--text` | `#ECECEC` |
| `--muted` | `#A8A8A8` |
| `--disabled-text` | `#8C8C8C` |
| `--line` | `#3A3A3A` |
| `--control-line` | `#7A7A7A` |
| `--control-line-hover` | `#A8A8A8` |
| `--primary` | `#ECECEC` |
| `--on-primary` | `#1A1A1A` |
| `--primary-hover` | `#FFFFFF` |
| `--primary-pressed` | `#CFCFCF` |
| `--focus-ring` | `#ECECEC` |
| `--review` | `#FF7B72` |
| `--watch` | `#D4A72C` |
| `--note` | `#A8A8A8` |

### 禁止项

页面不从远端加载字体、图标、脚本或统计服务。不用渐变或阴影区分操作状态，不把用户报告、真实凭据或会话截图当作演示数据。

## 回归检查

[概览与发现](./tests/visual/overview-browser-check.mjs) 检查窄屏布局、折叠和文字对比；[历史记录](./tests/visual/history-browser-check.mjs) 检查筛选、跨页选择、删除与撤销。两者都运行真实的本地 Node 服务，用独立目录里的合成数据，不访问桌面客户端的历史。

设计参考：[Google Gemini 的 gemini-frontend-design](https://github.com/google-gemini/demolab/tree/main/skills/gemini-frontend-design)（Apache-2.0）。没有引入它的脚本或运行时资源。
