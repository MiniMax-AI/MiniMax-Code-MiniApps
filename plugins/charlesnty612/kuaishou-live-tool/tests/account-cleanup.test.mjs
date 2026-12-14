// A4 删除账号：连带清运行库数据与锁，重导同一账号可用，别的账号不受影响。
import { request as httpRequest } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { profileDirFor } from '../miniapp/node/lib/backend.mjs';
import { start } from '../miniapp/node/server.mjs';
import { ok } from '../miniapp/node/lib/result.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-account-cleanup-');
const cookies = (id) => ([
  { name: 'userId', value: id, domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt-' + id, domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 'sid-' + id, domain: '.kwaixiaodian.com' },
]);

const call = ({ port, method = 'GET', path: p = '/', headers = {}, body = null }) => new Promise((resolve, reject) => {
  const req = httpRequest({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try { json = JSON.parse(raw); } catch { json = null; }
      resolve({ status: res.statusCode, raw, json });
    });
  });
  req.on('error', reject);
  if (body) req.write(body);
  req.end();
});
const postJson = (port, p, data = {}) => call({
  port, method: 'POST', path: p,
  headers: { 'content-type': 'application/json; charset=utf-8', 'x-miniapp-request': '1' },
  body: JSON.stringify(data),
});

const { dispose, port, domain } = await start({
  listen: { port: 0, host: '127.0.0.1' },
  dataDir: t.dir,
  pluginRoot: path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..'),
  logger: { info() {}, warn() {}, error() {} },
  launcherFactory: () => ({ launch: async () => { throw new Error('本测试不应启动浏览器'); } }),
  clientFactory: () => ({ async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); } }),
  checkTimeoutMs: 3000,
});

const A = '账号_30030001';
const B = '账号_30030002';
for (const id of [A, B]) {
  const r = await postJson(port, '/api/account/import-cookie', { text: JSON.stringify(cookies(id.slice(3))) });
  equal(r.status, 200, r.raw);
}
// 给两个账号都写上可分辨的运行库数据。
await domain.stats.cartAdded(A, 2);
await domain.stats.cartAdded(B, 5);
await domain.catalog.addLocal(A, { relItemId: '111111', title: 'A 的商品' });
await domain.catalog.addLocal(B, { relItemId: '222222', title: 'B 的商品' });
await domain.collectionStore.addKeyword(A, 'A词');
await domain.collectionStore.addKeyword(B, 'B词');
await domain.replyStore.addKeywordReply(A, 'A关键词', 'A回复');
await domain.replyStore.addKeywordReply(B, 'B关键词', 'B回复');
await domain.logs.append(A, { kind: 'test', message: 'A 的日志' });
await domain.logs.append(B, { kind: 'test', message: 'B 的日志' });
await domain.jobs.upsert({ kind: 'rotation', accountId: A, status: 'paused' });
await domain.jobs.upsert({ kind: 'rotation', accountId: B, status: 'paused' });
domain.state.sessionInvalid[A] = { at: 1, reason: '测试残留' };

await testAsync('删除 A：账号列表、登录态与失效标记都清掉，B 不受影响', async () => {
  const r = await postJson(port, '/api/account/remove', { accountId: A, confirm: true });
  equal(r.status, 200, r.raw);
  const state = await call({ port, path: '/api/state' });
  equal(state.json.data.accounts.map((a) => a.id), [B]);
  assert(!domain.state.sessionInvalid[A], 'A 的失效标记残留');
  equal(await domain.secrets.has(A), false, 'A 的登录态文件残留');
  equal(await domain.secrets.has(B), true, 'B 的登录态被误删');
  assert(r.json.data.cleaned && r.json.data.cleaned.length >= 6, '没有返回清理范围');
});

