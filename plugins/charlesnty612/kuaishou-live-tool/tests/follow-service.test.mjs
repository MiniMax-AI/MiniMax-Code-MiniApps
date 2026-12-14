// 场控服务层：P1-30 的写入顺序与失败回滚（弹幕侧见 danmaku-service.test.mjs）。
// 用注入替身把 start/resume 的真实装配跑起来，令 jobs.upsert 可控地抛错。
import { createFollowService } from '../miniapp/node/lib/services/follow.mjs';
import { ok } from '../miniapp/node/lib/result.mjs';
import { testAsync, assert, equal, summary } from './_harness.mjs';

const mkSvc = (control = {}) => {
  const entries = new Map();
  const queue = [];
  let ledger = null;
  let claims = 0;
  const deps = {
    requireAccount: (id) => ({ id: String(id ?? ''), error: null }),
    cookiesFor: async () => [{ name: 'userId', value: '1', domain: '.kwaixiaodian.com' }],
    clientFactory: () => ({ tag: 'c', async waitOnSale() { return ok({ data: { liveStreamId: 9001 } }); } }),
    ensureLiveId: async () => ({ id: '9001' }),
    selfProfile: async () => ({ userIds: new Set(), nicknames: new Set() }),
    followClient: async () => null,
    commentSenderFor: () => ({ send: async () => ({ state: 'sent', message: 'ok' }) }),
    followSleep: async () => {},
    log: async () => {},
    emit: () => {},
    now: () => 1700000000000,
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
      pause: async (_k, _id, patch) => {
        ledger = { ...(ledger || {}), status: 'paused', cursor: (patch && patch.cursor) || ledger.cursor };
      },
      syncCursor: async (_k, _id, cursor) => { ledger = { ...(ledger || {}), cursor }; },
    },
    replyStore: {
      listFieldMsgs: () => [{ id: 'm1', content: '欢迎', enabled: 1, sort: 0 }],
      listKeywordReplies: () => [],
    },
    fieldControls: entries,
    followSchedule: (entry, tick, waitMs) => { queue.push({ entry, tick, waitMs }); return true; },
    danmakuEntry: () => null,
  };
  return { svc: createFollowService(deps), entries, queue, control };
};

await testAsync('P1-30 场控启动台账写入失败：不留幽灵 entry，修好后能重新启动', async () => {
  const h = mkSvc({ failUpsert: true });
  const bad = await h.svc.startFieldControl({ accountId: 'a1' });
  assert(!bad.ok, '台账写失败时启动必须失败');
  equal(h.entries.size, 0, '失败时不能留下 running=true 的幽灵条目');
  h.control.failUpsert = false;
  const good = await h.svc.startFieldControl({ accountId: 'a1' });
  assert(good.ok, '修好后必须能启动：' + JSON.stringify(good));
  equal(h.entries.size, 1);
});

await testAsync('P1-30 场控恢复台账写入失败：暂停态仍在、旧 entry 不被先删掉，之后还能恢复', async () => {
  const h = mkSvc();
  const started = await h.svc.startFieldControl({ accountId: 'a1' });
  assert(started.ok, JSON.stringify(started));
  await h.svc.pauseFieldControl({ accountId: 'a1', reason: '测试暂停' });
  const pausedEntry = h.entries.get('a1');
  assert(pausedEntry, '暂停后 entry 仍在 Map 里');
  h.control.failUpsert = true;
  const bad = await h.svc.resumeFieldControl({ accountId: 'a1' });
  assert(!bad.ok, '恢复失败必须如实返回');
  equal(pausedEntry.running, false, '恢复失败后旧 entry 仍是停住的');
  equal(h.entries.get('a1'), pausedEntry, '不能在成功之前就把旧 entry 删掉');
  h.control.failUpsert = false;
  const good = await h.svc.resumeFieldControl({ accountId: 'a1' });
  assert(good.ok, '修好后还能恢复：' + JSON.stringify(good));
  equal(h.entries.get('a1').running, true, '成功后才换成新的运行 entry');
});

summary();
