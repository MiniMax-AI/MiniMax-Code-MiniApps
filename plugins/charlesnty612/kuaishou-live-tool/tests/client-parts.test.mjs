// 前端分片登记守卫：views/*.mjs 必须恰好登记一次，清单不得含磁盘上不存在的文件，
// 拼接顺序钉死快照（顺序即原 app.js 自上而下的顺序，重排会改变浏览器收到的 /app.js 字节）。
// 本测试只做「清单与磁盘的事实关系」检查，不替代浏览器加载。
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = path.resolve(HERE, '../miniapp/client');
const MANIFEST = path.join(CLIENT, 'parts.json');
const VIEWS = path.join(CLIENT, 'views');
const VIEW_PREFIX = 'views/';

// 顺序快照：parts.json 是 /app.js 拼接顺序的唯一事实源；这里钉死顺序，
// 任何重排都会红——重排等于改变了浏览器实际收到的 /app.js 字节。
const EXPECTED_ORDER = [
  'views/state.mjs',
  'api.mjs',
  'views/common.mjs',
  'views/accounts.mjs',
  'views/catalog.mjs',
  'views/catalog-edit.mjs',
  'views/live.mjs',
  'views/rotation.mjs',
  'views/rebatch.mjs',
  'views/collection.mjs',
  'views/follow.mjs',
  'views/ai.mjs',
  'views/routing.mjs',
  'views/logs.mjs',
  'views/auth.mjs',
  'views/backend.mjs',
  'app.js'
];

let pass = 0;
const fails = [];
function check(name, ok, detail) {
  if (ok) pass++;
  else fails.push(name + (detail === undefined ? '' : ' :: ' + detail));
}

let parts;
try {
  parts = JSON.parse(readFileSync(MANIFEST, 'utf8'));
} catch (e) {
  console.log('FAIL 读取 parts.json 失败：' + (e?.message || e));
  console.log('SUMMARY 0 passed, 1 failed');
  process.exit(1);
}

const isList = Array.isArray(parts) && parts.length > 0 && parts.every(p => typeof p === 'string' && p.length > 0);
check('parts.json 是非空字符串数组', isList, JSON.stringify(parts));

if (isList) {
  const dup = parts.filter((p, i) => parts.indexOf(p) !== i);
  check('清单内无重复登记', dup.length === 0, dup.join(','));

  const missing = parts.filter(p => !existsSync(path.join(CLIENT, p)));
  check('清单内每个文件都在磁盘存在', missing.length === 0, missing.join(','));

  const viewFiles = existsSync(VIEWS)
    ? readdirSync(VIEWS).filter(f => f.endsWith('.mjs')).sort()
    : [];
  for (const f of viewFiles) {
    const n = parts.filter(p => p === VIEW_PREFIX + f).length;
    check('views/' + f + ' 恰好登记一次', n === 1, '实际 ' + n + ' 次');
  }

  const viewParts = parts.filter(p => p.startsWith(VIEW_PREFIX));
  const phantom = viewParts.filter(p => !viewFiles.includes(p.slice(VIEW_PREFIX.length)));
  check('清单无磁盘上不存在的 views 分片', phantom.length === 0, phantom.join(','));

  check('拼接顺序与快照一致（顺序稳定）', JSON.stringify(parts) === JSON.stringify(EXPECTED_ORDER), JSON.stringify(parts));
  check('瘦入口 app.js 是最后一片', parts[parts.length - 1] === 'app.js', String(parts[parts.length - 1]));
}

console.log('SUMMARY ' + pass + ' passed, ' + fails.length + ' failed');
for (const f of fails) console.log('FAIL', f);
process.exit(fails.length === 0 ? 0 : 1);
