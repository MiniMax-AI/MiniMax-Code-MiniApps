import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { appendJsonl, readJsonl, nextSeq, dayKey, monthKey }
  from '../miniapp/node/store.mjs';
import { appendAudit, verifyAudit, hashLine } from '../miniapp/node/audit.mjs';
import { assertInsideRealpath, ensureFactRoot, BoundaryError, factRootPaths }
  from '../miniapp/node/paths.mjs';
import { appendFact, voidFact, appendAction, reviewAction, closeReview, listAllFacts,
  listAllActions, effectiveFacts, effectiveActions, listAllReviews } from '../miniapp/node/facts.mjs';
import { computeMetrics, weekKeyOf } from '../miniapp/node/metrics.mjs';

async function tmpRoot() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'space-test-'));
  const root = path.join(dir, '事实根');
  await ensureFactRoot(root);
  return { dir, root };
}

test('存储：追加后可读回，末行半截被丢弃并告警', async () => {
  const { dir } = await tmpRoot();
  const file = path.join(dir, 'F-202612.jsonl');
  await appendJsonl(file, { id: 'F-20261201-0001', result: 'a' });
  await fs.appendFile(file, '{"id":"F-20261201-0002"');
  const result = await readJsonl(file);
  assert.equal(result.rows.length, 1);
  assert.equal(result.corrupt, false);
  assert.equal(result.warnings[0].code, 'trailing_partial_line');
  await fs.rm(dir, { recursive: true, force: true });
});

test('存储：中间行损坏时整份标异常，不静默继续', async () => {
  const { dir } = await tmpRoot();
  const file = path.join(dir, 'F-202612.jsonl');
  await fs.writeFile(file, '{"id":"F-20261201-0001"}\n{坏行}\n{"id":"F-20261201-0002"}\n', 'utf8');
  const result = await readJsonl(file);
  assert.equal(result.corrupt, true);
  assert.equal(result.corruptAt, 2);
  await fs.rm(dir, { recursive: true, force: true });
});

test('存储：半行不参与续号，序号不会被复用', async () => {
  const { dir } = await tmpRoot();
  const file = path.join(dir, 'F-202612.jsonl');
  await fs.writeFile(file, '{"id":"F-20261201-0007"}\n{"id":"F-20261201-000', 'utf8');
  const result = await readJsonl(file);
  assert.equal(nextSeq(result.rows, /^F-(\d{8})-(\d{4})$/), 8);
  await fs.rm(dir, { recursive: true, force: true });
});

test('存储：日期按本地日历解析，不因时区退一天', () => {
  assert.equal(dayKey('2026-12-09'), '20261209');
  assert.equal(monthKey('2026-12-09'), '202612');
  assert.equal(dayKey('2026-01-01'), '20260101');
});

test('审计：哈希链连续可验', async () => {
  const { dir } = await tmpRoot();
  const file = path.join(dir, '审计.jsonl');
  const tail = path.join(dir, '末行.json');
  await appendAudit(file, tail, { op: 'fact.append', tier: 'L0', target: '10_事实', detail: { fact_id: 'F-1' } });
  await appendAudit(file, tail, { op: 'fact.append', tier: 'L0', target: '10_事实', detail: { fact_id: 'F-2' } });
  const state = await verifyAudit(file, tail);
  assert.equal(state.chain_ok, true);
  assert.equal(state.count, 2);
  assert.equal(state.last_seq, 2);
  assert.equal(state.tail_match, true);
  await fs.rm(dir, { recursive: true, force: true });
});

test('审计：删掉中间一行即被检出', async () => {
  const { dir } = await tmpRoot();
  const file = path.join(dir, '审计.jsonl');
  const tail = path.join(dir, '末行.json');
  await appendAudit(file, tail, { op: 'a', tier: 'L0', target: 't', detail: { i: 1 } });
  await appendAudit(file, tail, { op: 'b', tier: 'L0', target: 't', detail: { i: 2 } });
  await appendAudit(file, tail, { op: 'c', tier: 'L0', target: 't', detail: { i: 3 } });
  const lines = (await fs.readFile(file, 'utf8')).split('\n').filter(Boolean);
  await fs.writeFile(file, lines[0] + '\n' + lines[2] + '\n', 'utf8');
  const state = await verifyAudit(file, tail);
  assert.equal(state.chain_ok, false);
  assert.ok(state.issues.some((issue) => issue.code === 'seq_gap' || issue.code === 'chain_broken'));
  await fs.rm(dir, { recursive: true, force: true });
});

test('审计：删掉最后一行与 dataDir 末行记录不符', async () => {
  const { dir } = await tmpRoot();
  const file = path.join(dir, '审计.jsonl');
  const tail = path.join(dir, '末行.json');
  await appendAudit(file, tail, { op: 'a', tier: 'L0', target: 't', detail: { i: 1 } });
  await appendAudit(file, tail, { op: 'b', tier: 'L0', target: 't', detail: { i: 2 } });
  const lines = (await fs.readFile(file, 'utf8')).split('\n').filter(Boolean);
  await fs.writeFile(file, lines[0] + '\n', 'utf8');
  const state = await verifyAudit(file, tail);
  assert.equal(state.chain_ok, false);
  assert.equal(state.tail_match, false);
  await fs.rm(dir, { recursive: true, force: true });
});

test('路径：越界与 .. 穿越被拒绝', async () => {
  const { dir, root } = await tmpRoot();
  await assert.rejects(() => assertInsideRealpath(root, path.join(root, '..', '外部')),
    (error) => error instanceof BoundaryError && error.status === 403);
  await assert.rejects(() => assertInsideRealpath(root, path.resolve(root, 'a/../../b')),
    (error) => error instanceof BoundaryError);
  await fs.rm(dir, { recursive: true, force: true });
});

test('路径：符号链接逃逸被拒绝', async () => {
  const { dir, root } = await tmpRoot();
  const outside = path.join(dir, '外部');
  await fs.mkdir(outside, { recursive: true });
  const link = path.join(root, '10_事实', '外链');
  try {
    await fs.symlink(outside, link, 'junction');
  } catch {
    await fs.rm(dir, { recursive: true, force: true });
    return;
  }
  await assert.rejects(() => assertInsideRealpath(root, path.join(link, 'x.txt')),
    (error) => error instanceof BoundaryError && error.status === 403);
  await fs.rm(dir, { recursive: true, force: true });
});
