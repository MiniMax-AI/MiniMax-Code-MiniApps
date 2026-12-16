# noVNC 1.7.0（随包分发的第三方代码）

本目录是 **noVNC 1.7.0** 的原样副本，作为静态文件随 AirTerm Mini App 一起分发。
AirTerm 只在页面里 `import` 它，**未修改其中任何源码**。

- 上游：https://github.com/novnc/noVNC （npm 包 `@novnc/novnc@1.7.0`）
- 许可证：**MPL-2.0**（见 `LICENSE.txt` / `docs/LICENSE.MPL-2.0`）
- 内嵌第三方：`vendor/pako`（MIT，见 `vendor/pako/LICENSE`）；另有
  `docs/LICENSE.BSD-2-Clause`、`docs/LICENSE.BSD-3-Clause`、`docs/LICENSE.OFL-1.1` 三份随包许可证。
- 目录内容：`core/`（ESP 模块化的 RFB 客户端）、`vendor/pako/`（zlib 解码）、`docs/`（API 与许可证）。

## 为什么不用构建步骤

`core/` 是纯浏览器 ESM（无 wasm、无 Worker、无 `eval`、无外链），页面直接
`import '/vendor/novnc/core/rfb.js'` 即可，因此 AirTerm 保持零构建。
不要把它改成 `node_modules` 依赖，也不要加打包步骤。

## 升级须知

升级前先跑 `docs/M15-VNC接入.md` 里的验证项（真连、画面、键盘、带口令与不带口令两种服务端），
并确认 §3.1 的通道契约（`core/websock.js` 需要的 8 个通道属性）与二进制帧行为没有变化。
