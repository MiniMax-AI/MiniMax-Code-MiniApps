// 持久化：原子写、损坏隔离、并发写不互相踩。
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { JsonStore } from '../miniapp/node/lib/store.mjs';
import { test, testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-store-');

await testAsync('读写往返：保存的内容能原样读回', async () => {
  const file = path.join(t.dir, 'state.json');
  const store = new JsonStore({ file, defaults: () => ({ a: 1 }) });
  await store.save({ a: 2, b: ['x'] });
  const r = await store.load();
  equal(r.corrupt, false);
  equal(r.value, { a: 2, b: ['x'] });
});

await testAsync('首次运行：文件不存在时返回默认值且不算损坏', async () => {
  const store = new JsonStore({ file: path.join(t.dir, 'nope.json'), defaults: () => ({ empty: true }) });
  const r = await store.load();
  equal(r.value, { empty: true });
  equal(r.corrupt, false);
});

await testAsync('损坏文件：先备份再返回默认值，不静默覆盖', async () => {
  const file = path.join(t.dir, 'broken.json');
  await writeFile(file, '{ not json', 'utf8');
  const store = new JsonStore({ file, defaults: () => ({ fresh: true }) });
  const r = await store.load();
  equal(r.corrupt, true);
  equal(r.value, { fresh: true });
  assert(r.backup && r.backup.includes('corrupt-'), '没有留下备份路径');
  const backup = await readFile(r.backup, 'utf8');
  equal(backup, '{ not json');
});

await testAsync('顶层不是对象：同样隔离', async () => {
  const file = path.join(t.dir, 'array.json');
  await writeFile(file, '[1,2,3]', 'utf8');
  const store = new JsonStore({ file, defaults: () => ({}) });
  const r = await store.load();
  equal(r.corrupt, true);
});

await testAsync('并发写：文件始终是完整 JSON（最后一次内容生效）', async () => {
  const file = path.join(t.dir, 'race.json');
  const store = new JsonStore({ file, defaults: () => ({}) });
  await Promise.all(Array.from({ length: 12 }, (_, i) => store.save({ seq: i })));
  const raw = await readFile(file, 'utf8');
  const parsed = JSON.parse(raw);
  assert(typeof parsed.seq === 'number', '文件内容不是完整对象：' + raw.slice(0, 80));
});

await testAsync('并发写：不残留临时文件', async () => {
  const { readdir } = await import('node:fs/promises');
  const file = path.join(t.dir, 'race2.json');
  const store = new JsonStore({ file, defaults: () => ({}) });
  await Promise.all(Array.from({ length: 6 }, (_, i) => store.save({ i })));
  const entries = await readdir(t.dir);
  const tmps = entries.filter((e) => e.endsWith('.tmp'));
  equal(tmps, [], '残留临时文件');
});

summary();
t.cleanup();
