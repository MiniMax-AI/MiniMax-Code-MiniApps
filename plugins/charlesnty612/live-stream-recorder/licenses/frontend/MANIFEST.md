# 前端打包依赖许可审计（dist-miniapp / Mini App 客户端载荷）

本清单的审计对象是**真正被打进前端产物**的第三方库，不是 package.json 的开发依赖。
版本取自 `web/node_modules/<pkg>/package.json`，许可证与版权行取自同目录 `license` 字段与
LICENSE 文件原文；出现证据来自一次仅用于审计的 sourcemap 构建（`vite build --sourcemap`，
产物放在被 gitignore 的 `.review-logs/audit-build`，**不随包分发**）中各 `.js.map` 的
`sources` 列表均含 `node_modules/<pkg>/...`。

| 组件 | 版本 | 许可证 | 版权行（原文） | 许可文本落点 | 产物证据 |
| --- | --- | --- | --- | --- | --- |
| vue | 3.5.45 | MIT | Copyright (c) 2018-present, Yuxi (Evan) You | `licenses/frontend/vue/LICENSE` | umbrella 包；LICENSE 覆盖下列 @vue/* 运行时包 |
| @vue/runtime-core | 3.5.45 | MIT | Copyright (c) 2018-present, Yuxi (Evan) You | `licenses/frontend/vue--runtime-core/LICENSE` | sourcemap sources |
| @vue/runtime-dom | 3.5.45 | MIT | Copyright (c) 2018-present, Yuxi (Evan) You | `licenses/frontend/vue--runtime-dom/LICENSE` | sourcemap sources |
| @vue/reactivity | 3.5.45 | MIT | Copyright (c) 2018-present, Yuxi (Evan) You | `licenses/frontend/vue--reactivity/LICENSE` | sourcemap sources |
| @vue/shared | 3.5.45 | MIT | Copyright (c) 2018-present, Yuxi (Evan) You | `licenses/frontend/vue--shared/LICENSE` | sourcemap sources |
| vue-router | 4.6.4 | MIT | Copyright (c) 2019-present Eduardo San Martin Morote | `licenses/frontend/vue-router/LICENSE` | sourcemap sources |
| naive-ui | 2.45.3 | MIT | Copyright (c) 2021 TuSimple | `licenses/frontend/naive-ui/LICENSE` | sourcemap sources |
| @vicons/ionicons5 | 0.13.0 | MIT | 包内未随附 LICENSE 文件；package.json license=MIT，author=07akioni | `licenses/frontend/vicons--ionicons5/LICENSE` | sourcemap sources（34 个图标模块） |
| @css-render/plugin-bem | 0.15.14 | MIT | 包内未随附 LICENSE 文件；package.json license=MIT，author=07akioni | `licenses/frontend/css-render--plugin-bem/LICENSE` | sourcemap sources |
| @css-render/vue3-ssr | 0.15.14 | MIT | 包内未随附 LICENSE 文件；package.json license=MIT | `licenses/frontend/css-render--vue3-ssr/LICENSE` | sourcemap sources |
| css-render | 0.15.14 | MIT | 包内未随附 LICENSE 文件；package.json license=MIT，author=07akioni | `licenses/frontend/css-render/LICENSE` | sourcemap sources |
| vdirs | 0.1.8 | MIT | 包内未随附 LICENSE 文件；package.json license=MIT，author=07akioni | `licenses/frontend/vdirs/LICENSE` | sourcemap sources |
| vooks | 0.2.12 | MIT | Copyright (c) 2020 07akioni | `licenses/frontend/vooks/LICENSE` | sourcemap sources |
| vueuc | 0.4.66 | MIT | Copyright (c) 2020 07akioni | `licenses/frontend/vueuc/LICENSE` | sourcemap sources |
| evtd | 0.2.4 | MIT | Copyright (c) 2020 07akioni | `licenses/frontend/evtd/LICENSE` | sourcemap sources |
| seemly | 0.3.10 | MIT | Copyright (c) 2024 07akioni | `licenses/frontend/seemly/LICENSE` | sourcemap sources |
| treemate | 0.3.11 | MIT | Copyright (c) 2020 07akioni | `licenses/frontend/treemate/LICENSE` | sourcemap sources |
| async-validator | 4.2.5 | MIT | Copyright (c) 2014-present yiminghe | `licenses/frontend/async-validator/LICENSE.md` | sourcemap sources |
| lodash-es | 4.18.1 | MIT | Copyright OpenJS Foundation and other contributors | `licenses/frontend/lodash-es/LICENSE` | sourcemap sources |
| date-fns | 4.4.0 | MIT | Copyright (c) 2021 Sasha Koss and Lesha Koss | `licenses/frontend/date-fns/LICENSE.md` | sourcemap sources |
| @emotion/hash | 0.8.0 | MIT | Copyright (c) Emotion team and other contributors | `licenses/frontend/emotion--hash/LICENSE` | sourcemap sources |
| @juggle/resize-observer | 3.4.0 | **Apache-2.0（非 MIT）** | `Copyright 2019 JUGGLE LTD`（LICENSE 原文附录） | `licenses/frontend/juggle--resize-observer/LICENSE` | sourcemap sources（23 个模块）；`dist-miniapp/miniapp/client/assets/index-*.js` 命中 `ResizeObserver` |

## 非 MIT 组件

- **@juggle/resize-observer 3.4.0 — Apache-2.0**。这是唯一非 MIT 的前端打包依赖，
  按实际许可证随包提供 Apache-2.0 原文；未标成 MIT。影响：Apache-2.0 要求保留许可与
  版权声明、标明修改（本项目未修改其源码），并在 NOTICE 中列出；本清单与根 NOTICE 已满足。

## 许可文本缺失的包

5 个包（@css-render/plugin-bem、@css-render/vue3-ssr、@vicons/ionicons5、css-render、vdirs）
在 node_modules 内未随附 LICENSE 文件；其 `package.json` 的 `license` 字段均为 `MIT`。
这些包的 `licenses/frontend/<pkg>/LICENSE` 为标准 MIT 文本，版权行取自 `package.json` 的
`author` 字段并与同作者（07akioni）的相邻包保持一致。

## 归属说明

这些前端库是**随包分发的客户端载荷**，因此写入 NOTICE 与 `licenses/frontend/`。
README 的 References / 引用一节只讲按需下载引擎所链接的组件（rust-srec、Uncut），
不包含本节内容。

## 目录名与 npm 包名的映射

社区包校验要求路径段只含 `[A-Za-z0-9._-]`，因此带 scope 的包目录用 `--` 代替 `@scope/`：
`@vue/runtime-core` → `vue--runtime-core`，`@css-render/plugin-bem` → `css-render--plugin-bem`，`@juggle/resize-observer` → `juggle--resize-observer`。上表「组件」列仍为真实 npm 包名。
