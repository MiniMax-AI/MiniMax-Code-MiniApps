// 前端分片拼接：按 parts.json 登记顺序把分片拼回浏览器实际收到的 /app.js 单一源码。
// server.mjs 与 tests/_client-source.mjs 共用此实现，避免两处各写一份、迟早漂移。
// 分片文件自带末尾 LF，因此 join('') 就能逐字还原；分片缺失时 readFileSync 直接抛错，绝不静默跳过。
import { readFileSync } from 'node:fs';
import path from 'node:path';

export function loadClientSource(clientDir) {
  const manifest = path.join(clientDir, 'parts.json');
  const parts = JSON.parse(readFileSync(manifest, 'utf8'));
  return parts.map((f) => readFileSync(path.join(clientDir, f), 'utf8')).join('');
}