await testAsync('删除 A：统计/商品库/关键词/回复/日志/任务台账都不留孤儿', async () => {
  equal(domain.stats.snapshot(A).totalCarted, 0, 'A 的统计残留');
  equal(domain.stats.snapshot(B).totalCarted, 5, 'B 的统计被误删');
  equal(domain.catalog.listLocal(A).length, 0, 'A 的本地商品库残留');
  equal(domain.catalog.listLocal(B).length, 1, 'B 的本地商品库被误删');
  equal(domain.collectionStore.listKeywords(A).length, 0, 'A 的采集关键词残留');
  equal(domain.collectionStore.listKeywords(B).length, 1, 'B 的采集关键词被误删');
  equal(domain.replyStore.listKeywordReplies(A).length, 0, 'A 的回复库残留');
  equal(domain.replyStore.listKeywordReplies(B).length, 1, 'B 的回复库被误删');
  equal((await domain.logs.recent(A)).length, 0, 'A 的日志残留');
  assert((await domain.logs.recent(B)).length >= 2, 'B 的日志被误删');
  equal(domain.jobs.view('rotation', A), null, 'A 的任务台账残留');
  assert(domain.jobs.view('rotation', B), 'B 的任务台账被误删');
  equal(domain.locks.get(A), null, 'A 的锁未释放');
});

await testAsync('重新导入同一账号：可用，且不会复活旧数据、不影响 B', async () => {
  const r = await postJson(port, '/api/account/import-cookie', { text: JSON.stringify(cookies('30030001')) });
  equal(r.status, 200, r.raw);
  equal(r.json.data.accountId, A);
  const state = await call({ port, path: '/api/state' });
  equal(state.json.data.accounts.length, 2);
  equal(domain.stats.snapshot(A).totalCarted, 0, '旧统计被复活');
  equal(domain.stats.snapshot(B).totalCarted, 5, 'B 被改动');
  equal(await domain.secrets.has(A), true, '重导后没有登录态');
});

await testAsync('P3-1 子库清理抛错：系统日志 msg 是含分库名的字符串，不是 [object Object]', async () => {
  const C = '账号_30030003';
  const imp = await postJson(port, '/api/account/import-cookie', { text: JSON.stringify(cookies('30030003')) });
  equal(imp.status, 200, imp.raw);
  const origRemove = domain.stats.remove;
  domain.stats.remove = async () => { throw new Error('模拟统计库清理失败'); };
  let del;
  try { del = await postJson(port, '/api/account/remove', { accountId: C, confirm: true }); }
  finally { domain.stats.remove = origRemove; }
  equal(del.status, 200, del.raw);
  const sysLogs = await domain.logs.recent('__system__', 200);
  const rows = sysLogs.filter((r) => r.kind === 'account_cleanup_failed');
  assert(rows.length >= 1, '没有清理失败日志');
  assert(typeof rows[0].msg === 'string', 'msg 必须是字符串');
  assert(rows[0].msg.includes('stats'), 'msg 应含分库名：' + rows[0].msg);
  assert(!rows[0].msg.includes('[object Object]'), 'msg 不能是 [object Object]：' + rows[0].msg);
});
await testAsync('P1-5 删号：backend-profiles 里的登录目录一并删除，且计入清理范围', async () => {
  const D = '账号_30030004';
  const imp = await postJson(port, '/api/account/import-cookie', { text: JSON.stringify(cookies('30030004')) });
  equal(imp.status, 200, imp.raw);
  const profile = profileDirFor(t.dir, D);
  await mkdir(profile, { recursive: true });
  await writeFile(path.join(profile, 'Cookies'), '{"token":"x"}', 'utf8');

  const del = await postJson(port, '/api/account/remove', { accountId: D, confirm: true });
  equal(del.status, 200, del.raw);
  assert(del.json.data.cleaned.includes('backend'), '清理范围里没有 backend：' + JSON.stringify(del.json.data.cleaned));
  equal(existsSync(profile), false, 'backend-profiles 登录目录仍留在盘上（登录态没清）');
});
await dispose();
t.cleanup();
summary();
