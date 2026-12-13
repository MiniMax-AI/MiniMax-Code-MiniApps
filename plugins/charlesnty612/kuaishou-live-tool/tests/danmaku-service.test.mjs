// 弹幕服务层的竞态与收口：这些缺陷都藏在「服务的装配顺序」里，引擎级用例看不到。
// 覆盖：P1-27 停线时序、P1-26 代次防护、P0-14a 动态 client、P1-30 写入顺序与回滚。
import { createDanmakuService } from '../miniapp/node/lib/services/danmaku.mjs';
import { ok, isOk } from '../miniapp/node/lib/result.mjs';
import { testAsync, assert, equal, summary } from './_harness.mjs';

/**
 * 服务替身：用一个「假台账 + 假定时器队列」把 start/pause/resume 的真实装配跑起来。
 * control.failUpsert 打开时 jobs.upsert 抛错，用来验证「先写台账、后写 Map」的失败路径。
 */
const mkSvc = (control = {}) => {
  const order = [];
  const pausePatches = [];
  const entries = new Map();
  const queue = [];
  const clients = [];
  let ledger = null;
  let claims = 0;
  let fetches = null;          // 注入的「拉取闸门」：不 resolve 就表示这一拍还在飞

  const makeClient = (tag) => {
    const c = {
      tag,
      fetchCount: 0,
      async waitOnSale() { return ok({ data: { liveStreamId: 9001 } }); },
      async fetchLatestComments() {
        c.fetchCount += 1;
        if (fetches) { await fetches.gate; }
        return ok([]);
      },
      async commentPublish() { return ok({ result: 1 }); },
    };
    clients.push(c);
    return c;
  };

  const deps = {
    requireAccount: (id) => ({ id: String(id ?? ''), error: null }),
    cookiesFor: async () => [{ name: 'userId', value: '1', domain: '.kwaixiaodian.com' }],
    clientFactory: () => makeClient('c' + (clients.length + 1)),
    ensureLiveId: async () => ({ id: '9001' }),
    selfProfile: async () => ({ userIds: new Set(), nicknames: new Set() }),
    commentSenderFor: () => ({ send: async () => ({ state: 'sent', message: 'ok' }) }),
    followSleep: async () => {},
    danmakuPollers: entries,
    replyStore: { listKeywordReplies: () => [] },
    emit: () => {},
    log: async () => {},
    jobView: () => ledger,
    jobs: {
      view: () => ledger,
      upsert: async (rec) => {
        if (control.failUpsert) throw new Error('upsert boom');
        ledger = { ...(ledger || {}), ...rec };
        return ledger;
      },
      stop: async () => {},
    },
    jobsRuntime: {
      claim: () => { claims += 1; return { taskId: 't' + claims, record: { id: 't' + claims }, error: null }; },
      release: () => {},
      clear: () => {},
      pause: async (_kind, _id, patch) => {
        order.push('pause');
        pausePatches.push(patch || {});
        ledger = { ...(ledger || {}), status: 'paused', cursor: (patch && patch.cursor) || ledger.cursor };
      },
      syncCursor: async (_kind, _id, cursor) => {
        order.push('syncCursor');
        ledger = { ...(ledger || {}), cursor };
      },
    },
    followSchedule: (entry, tick, waitMs) => { queue.push({ entry, tick, waitMs }); return true; },
    now: () => 1700000000000,
  };

  const svc = createDanmakuService(deps);
  return {
    svc, entries, order, pausePatches, queue, clients,
    control,
    installFetchGate() {
      let release;
      const gate = new Promise((r) => { release = r; });
      fetches = { gate, release };
      return fetches;
    },
  };
};

const flushOne = async (h) => {
  const item = h.queue.shift();
  assert(item, '队列里应当有下一拍');
  await item.tick();
};

// ---------- P1-27：停线必须等游标落盘之后 ----------
await testAsync('P1-27 连续空窗到阈值：先写游标再停线，且只停一次、原因带直播间 ID', async () => {
  const h = mkSvc();
  const r = await h.svc.startDanmaku({ accountId: 'a1' });
  assert(isOk(r), JSON.stringify(r));
  for (let i = 0; i < 5; i += 1) await flushOne(h);
  equal(h.order, ['syncCursor', 'syncCursor', 'syncCursor', 'syncCursor', 'syncCursor', 'pause'],
    '五拍各写一次游标，停线只发生在最后一拍写完之后');
  equal(h.pausePatches.length, 1, '停线只触发一次');
  assert(/直播间 9001/.test(String(h.pausePatches[0].message)),
    '停线原因必须来自 poller 的现场消息（含直播间 ID），实际：' + h.pausePatches[0].message);
  equal(h.queue.length, 0, '判停的这一拍不再排下一拍');
});

