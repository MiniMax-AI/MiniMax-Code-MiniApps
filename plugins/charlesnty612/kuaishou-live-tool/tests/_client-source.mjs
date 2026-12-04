// 取法辅助：把前端按能力拆出的分片按 parts.json 登记的顺序拼回单一源码，
// 与浏览器实际收到的 /app.js 逐字一致。只改变「从哪里取源码」，不改任何断言语义。
// 取法变更（本批）：顺序表由单一 app.js 改为与 server 共读 miniapp/client/parts.json。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = path.resolve(HERE, '../miniapp/client');
const PARTS = JSON.parse(readFileSync(path.join(CLIENT, 'parts.json'), 'utf8'));

export function clientSource() {
  return PARTS.map(f => readFileSync(path.join(CLIENT, f), 'utf8')).join('');
}
