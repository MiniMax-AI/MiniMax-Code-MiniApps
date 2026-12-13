// I1 日志：分账号、按水位裁剪、写入即脱敏、水位线可查。
import path from 'node:path';
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { LogStore, logFileKey, DEFAULT_RETENTION_ROWS } from '../miniapp/node/lib/logs.mjs';
import { test, testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-logs-');

await testAsync('分账号：两个账号的日志互不混入', async () => {
  const store = new LogStore({ dir: t.dir });
  await store.append('账号_A0000001', { kind: 'boot', message: 'A 的第一条' });
  await store.append('账号_B0000002', { kind: 'boot', message: 'B 的第一条' });
  await store.append('账号_A0000001', { kind: 'check', message: 'A 的第二条' });
  const a = await store.recent('账号_A0000001');
  const b = await store.recent('账号_B0000002');
  equal(a.length, 2);
  equal(b.length, 1);
  assert(a.every((r) => !String(r.msg).includes('B 的')), 'A 的日志混入了 B');
});

await testAsync('文件名：非 ASCII 账号落到不同文件（含稳定 hash）', async () => {
  const k1 = logFileKey('账号_甲');
  const k2 = logFileKey('账号_乙');
  assert(k1 !== k2, '不同账号落到同一文件');
  assert(/^[A-Za-z0-9_-]+__[0-9a-f]{12}$/.test(k1), '文件名形态不符：' + k1);
});

await testAsync('写入即脱敏：账号名与 cookie 值不落盘', async () => {
  const store = new LogStore({ dir: t.dir });
  await store.append('账号_C0000003', {
    kind: 'check',
    message: '账号_1234567890 校验失败 passToken=secret-value',
    fields: { sid: 'cookie-secret', note: '账号_9876543210' },
  });
  const rows = await store.recent('账号_C0000003');
  const text = JSON.stringify(rows);
  assert(!text.includes('1234567890'), '账号名未脱敏：' + text);
  assert(!text.includes('secret-value'), '凭据值未脱敏：' + text);
  assert(!text.includes('9876543210'), '字段里的账号名未脱敏：' + text);
});

await testAsync('裁剪：超过水位只保留最近 N 条，并记录裁剪边界', async () => {
  const dir = path.join(t.dir, 'trim');
  const store = new LogStore({ dir, retentionRows: 5, trimSlack: 0 });
  let lastTs = 0;
  for (let i = 0; i < 12; i++) {
    lastTs = 1_700_000_000_000 + i * 1000;
    await store.append('账号_D0000004', { ts: lastTs, message: 'm' + i });
  }
  const rows = await store.recent('账号_D0000004', 100);
  equal(rows.length, 5);
  equal(rows[rows.length - 1].msg, 'm11');
  equal(rows[0].msg, 'm7');
  const stats = await store.stats('账号_D0000004');
  equal(stats.retentionRows, 5);
  equal(stats.droppedTotal, 7);
  assert(stats.prunedBefore > 0, '没有记录裁剪水位');
});

await testAsync('裁剪：先追加后裁剪，任何时刻都能读到最新一条', async () => {
  const dir = path.join(t.dir, 'append-first');
  const store = new LogStore({ dir, retentionRows: 2, trimSlack: 0 });
  await store.append('账号_E0000005', { message: 'first' });
  await store.append('账号_E0000005', { message: 'second' });
  await store.append('账号_E0000005', { message: 'third' });
  const rows = await store.recent('账号_E0000005', 10);
  equal(rows.map((r) => r.msg), ['second', 'third']);
});

await testAsync('并发追加：全部落盘且顺序不丢', async () => {
  const store = new LogStore({ dir: path.join(t.dir, 'concurrent'), retentionRows: 1000 });
  await Promise.all(Array.from({ length: 25 }, (_, i) => store.append('账号_F0000006', { message: 'p' + i })));
  const rows = await store.recent('账号_F0000006', 100);
  equal(rows.length, 25);
});

await testAsync('未知级别按 info 记（不吞日志）', async () => {
  const store = new LogStore({ dir: path.join(t.dir, 'level') });
  await store.append('账号_G0000007', { level: 'nonsense', message: 'x' });
  const rows = await store.recent('账号_G0000007');
  equal(rows[0].level, 'info');
});

await testAsync('读不存在的账号日志返回空数组，不抛错', async () => {
  const store = new LogStore({ dir: path.join(t.dir, 'missing') });
  equal(await store.recent('账号_H0000008'), []);
  const stats = await store.stats('账号_H0000008');
  equal(stats.rows, 0);
});

await testAsync('P2-2 冷启动首追行数准确：已有文件的账号首行 append 返回 N+1', async () => {
  const dir = path.join(t.dir, 'cold-start');
  const id = '账号_J0000010';
  await mkdir(dir, { recursive: true });
  const seed = [1, 2, 3]
    .map((n) => JSON.stringify({ ts: n, level: 'info', kind: 'event', account: id, msg: 'm' + n }))
    .join('\n') + '\n';
  await writeFile(path.join(dir, logFileKey(id) + '.jsonl'), seed, 'utf8');
  // 冷启动：counts 为空，但文件里已经有 3 行。水位留足，确保返回的是写入计数而不是裁剪结果。
  const store = new LogStore({ dir, retentionRows: 10, trimSlack: 0 });
  const r = await store.append(id, { message: 'new' });
  equal(r.count, 4, '冷启动首追把已存在的行算错（多算一行会让裁剪提前触发）');
  equal(r.trimmed, false);
  const rows = await store.recent(id, 10);
  equal(rows.length, 4);
  equal(rows[rows.length - 1].msg, 'new');
});

await testAsync('P1-2 并发裁剪：多账号同时裁剪，meta 桶不互覆盖、临时名不冲突', async () => {
  const dir = path.join(t.dir, 'concurrent-meta');
  const store = new LogStore({ dir, retentionRows: 3, trimSlack: 0 });
  const ids = Array.from({ length: 6 }, (_, i) => '账号_N' + String(3000000 + i));
  const jobs = [];
  for (const id of ids) for (let i = 0; i < 12; i++) jobs.push(store.append(id, { message: 'x' + i }));
  // 任一次 meta 写入失败（临时名相同导致 rename ENOENT）都会让这里 reject。
  await Promise.all(jobs);
  const meta = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8'));
  for (const id of ids) {
    assert(meta.accounts[id], id + ' 的 meta 桶丢了（被并发写覆盖）');
    equal(meta.accounts[id].droppedTotal, 9, id + ' 的丢弃计数不对');
    equal((await store.recent(id, 99)).length, 3, id + ' 的文件行数不对');
  }
  const residue = (await readdir(dir)).filter((f) => f.endsWith('.tmp'));
  equal(residue, [], '残留了临时文件：' + residue.join(','));
});

await testAsync('P2-2 导出：头部时间与文件名都用注入时钟', async () => {
  const dir = path.join(t.dir, 'export-clock');
  const ts = new Date(2021, 0, 2, 3, 4, 5).getTime();
  const store = new LogStore({ dir, now: () => ts });
  await store.append('账号_M0000013', { message: 'x' });
  const out = await store.exportText('账号_M0000013');
  const pad = (n) => String(n).padStart(2, '0');
  const d = new Date(ts);
  const expectTime = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
    + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  const expectStamp = String(d.getFullYear()) + pad(d.getMonth() + 1) + pad(d.getDate())
    + '_' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  assert(out.text.includes('导出时间: ' + expectTime), '头部没有用注入时钟：' + out.text.split('\n')[1]);
  assert(out.filename.includes(expectStamp), '文件名没有用注入时钟：' + out.filename);
});

await testAsync('P1-2 临时名唯一：占用/残留的 meta.json.tmp 挡不住本次写入', async () => {
  const dir = path.join(t.dir, 'stale-tmp');
  await mkdir(dir, { recursive: true });
  const id = '账号_T0000001';
  const seed = [1, 2, 3]
    .map((n) => JSON.stringify({ ts: n, level: 'info', kind: 'event', account: id, msg: 'm' + n }))
    .join('\n') + '\n';
  await writeFile(path.join(dir, logFileKey(id) + '.jsonl'), seed, 'utf8');
  // 确定性探针：在固定名 meta.json.tmp 上放一个只读占位（等价于上次异常退出留下的残留、
  // 或被别的进程/扫描器占用）。老实现固定写这个路径会直接失败；pid + 序号的名字不会碰它。
  const staleTmp = path.join(dir, 'meta.json.tmp');
  await writeFile(staleTmp, 'stale', 'utf8');
  await chmod(staleTmp, 0o444);
  try {
    const store = new LogStore({ dir, retentionRows: 1, trimSlack: 0 });
    const out = await store.trim(id);
    equal(out.trimmed, true, '裁剪没有发生：' + JSON.stringify(out));
    equal(out.dropped, 2);
    const meta = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8'));
    assert(meta.accounts[id], 'meta 里没有本次裁剪的记录');
    equal(await readFile(staleTmp, 'utf8'), 'stale', '固定名的占位被覆盖了');
  } finally {
    await chmod(staleTmp, 0o666);
  }
});

test('默认保留条数与设计口径一致', () => {
  equal(DEFAULT_RETENTION_ROWS, 20000);
});

summary();
t.cleanup();