await testAsync('P1-27 第 4 拍还不该停：阈值前不误停', async () => {
  const h = mkSvc();
  await h.svc.startDanmaku({ accountId: 'a1' });
  for (let i = 0; i < 4; i += 1) await flushOne(h);
  equal(h.pausePatches.length, 0, '未到阈值不得停线');
  equal(h.queue.length, 1, '仍在正常排拍');
});

// ---------- P1-26：暂停→立即恢复不得产生两条轮询 ----------
await testAsync('P1-26 在途一拍跨越暂停与恢复：结束后不再自己排拍（只留 resume 排的那条）', async () => {
  const h = mkSvc();
  await h.svc.startDanmaku({ accountId: 'a1' });
  const gate = h.installFetchGate();
  const inFlight = h.queue.shift().tick();      // 这一拍卡在拉取上
  await Promise.resolve();
  await h.svc.pauseDanmaku({ accountId: 'a1', reason: '测试暂停' });
  const resumed = await h.svc.resumeDanmaku({ accountId: 'a1' });
  assert(isOk(resumed), JSON.stringify(resumed));
  equal(h.queue.length, 1, 'resume 自己排了一拍');
  gate.release();
  await inFlight;
  equal(h.queue.length, 1, '旧代次的一拍结束后不得再排（否则两条轮询并行）');
});

// ---------- P0-14a：拉取必须用当前 entry.client ----------
await testAsync('P0-14a 暂停后换登录态再恢复：下一拍用新 client，不再用启动时那个', async () => {
  const h = mkSvc();
  await h.svc.startDanmaku({ accountId: 'a1' });
  await flushOne(h);
  equal(h.clients.length, 1, '启动只建一个 client');
  await h.svc.pauseDanmaku({ accountId: 'a1', reason: '测试暂停' });
  const resumed = await h.svc.resumeDanmaku({ accountId: 'a1' });
  assert(isOk(resumed), JSON.stringify(resumed));
  equal(h.clients.length, 2, 'resume 按当前登录态重建了 client');
  await flushOne(h);
  equal(h.clients[1].fetchCount, 1, '恢复后的第一拍必须用新 client 拉取');
  equal(h.clients[0].fetchCount, 1, '旧 client 不得再被拉取调用');
});

// ---------- P1-30：先落台账，再写内存 Map ----------
await testAsync('P1-30 台账写入失败：不许留幽灵运行态，修好后可重新启动', async () => {
  const h = mkSvc({ failUpsert: true });
  const bad = await h.svc.startDanmaku({ accountId: 'a1' });
  assert(!isOk(bad), '台账失败时启动必须失败');
  equal(h.entries.size, 0, '失败时内存 Map 里不能留 running=true 的幽灵条目');
  h.control.failUpsert = false;
  const good = await h.svc.startDanmaku({ accountId: 'a1' });
  assert(isOk(good), '修好台账后必须能重新启动：' + JSON.stringify(good));
  equal(h.entries.size, 1);
});

await testAsync('P1-30 恢复时台账写入失败：回到暂停态（running=false、poller 停住），之后仍可恢复', async () => {
  const h = mkSvc();
  await h.svc.startDanmaku({ accountId: 'a1' });
  await flushOne(h);
  await h.svc.pauseDanmaku({ accountId: 'a1', reason: '测试暂停' });
  h.control.failUpsert = true;
  const bad = await h.svc.resumeDanmaku({ accountId: 'a1' });
  assert(!isOk(bad), '恢复失败必须如实返回');
  const entry = h.entries.get('a1');
  equal(entry.running, false, '失败后不得停在 running=true');
  equal(entry.poller.stopped, true, '失败后 poller 必须停住，不能再拉');
  h.control.failUpsert = false;
  const good = await h.svc.resumeDanmaku({ accountId: 'a1' });
  assert(isOk(good), '修好台账后必须还能恢复：' + JSON.stringify(good));
});

summary();
