// FACADE 漂移守卫：门面表是 domain.mjs 里手写的「服务名 -> 方法名」字符串映射，
// 服务改名/删方法/新增方法都不会在加载期报错。这里把「表 <-> 服务实例」的一致性
// 变成可执行断言：正向保证每个门面名都是对应服务上的函数，反向保证每个服务公开
// 方法要么挂了门面、要么在排除清单里写明理由，杜绝「新增方法忘了登记」。
import { LiveAssistantDomain } from '../miniapp/node/lib/domain.mjs';
import { FACADE } from '../miniapp/node/lib/facade.mjs';
import { test, assert, tempDir, summary } from './_harness.mjs';

// 服务公开方法里不挂门面的显式排除清单。新增一条必须写清理由；
// 反向检查会同时验证清单里的名字仍然存在，防止清单过期。
const EXCLUDED = Object.freeze({
  accounts: {
    aggregateStats: '仅 snapshot() 内部汇总多账号计数，不是对外能力；不经过门面',
    onSessionInvalid: 'notifier 注册用的内部回调，由 domain 直接持有，不是对外能力',
  },
});

const t = tempDir('ks-facade-');
const d = new LiveAssistantDomain({ dataDir: t.dir });

test('FACADE 每个名字在对应服务实例上必须是函数', () => {
  const problems = [];
  for (const [svc, names] of Object.entries(FACADE)) {
    const service = d.services[svc];
    if (!service) { problems.push(svc + '（门面登记了不存在的服务）'); continue; }
    for (const name of names.split(' ')) {
      if (typeof service[name] !== 'function') problems.push(svc + '.' + name);
    }
  }
  assert(problems.length === 0, '门面指向非函数：' + problems.join(', '));
});

test('服务公开方法必须挂门面或在排除清单里登记理由', () => {
  const problems = [];
  for (const [svc, service] of Object.entries(d.services)) {
    const onFacade = new Set((FACADE[svc] || '').split(' ').filter(Boolean));
    const excluded = EXCLUDED[svc] || {};
    const publics = Object.keys(service).filter((k) => typeof service[k] === 'function');
    for (const name of publics) {
      if (onFacade.has(name)) continue;
      if (Object.prototype.hasOwnProperty.call(excluded, name)) continue;
      problems.push(svc + '.' + name + '（未登记门面，也未登记排除原因）');
    }
    for (const name of Object.keys(excluded)) {
      if (!publics.includes(name)) problems.push(svc + '.' + name + '（排除清单里的名字已不存在）');
    }
  }
  assert(problems.length === 0, '未登记的方法：' + problems.join(', '));
});

summary();
t.cleanup();
