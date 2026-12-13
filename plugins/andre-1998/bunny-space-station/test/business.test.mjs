import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { appendFact, voidFact, appendAction, reviewAction, closeReview, listAllFacts,
  listAllActions, listAllReviews, effectiveFacts, effectiveActions, isoWeekRangeOf }
  from '../miniapp/node/facts.mjs';
import { computeMetrics, weekKeyOf } from '../miniapp/node/metrics.mjs';
import { ensureFactRoot } from '../miniapp/node/paths.mjs';

async function tmpRoot() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'space-biz-'));
  const root = path.join(dir, '事实根');
  await ensureFactRoot(root);
  return { dir, root };
}

test('事实：method 为空、空白、仅空格三种提交都被拒', async () => {
  const { dir, root } = await tmpRoot();
  for (const method of ['', '   ', '\t\n']) {
    await assert.rejects(() => appendFact(root, { result: '做完了', method }),
      (error) => error.code === 'METHOD_REQUIRED');
  }
  await assert.rejects(() => appendFact(root, { result: '  ', method: '怎么做' }),
    (error) => error.code === 'RESULT_REQUIRED');
  await fs.rm(dir, { recursive: true, force: true });
});

test('事实：写入后可读回，编号按当日顺序递增', async () => {
  const { dir, root } = await tmpRoot();
  const first = await appendFact(root, { result: '一', method: '甲', date: '2026-12-09' });
  const second = await appendFact(root, { result: '二', method: '乙', date: '2026-12-09' });
  assert.equal(first.id, 'F-20261209-0001');
  assert.equal(second.id, 'F-20261209-0002');
  const { rows } = await listAllFacts(root);
  assert.equal(effectiveFacts(rows).length, 2);
  await fs.rm(dir, { recursive: true, force: true });
});

test('事实：撤销写冲正行，原行保留但不再计入有效事实', async () => {
  const { dir, root } = await tmpRoot();
  const fact = await appendFact(root, { result: '一', method: '甲', date: '2026-12-09' });
  const voided = await voidFact(root, fact.id);
  assert.equal(voided.void, true);
  assert.equal(voided.void_of, fact.id);
  const { rows } = await listAllFacts(root);
  assert.equal(effectiveFacts(rows).length, 0);
  assert.equal(rows.length, 2);
  await fs.rm(dir, { recursive: true, force: true });
});

test('行动项：没有复查日无法提交', async () => {
  const { dir, root } = await tmpRoot();
  await assert.rejects(() => appendAction(root, { text: '要做的事' }),
    (error) => error.code === 'ACTION_DUE_REQUIRED');
  await assert.rejects(() => appendAction(root, { text: '要做的事', due: '下周' }),
    (error) => error.code === 'ACTION_DUE_INVALID');
  await assert.rejects(() => appendAction(root, { text: '   ', due: '2026-12-16' }),
    (error) => error.code === 'ACTION_TEXT_REQUIRED');
  const action = await appendAction(root, { text: '要做的事', due: '2026-12-16' });
  assert.equal(action.status, 'open');
  assert.equal(action.review_result, null);
  await fs.rm(dir, { recursive: true, force: true });
});

test('行动项：复查结果并入行动项，不新增独立事项', async () => {
  const { dir, root } = await tmpRoot();
  const action = await appendAction(root, { text: '要做的事', due: '2026-12-16' });
  await reviewAction(root, action.id, '有效', '按期做完了');
  const rows = await listAllActions(root);
  const effective = effectiveActions(rows);
  assert.equal(effective.length, 1);
  assert.equal(effective[0].status, 'done');
  assert.equal(effective[0].review_result, '有效');
  await assert.rejects(() => reviewAction(root, action.id, '大概有效'),
    (error) => error.code === 'REVIEW_RESULT_INVALID');
  await fs.rm(dir, { recursive: true, force: true });
});

test('复盘：三问缺一不可，行动项 1–3 条', async () => {
  const { dir, root } = await tmpRoot();
  const week = weekKeyOf(new Date());
  await assert.rejects(() => closeReview(root, week, { q1: 'a', q2: '', q3: 'c', actions: [{ text: 'x', due: '2026-12-16' }] }),
    (error) => error.code === 'REVIEW_QUESTIONS_REQUIRED');
  await assert.rejects(() => closeReview(root, week, { q1: 'a', q2: 'b', q3: 'c', actions: [] }),
    (error) => error.code === 'REVIEW_ACTION_REQUIRED');
  await assert.rejects(() => closeReview(root, week, {
    q1: 'a', q2: 'b', q3: 'c',
    actions: [
      { text: '1', due: '2026-12-16' }, { text: '2', due: '2026-12-16' },
      { text: '3', due: '2026-12-16' }, { text: '4', due: '2026-12-16' },
    ],
  }), (error) => error.code === 'REVIEW_ACTION_LIMIT');
  await fs.rm(dir, { recursive: true, force: true });
});

test('复盘：提交后落盘并带回行动项编号', async () => {
  const { dir, root } = await tmpRoot();
  const week = weekKeyOf(new Date());
  const record = await closeReview(root, week, {
    q1: '做成了什么', q2: '怎么做的', q3: '下次改什么',
    actions: [{ text: '跟进评审意见', due: '2026-12-16', if_then: '如果周五前没收到，就周一当面问' }],
  });
  assert.equal(record.id, 'R-' + week);
  assert.equal(record.actions.length, 1);
  const reviews = await listAllReviews(root);
  assert.equal(reviews.length, 1);
  const actions = effectiveActions(await listAllActions(root));
  assert.equal(actions.length, 1);
  assert.equal(actions[0].from_review, week);
  await fs.rm(dir, { recursive: true, force: true });
});

test('周次区间：周一为一周之始', () => {
  const range = isoWeekRangeOf('2026-W49');
  assert.equal(range.from, '2026-11-30');
  assert.equal(range.to, '2026-12-06');
});

test('指标：按时复查率可观测，空库不报错', async () => {
  const { dir, root } = await tmpRoot();
  const empty = computeMetrics([], [], [], new Date('2026-12-09T10:00:00+08:00'));
  assert.equal(empty.review.on_time_rate, null);
  assert.equal(empty.review.due_total, 0);
  assert.equal(typeof empty.basis.facts, 'number');

  const now = new Date();
  const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')].join('-');
  const action = await appendAction(root, { text: '按期做的事', due: today });
  await reviewAction(root, action.id, '有效');
  const metrics = computeMetrics(
    (await listAllFacts(root)).rows,
    await listAllActions(root),
    [],
    now,
  );
  assert.equal(metrics.review.due_total, 1);
  assert.equal(metrics.review.on_time, 1);
  assert.equal(metrics.review.on_time_rate, 1);
  await fs.rm(dir, { recursive: true, force: true });
});
