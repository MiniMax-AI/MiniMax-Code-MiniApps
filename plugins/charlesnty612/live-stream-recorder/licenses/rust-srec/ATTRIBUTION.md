# rust-srec（mesio 下载/修复管线）许可与归属

本目录随桌面安装包（MSI / NSIS）分发，收录本项目**实际链接进二进制**的 rust-srec 组件的许可材料。
本文件中的许可文本均为**上游原文**，未作任何改写；本项目未自编许可条款。

## 上游来源

| 项 | 值 |
| --- | --- |
| 仓库 | https://github.com/hua0512/rust-srec |
| 固定 commit | `dcdb80ee607ff6a991e5ddd86a0084a01bd945ac`（2026-09-19，chore: update deps） |
| 引入位置 | `crates/biliup-cli/Cargo.toml:21-29`（`rev` 固定，跟随 `Cargo.lock`） |
| 上游作者 | `hua0512`（工作区 `Cargo.toml` 的 `authors`） |
| 版权归属 | `Copyright (c) 2025 the rust-srec project authors`（上游 `LICENSE` 原文） |
| 上游许可声明 | `license = "MIT OR Apache-2.0"`（工作区 `Cargo.toml`），7 个包均 `license.workspace = true` 继承 |
| 上游 NOTICE | **不存在**（该 commit 下 `NOTICE` 为 404），故无从收录；如上游后续补齐，应同步收录 |

## 实际链接的 7 个包（均继承 `MIT OR Apache-2.0`）

| 包名 | 上游路径 |
| --- | --- |
| `mesio-engine` | `crates/mesio` |
| `flv-fix` | `crates/flv-fix` |
| `hls-fix` | `crates/hls-fix` |
| `hls` | `crates/hls` |
| `flv` | `crates/flv` |
| `pipeline-common` | `crates/pipeline-common` |
| `ts` | `crates/ts` |

## 双许可与本次分发选择

上游为 **MIT 或 Apache-2.0 二者择一**（`MIT OR Apache-2.0`）。
本项目按 Apache-2.0 的要求提供完整合规材料，因此**同时收录两份原文**：

- `LICENSE-APACHE-2.0.txt` —— Apache License 2.0 官方原文（取自 https://www.apache.org/licenses/LICENSE-2.0.txt），
  满足 Apache-2.0 第 4(a) 条「随分发提供许可副本」；
- `LICENSE-MIT.txt` —— 上游 `LICENSE` 原文（含版权行），保留上游既有许可，不因选择 Apache-2.0 而丢弃。

## 本项目修改声明

**本项目未修改 rust-srec 的任何源码**：组件以 git 依赖形式按固定 `rev` 原样构建链接，
未打补丁、未 vendor 改写、未删除其版权与许可声明。
（依据：`crates/biliup-cli/Cargo.toml` 仅声明 `git = ... rev = ...`，仓库内无 `[patch]` 覆盖该来源；
如后续引入补丁，本声明必须同步更新并注明修改内容。）

## 分发范围

- 桌面安装包（MSI / NSIS）：通过 Tauri `bundle.resources` 把本目录整体打进 `licenses/rust-srec/`；
- **便携包：当前仓库没有便携包产物**（`bundle.targets` 为 `all`，实际产出只有 MSI 与 NSIS；
  `scripts/build-desktop.ps1` 只收集 `.exe` / `.msi`）。若将来新增便携包，必须把它同样纳入本目录，
  否则本文件第 4 条的合规覆盖就出现缺口；
- 门禁 `scripts/gates.mjs` 会解包校验这些文件确实在包内且可读取，并与本目录文件清单一致。

## 复核方式

```bash
# 1) 上游许可声明（应输出 MIT OR Apache-2.0）
curl -s https://raw.githubusercontent.com/hua0512/rust-srec/dcdb80ee607ff6a991e5ddd86a0084a01bd945ac/Cargo.toml | grep -E '^license'
# 2) 上游 NOTICE（应 404，即不存在）
curl -s -o /dev/null -w '%{http_code}\n' https://raw.githubusercontent.com/hua0512/rust-srec/dcdb80ee607ff6a991e5ddd86a0084a01bd945ac/NOTICE
# 3) 本目录文件清单
ls -1 licenses/rust-srec/
```
