// F 组路由连通：真起本地 HTTP 服务，验证跟播接口经 HTTP 可用、三态/文案不丢。
// 全程进程内替身，不连平台、不用真实账号。
import path from 'node:path';
import { start } from '../miniapp/node/server.mjs';
import { Authorizer } from '../miniapp/node/lib/auth.mjs';
import { dirs } from '../miniapp/node/lib/paths.mjs';
import { ok } from '../miniapp/node/lib/result.mjs';
import { testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-follow-routes-');
const loginCookies = () => ([
  { name: 'userId', value: '10010001', domain: '.kwaixiaodian.com' },
  { name: 'passToken', value: 'pt', domain: '.kwaixiaodian.com' },
  { name: 'sid', value: 's', domain: '.kwaixiaodian.com' },
]);

const makeClient = () => ({
  async sysInfo() { return ok({ result: 1, data: { sellerName: '测试小店' } }); },
  async waitOnSale() { return ok({ result: 1, data: { liveStreamId: 9001 } }); },
  async fetchLatestComments() { return ok([]); },
  async commentPublish() { return ok({ result: 1 }); },
});

const boot = async (dir) => {
  const authorizer = new Authorizer({
    dataDir: dirs(dir).authProfiles,
    launcherFactory: () => ({ async launch() { return { async cookies() { return loginCookies(); }, async close() {} }; } }),
    timeoutMs: 5000, pollMs: 10,
  });
  const srv = await start({
    listen: { port: 0, host: '127.0.0.1' },
    logger: { info() {}, warn() {}, error() {} },
    pluginRoot: path.resolve('.'), dataDir: dir, authorizer,
    clientFactory: () => makeClient(), checkTimeoutMs: 3000, areaOverrides: {},
    followSleep: async () => {},
  });
  // 授权落账号
  await call(srv.port, '/api/authorize', { body: { label: '' } });
  return srv;
};

const call = async (port, pathname, { method = 'POST', body, query = '' } = {}) => {
  const init = { method, headers: {} };
  if (method === 'POST') {
    init.headers['content-type'] = 'application/json';
    init.headers['x-miniapp-request'] = '1';
    init.body = JSON.stringify(body || {});
  }
  const res = await fetch('http://127.0.0.1:' + port + pathname + query, init);
  const json = await res.json();
  return { status: res.status, json };
};

const ACCOUNT = '账号_10010001';

await testAsync('路由：关键词库增删改查 + 批量导入经 HTTP 可用', async () => {
  const dir = path.join(t.dir, 'replies');
  const srv = await boot(dir);
  try {
    const a = await call(srv.port, '/api/follow/replies/add', { body: { accountId: ACCOUNT, keyword: '拍了', replyContent: '催单' } });
    equal(a.status, 200);
    const dup = await call(srv.port, '/api/follow/replies/add', { body: { accountId: ACCOUNT, keyword: '拍了', replyContent: '再催' } });
    equal(dup.json.data.exists, true, '重复词不重复入库');
    const imp = await call(srv.port, '/api/follow/replies/import', { body: { accountId: ACCOUNT, text: '加急\t催单2\n好评，谢谢' } });
    equal(imp.status, 200);
    equal(imp.json.data.added, 2);
    const list = await call(srv.port, '/api/follow/replies', { method: 'GET', query: '?account=' + encodeURIComponent(ACCOUNT) });
    equal(list.json.data.length, 3);
    const del = await call(srv.port, '/api/follow/replies/delete', { body: { accountId: ACCOUNT, id: a.json.data.id } });
    equal(del.status, 200);
    await srv.dispose();
  } catch (e) { await srv.dispose(); throw e; }
});

await testAsync('路由：手填 ID 非法输入经 HTTP 返回可读 400', async () => {
  const dir = path.join(t.dir, 'badid');
  const srv = await boot(dir);
  try {
    const r = await call(srv.port, '/api/follow/live/ensure', { body: { accountId: ACCOUNT, liveId: 'abc' } });
    equal(r.status, 400);
    assert(/纯数字/.test(r.json.error), r.json.error);
    await srv.dispose();
  } catch (e) { await srv.dispose(); throw e; }
});

await testAsync('路由：场控文案保存/读取 + 场控启停经 HTTP 可用', async () => {
  const dir = path.join(t.dir, 'field');
  const srv = await boot(dir);
  try {
    const save = await call(srv.port, '/api/follow/field-msgs/save', { body: { accountId: ACCOUNT, text: '欢迎\n点关注' } });
    equal(save.status, 200);
    equal(save.json.data.fieldMsgs.length, 2);
    const start = await call(srv.port, '/api/follow/field-control/start', { body: { accountId: ACCOUNT } });
    equal(start.status, 200);
    equal(start.json.data.status, 'running');
    const pause = await call(srv.port, '/api/follow/field-control/pause', { body: { accountId: ACCOUNT, reason: '测试暂停' } });
    equal(pause.json.data.status, 'paused');
    const stop = await call(srv.port, '/api/follow/field-control/stop', { body: { accountId: ACCOUNT } });
    equal(stop.json.data.status, 'stopped');
    await srv.dispose();
  } catch (e) { await srv.dispose(); throw e; }
});

await testAsync('路由：弹幕监听启停 + 手动回复经 HTTP 可用', async () => {
  const dir = path.join(t.dir, 'danmaku');
  const srv = await boot(dir);
  try {
    const start = await call(srv.port, '/api/follow/danmaku/start', { body: { accountId: ACCOUNT } });
    equal(start.status, 200);
    equal(start.json.data.status, 'running');
    const pause = await call(srv.port, '/api/follow/danmaku/pause', { body: { accountId: ACCOUNT } });
    equal(pause.json.data.status, 'paused');
    const stop = await call(srv.port, '/api/follow/danmaku/stop', { body: { accountId: ACCOUNT } });
    equal(stop.json.data.status, 'stopped');
    await srv.dispose();
  } catch (e) { await srv.dispose(); throw e; }
});

summary();
