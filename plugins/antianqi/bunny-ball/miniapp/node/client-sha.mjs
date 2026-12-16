// @ts-check

/**
 * 客户端版本的「握手礼」—— 算 sha、把 sha 写进页面。
 *
 * ⚠️ **为什么单独一个文件**：Mini App 的 Node 入口**只许导出 start(context)**
 *   （宿主按这个形状调用；自检 [44] 盯着这条契约）。多导出一个函数就破坏契约。
 *
 * @module miniapp/node/client-sha
 */

import { createHash } from 'node:crypto';

/**
 * 算客户端文件的 sha（取前 16 位十六进制）。
 *
 * @param {string | Buffer} content
 * @returns {string}
 */
export function clientShaOf(content) {
  return createHash('sha256').update(content).digest('hex').slice(0, 16);
}

/**
 * 把客户端文件的 sha 写进页面的 meta 标签 —— **版本握手**用。
 *
 * ⚠️ **为什么要有这个**：运行时/宿主重启后，桌面上那个浮窗里的页面还是**旧的**
 *   （页面不会自己重载）⇒ 用户得手动按 Ctrl+R，每次都要。
 *   把「这份页面出自哪个 sha」写进去，页面启动后拿它跟 /api/version 比：
 *   不一致就**自己 reload** ⇒ 浮窗恢复不再依赖用户每次手动确认。
 *
 * ⚠️ sha 算的是**文件本身**（注入之前），不是注入之后的 HTML ——
 *   否则每注入一次 sha 就变一次，永远对不上。
 *
 * @param {string} html
 * @param {string} sha
 * @returns {string}
 */
export function injectClientSha(html, sha) {
  const value = String(sha ?? '').trim();
  const text = String(html ?? '');
  if (!value) return text;
  const meta = '<meta name="bunny-client-sha" content="' + value + '" />';
  const existing = /<meta\s+name="bunny-client-sha"[^>]*\/?>/;
  if (existing.test(text)) return text.replace(existing, meta);
  const at = text.indexOf('</head>');
  if (at < 0) return meta + text;
  return text.slice(0, at) + '  ' + meta + '\n  ' + text.slice(at);
}
