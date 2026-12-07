// 游标日志：一次写一行、行内校验和、半截行绝不当作完整记录。
//
// 这类文件最容易出的错是「写一半被杀 -> 读回半截 JSON -> 解析失败按默认值重建」，
// 用户看到的是进度凭空归零。这里逐条证明：半截行会被丢弃并计数，而不是被使用。
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  JobStore, encodeLine, decodeLine, checksum, recordKey,
} from '../miniapp/node/lib/job-store.mjs';
import { JobLedger } from '../miniapp/node/lib/job-ledger.mjs';
import { JOB_STATUS } from '../miniapp/node/lib/jobs.mjs';
import { test, testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const t = tempDir('ks-job-store-');
const fileFor = (name) => path.join(t.dir, name);

const rec = (over = {}) => ({
  v: 1, kind: 'rotation', accountId: '账号_1', status: 'running', windowBound: true,
  pauseReason: '', message: '', cursor: { queue: [1, 2, 3], idx: 1 }, startedAt: 1, updatedAt: 1,
  resumedAt: 0, stoppedAt: 0, owner: 'rt-a', beatAt: 1, ...over,
});

test('S5 日志行编码：解码回来的记录与写入一致，垃圾串一律返回 null', () => {
  const line = encodeLine(rec());
  assert(line.endsWith('\n'), '每行必须以换行结尾，缺换行就分不清写没写完');
  const back = decodeLine(line.slice(0, -1));
  equal(back.accountId, '账号_1');
  equal(back.cursor.queue, [1, 2, 3]);
  equal(decodeLine(''), null);
  equal(decodeLine('not-a-line'), null);
  equal(decodeLine('deadbeef {"v":1}'), null, '校验和不对必须拒绝');
  equal(decodeLine('00000000 {"v":1,"record":{"kind":"rotation","accountId":"a"}}'), null);
});

test('S5 校验和能发现内容被改动（不完整/串行都不会被误认）', () => {
  const line = encodeLine(rec());
  const body = line.slice(0, -1);
  const broken = body.slice(0, 20) + (body[20] === 'x' ? 'y' : 'x') + body.slice(21);
  equal(decodeLine(broken), null, '内容被改动后校验和应失配');
  equal(checksum('abc'), checksum('abc'), '校验和必须稳定');
  assert(checksum('abc') !== checksum('abd'));
});

await testAsync('S5 文件不存在：按空台账启动，不是错误', async () => {
  const store = new JobStore({ file: fileFor('none.log') });
  const out = await store.load();
  equal(out.records, []);
  equal(out.missing, true, '首次启动应被标记为缺失而不是损坏');
  equal(out.torn, 0);
  equal(out.error, null);
});

await testAsync('S5 追加与读回：同一任务多条记录都保留，最后一条是最新状态', async () => {
  const store = new JobStore({ file: fileFor('append.log') });
  await store.put(rec({ status: 'running', updatedAt: 10 }));
  await store.put(rec({ status: 'paused', pauseReason: 'window_closed', updatedAt: 20 }));
  const out = await store.load();
  equal(out.records.length, 2);
  equal(out.records[1].status, 'paused');
  equal(out.records[1].pauseReason, 'window_closed');
  equal(out.torn, 0);
  assert(out.records[0].seq < out.records[1].seq, '序号必须单调，便于判断新老');
});

await testAsync('S5 写到一半崩溃（半截行）：丢弃并计数，绝不产生半个状态', async () => {
  const file = fileFor('torn.log');
  const full = encodeLine(rec({ status: 'paused', pauseReason: 'user' }));
  const half = encodeLine(rec({ status: 'running', owner: 'rt-ghost' })).slice(0, 24);
  mkdirSync(t.dir, { recursive: true });
  writeFileSync(file, full + half, 'utf8');
  const out = await new JobStore({ file }).load();
  equal(out.records.length, 1, '半截行不能被当成一条记录');
  equal(out.records[0].status, 'paused');
  equal(out.torn, 1, '半截行必须被计数，否则界面无法告知「上次没写完」');
  assert(!JSON.stringify(out.records).includes('rt-ghost'), '半截行里的内容不能泄漏成状态');
});

await testAsync('S5 缺结尾换行的完整内容也算没写完：不采信', async () => {
  const file = fileFor('nonewline.log');
  writeFileSync(file, encodeLine(rec({ status: 'running' })).trimEnd(), 'utf8');
  const out = await new JobStore({ file }).load();
  equal(out.records.length, 0, '没有换行结尾 = 无法确认写完了');
  equal(out.torn, 1);
});

await testAsync('S5 压实：把多条记录压成每任务一条，且原子替换、不留临时文件', async () => {
  const file = fileFor('compact.log');
  const store = new JobStore({ file });
  for (let i = 0; i < 6; i += 1) {
    await store.put(rec({ status: i === 5 ? 'paused' : 'running', updatedAt: i }));
  }
  const before = readFileSync(file, 'utf8').length;
  await store.compact([rec({ status: 'paused', pauseReason: 'process_exit', updatedAt: 99 })]);
  const after = readFileSync(file, 'utf8').length;
  assert(after < before, '压实后文件应变小：' + before + ' -> ' + after);
  const out = await new JobStore({ file }).load();
  equal(out.records.length, 1);
  equal(out.records[0].pauseReason, 'process_exit');
  equal(out.torn, 0, '压实产物必须能被完整读回');
  const leftovers = readdirSync(t.dir).filter((f) => f.includes('.tmp'));
  equal(leftovers, [], '压实不能留下临时文件');
});

await testAsync('S5 并发追加：串行落盘，不会互相截断', async () => {
  const file = fileFor('concurrent.log');
  const store = new JobStore({ file });
  await Promise.all(Array.from({ length: 20 }, (_, i) => store.put(rec({ updatedAt: i }))));
  const out = await new JobStore({ file }).load();
  equal(out.records.length, 20, '20 次并发写必须落成 20 条完整记录');
  equal(out.torn, 0);
  const seqs = out.records.map((r) => r.seq);
  equal(seqs.slice().sort((a, b) => a - b), seqs, '序号必须单调递增（没有交错写坏）');
});

await testAsync('S5 记录键：按「种类 + 账号」区分，同一账号的两种任务互不覆盖', async () => {
  equal(recordKey('rotation', 'a'), 'rotation:a');
  assert(recordKey('rotation', 'a') !== recordKey('collect', 'a'), '不同种类的任务不能共用一条记录');
});

await testAsync('P1-20 JobLedger.load：文件物理行超阈值就压实（不看去重后的条目数）', async () => {
  const file = fileFor('ledger-lines.log');
  const line = encodeLine(rec({ accountId: 'same', status: 'paused', owner: '', beatAt: 0, updatedAt: 50 }));
  writeFileSync(file, line.repeat(130), 'utf8');
  const store = new JobStore({ file, now: () => 1000 });
  const ledger = new JobLedger({ store, now: () => 1000, runtimeId: 'rt-test' });
  const out = await ledger.load();
  equal(out.total, 1, '去重后只有一条记录');
  const after = await store.load();
  equal(after.lines, 1, '物理行超过阈值必须压实到 1 行');
});

await testAsync('N-3 pause：进程退出不得覆盖已有的暂停原因', async () => {
  const store = new JobStore({ file: fileFor('ledger-n3.log'), now: () => 1000 });
  const ledger = new JobLedger({ store, now: () => 1000, runtimeId: 'rt-test' });
  await ledger.upsert({ kind: 'collection', accountId: 'a', status: JOB_STATUS.RUNNING, cursor: { x: 1 } });
  await ledger.pause('collection', 'a', { reason: 'user', message: '用户手动暂停' });
  const kept = await ledger.pause('collection', 'a', { reason: 'process_exit', message: '进程已退出' });
  equal(kept.pauseReason, 'user', '用户暂停原因被进程退出覆盖了');
  equal(kept.message, '进程已退出', '退出现场信息仍要更新');
  await ledger.upsert({ kind: 'collection', accountId: 'b', status: JOB_STATUS.RUNNING, cursor: {} });
  const fresh = await ledger.pause('collection', 'b', { reason: 'process_exit', message: '进程已退出' });
  equal(fresh.pauseReason, 'process_exit', '运行中被退出暂停，原因要如实写成 process_exit');
});

summary();
t.cleanup();
