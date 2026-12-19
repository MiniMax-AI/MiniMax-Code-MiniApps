// Rule self-test for the pre-mortem decision board.
// Run: node plugins/topsuns/pre-mortem-board/test/engine-selftest.mjs
//
// The gate rules live in miniapp/node/engine.mjs, which both the Node service and the page import.
// These assertions pin the behaviour both sides depend on: what is red, what is amber, what the
// verdict is, and what the calibration arithmetic reports.

import { evaluate, GATES, computeCalibration, buildReport } from '../miniapp/node/engine.mjs';

let failures = 0;
const check = (name, cond, detail = '') => {
  if (cond) {
    console.log(`PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL  ${name} ${detail}`);
  }
};

const good = {
  downside: 'ok',
  cappedVersion: 'yes',
  reversibility: 'full',
  smallVersion: 'yes',
  bidState: 'silent',
  edgeTtlDays: 100,
  waitDays: 10,
  failReasons: [{ reason: '需求不存在', signal: '两周内无人愿付定金', checked: 'yes' }],
  falsifierSentence: '如果 6 周内没有第二个付费客户，我该砍掉这条线',
  falsifierAction: '问 10 个目标客户',
  falsifierDeadline: '2027-01-31',
  peerFailures: [
    { case: 'A 项目', transfer: 'no', alsoMe: 'no' },
    { case: 'B 项目', transfer: 'no', alsoMe: 'no' },
    { case: 'C 项目', transfer: 'no', alsoMe: 'no' },
  ],
  onStrongest: 'no',
  requestCost: 'low',
  prePaid: 'yes',
  exploreRoom: 'kept',
  upside: 'up',
  missingConstraint: '他们缺的是客户名单，我缺的是现金流缓冲',
  feedback90: 'yes',
};

// 1. An untouched form produces no verdict and no red light.
const empty = evaluate({});
check('空输入判定为未开始', empty.verdict === 'incomplete', empty.verdict);
check('空输入没有红灯', empty.counts.red === 0, `red=${empty.counts.red}`);
check('空输入没有绿灯（未量化不当作绿灯）', empty.counts.green === 0, `green=${empty.counts.green}`);
check('空输入半衰期为黄灯', empty.gates.find((g) => g.id === 'halflife').level === 'amber');
check('闸门数量为 13', empty.gates.length === 13, `len=${empty.gates.length}`);

// 2. A complete, green answer set passes.
const green = evaluate(good);
check('全绿输入判定为绿灯', green.verdict === 'green', green.verdict);
check('全绿输入 13 道绿灯', green.counts.green === 13 && green.counts.amber === 0 && green.counts.red === 0, JSON.stringify(green.counts));
check('全绿没有待办动作', green.actions.length === 0, `actions=${green.actions.length}`);

// 3. Each red condition fires exactly where it should.
const bad = evaluate({ ...good, downside: 'no', upside: 'down', onStrongest: 'yes' });
const redIds = bad.gates.filter((g) => g.level === 'red').map((g) => g.id);
check('出局检验触发红灯', redIds.includes('survival'), redIds.join(','));
check('不对称性触发红灯', redIds.includes('asymmetry'), redIds.join(','));
check('错配配置触发红灯', redIds.includes('mismatch'), redIds.join(','));
check('整体判定为红灯', bad.verdict === 'red', bad.verdict);
check('红灯优先排在动作最前', bad.actions[0] && bad.actions[0].level === 'red', JSON.stringify(bad.actions[0] || {}));

// 4. Amber conditions.
const amber = evaluate({ ...good, requestCost: 'high', prePaid: 'no' });
check('互惠预付触发黄灯', amber.gates.find((g) => g.id === 'reciprocity').level === 'amber');
check('整体判定为黄灯', amber.verdict === 'amber', amber.verdict);

// 5. Half-life: waiting longer than the edge lasts.
const ttl = evaluate({ ...good, edgeTtlDays: 5, waitDays: 30 });
check('知识半衰期触发红灯', ttl.gates.find((g) => g.id === 'halflife').level === 'red');

// 6. Failure rehearsal missing.
const pre = evaluate({ ...good, failReasons: [] });
check('未做失败预演触发红灯', pre.gates.find((g) => g.id === 'premortem').level === 'red');

// 7. Falsifier missing.
const fals = evaluate({ ...good, falsifierSentence: '' });
check('缺证伪句触发红灯', fals.gates.find((g) => g.id === 'falsifier').level === 'red');

// 8. A transferable peer failure that is also your weakness.
const peers = evaluate({
  ...good,
  peerFailures: [
    { case: 'A', transfer: 'migrate', alsoMe: 'yes' },
    { case: 'B', transfer: 'no', alsoMe: 'no' },
    { case: 'C', transfer: 'no', alsoMe: 'no' },
  ],
});
check('可迁移的失败弱点触发红灯', peers.gates.find((g) => g.id === 'peers').level === 'red');

// 9. Calibration arithmetic.
const decisions = [
  { snapshot: { verdict: 'red', gates: [{ id: 'survival', title: '出局检验', source: 'x', level: 'red' }] }, outcome: { result: 'fail' } },
  { snapshot: { verdict: 'red', gates: [{ id: 'survival', title: '出局检验', source: 'x', level: 'red' }] }, outcome: { result: 'success' } },
  { snapshot: { verdict: 'green', gates: [{ id: 'survival', title: '出局检验', source: 'x', level: 'green' }] }, outcome: { result: 'success' } },
  { snapshot: { verdict: 'green', gates: [{ id: 'survival', title: '出局检验', source: 'x', level: 'green' }] }, outcome: { result: 'fail' } },
  { snapshot: { verdict: 'amber', gates: [] }, outcome: { result: 'pending' } },
];
const cal = computeCalibration(decisions);
check('校准样本数正确', cal.n === 4, `n=${cal.n}`);
check('待复盘计数正确', cal.pending === 1, `pending=${cal.pending}`);
check('红灯判中率 = 50%', Math.abs(cal.verdictBuckets.red.fail / cal.verdictBuckets.red.n - 0.5) < 1e-9);
check('绿灯翻车率 = 50%', Math.abs(cal.verdictBuckets.green.fail / cal.verdictBuckets.green.n - 0.5) < 1e-9);
const gateStat = cal.gates.find((g) => g.id === 'survival');
check('闸门区分度可计算', gateStat && gateStat.lift !== null && Number.isFinite(gateStat.lift), JSON.stringify(gateStat));

// 10. Report export.
const md = buildReport(
  { title: '测试决定', category: '投资', inputs: good, outcome: { result: 'fail', notes: '复盘' } },
  green,
);
check('报告包含标题', md.includes('# 预判：测试决定'));
check('报告包含 13 道闸门', (md.match(/^### /gm) || []).length === 13, String((md.match(/^### /gm) || []).length));
check('报告包含事后校准', md.includes('## 事后校准'));

console.log(`\n${failures === 0 ? '全部通过' : failures + ' 项失败'}（共 ${GATES.length} 道闸门）`);
process.exit(failures === 0 ? 0 : 1);
