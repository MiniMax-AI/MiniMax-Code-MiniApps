// 持久化层自测：证明「数据不会被静默清空」。
// Run: node plugins/topsuns/pre-mortem-board/test/store-selftest.mjs

import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from '../miniapp/node/store.mjs';

let failures = 0;
const check = (name, cond, detail = '') => {
  if (cond) {
    console.log(`PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL  ${name} ${detail}`);
  }
};

const makeDecision = (id, title) => ({
  id,
  title,
  category: '其他',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  inputs: {},
  snapshot: { verdict: 'incomplete', counts: {}, gates: [], computedAt: '2026-01-01T00:00:00.000Z' },
  outcome: { result: '', notes: '', filledAt: '' },
});

const dir = await mkdtemp(join(tmpdir(), 'pmb-store-'));

// 1. 基本增删改查
const store = createStore(dir);
await store.create(makeDecision('d1', '第一条'));
await store.create(makeDecision('d2', '第二条'));
let listed = await store.list();
check('创建后有两条决策', listed.decisions.length === 2, `len=${listed.decisions.length}`);

const updated = await store.update('d1', { title: '改过的第一条', inputs: { stage: 'mid' } });
check('更新返回新标题', updated && updated.title === '改过的第一条');
listed = await store.list();
check('更新已落盘', listed.decisions.find((d) => d.id === 'd1').inputs.stage === 'mid');

// 2. 删除进回收站，可恢复
const removed = await store.remove('d2');
check('删除返回被删条目', removed && removed.id === 'd2');
listed = await store.list();
check('删除后决策区少一条', listed.decisions.length === 1, `len=${listed.decisions.length}`);
check('删除后进回收站', listed.trash.length === 1 && listed.trash[0].id === 'd2');

const restored = await store.restore('d2');
check('恢复返回条目', restored && restored.id === 'd2');
listed = await store.list();
check('恢复后回到决策区', listed.decisions.length === 2 && listed.trash.length === 0);

check('清空回收站', (await store.purgeTrash()) === 0);

// 3. 并发写不会互相覆盖（读—改—写被串行化）
await Promise.all([
  store.create(makeDecision('c1', '并发一')),
  store.create(makeDecision('c2', '并发二')),
  store.create(makeDecision('c3', '并发三')),
]);
listed = await store.list();
check('并发创建三条全部保留', listed.decisions.length === 5, `len=${listed.decisions.length}`);

// 4. 文件损坏时：优先从备份恢复（备份 = 最后一次已提交的状态）
const file = join(dir, 'decisions.json');
const good = await readFile(file, 'utf8');
await writeFile(file, '{ 这不是合法 JSON', 'utf8');
listed = await store.list();
check('主文件损坏时从备份完整恢复', listed.decisions.length === 5, `len=${listed.decisions.length}`);

// 5. 主文件与备份都坏掉时：明确报错，绝不用空台账覆盖
await writeFile(file, 'still broken', 'utf8');
await writeFile(join(dir, 'decisions.backup.json'), 'also broken', 'utf8');
let refused = false;
try {
  await store.create(makeDecision('x1', '不该写进去'));
} catch (error) {
  refused = error && error.code === 'STORE_UNREADABLE';
}
check('无可用备份时拒绝写入', refused);
const after = await readFile(file, 'utf8');
check('拒绝写入后原文件未被清空', after === 'still broken', after.slice(0, 40));

// 6. 备份文件确实存在
await writeFile(file, good, 'utf8');
await store.create(makeDecision('d3', '备份检查'));
const backupRaw = await readFile(join(dir, 'decisions.backup.json'), 'utf8').catch(() => '');
check('覆盖前留有备份文件', backupRaw.includes('"decisions"'), backupRaw.slice(0, 40));

await rm(dir, { recursive: true, force: true });

console.log(`\n${failures === 0 ? '全部通过' : failures + ' 项失败'}`);
process.exit(failures === 0 ? 0 : 1);
