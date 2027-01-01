// 规则引擎自测：确认判定与看板显示的语义一致
// Run: node plugins/topsuns/pre-mortem-board/test/engine-selftest.mjs
import { evaluate, GATES, computeCalibration, buildReport, STAGE_COST_MAP } from '../miniapp/node/engine.mjs';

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
  // 成本与阶段
  stage: 'early',
  stageDiscipline: 'yes',
  lateBehaviour: 'na',
  costUnit: '万元',
  sunk: 10,
  remainingReturn: 40,
  furtherCost: 15,
  exitCost: 3,
  directionOk: 'yes',
  pauseOption: 'yes',
  pauseCost: 2,
  continueLoss: 1,
  restValue: 'yes',
};

// 1. 空输入
const empty = evaluate({});
check('空输入判定为未开始', empty.verdict === 'incomplete', empty.verdict);
check('空输入没有红灯', empty.counts.red === 0, `red=${empty.counts.red}`);
check('空输入没有绿灯（未量化不当作绿灯）', empty.counts.green === 0, `green=${empty.counts.green}`);
check('空输入半衰期为黄灯', empty.gates.find((g) => g.id === 'halflife').level === 'amber');
check('闸门数量为 17', empty.gates.length === 17, `len=${empty.gates.length}`);

// 2. 全绿
const green = evaluate(good);
check('全绿输入判定为绿灯', green.verdict === 'green', green.verdict);
check('全绿输入 17 道绿灯', green.counts.green === 17 && green.counts.amber === 0 && green.counts.red === 0, JSON.stringify(green.counts));
check('全绿没有待办动作', green.actions.length === 0, `actions=${green.actions.length}`);

// 3. 关键红灯
const bad = evaluate({ ...good, downside: 'no', upside: 'down', onStrongest: 'yes' });
const redIds = bad.gates.filter((g) => g.level === 'red').map((g) => g.id);
check('出局检验触发红灯', redIds.includes('survival'), redIds.join(','));
check('不对称性触发红灯', redIds.includes('asymmetry'), redIds.join(','));
check('错配配置触发红灯', redIds.includes('mismatch'), redIds.join(','));
check('整体判定为红灯', bad.verdict === 'red', bad.verdict);
check('红灯优先排在动作最前', bad.actions[0] && bad.actions[0].level === 'red', JSON.stringify(bad.actions[0] || {}));

// 4. 黄灯
const amber = evaluate({ ...good, requestCost: 'high', prePaid: 'no' });
check('互惠预付触发黄灯', amber.gates.find((g) => g.id === 'reciprocity').level === 'amber');
check('整体判定为黄灯', amber.verdict === 'amber', amber.verdict);

// 5. 半衰期红灯
const ttl = evaluate({ ...good, edgeTtlDays: 5, waitDays: 30 });
check('知识半衰期触发红灯', ttl.gates.find((g) => g.id === 'halflife').level === 'red');

// 6. 预演未做
const pre = evaluate({ ...good, failReasons: [] });
check('未做失败预演触发红灯', pre.gates.find((g) => g.id === 'premortem').level === 'red');

// 7. 证伪句缺失
const fals = evaluate({ ...good, falsifierSentence: '' });
check('缺证伪句触发红灯', fals.gates.find((g) => g.id === 'falsifier').level === 'red');

// 8. 他人失败可迁移且是我的弱点
const peers = evaluate({
  ...good,
  peerFailures: [
    { case: 'A', transfer: 'migrate', alsoMe: 'yes' },
    { case: 'B', transfer: 'no', alsoMe: 'no' },
    { case: 'C', transfer: 'no', alsoMe: 'no' },
  ],
});
check('可迁移的失败弱点触发红灯', peers.gates.find((g) => g.id === 'peers').level === 'red');

// 9. 成本与阶段
const stagePlan = evaluate({ ...good, stage: 'plan', sunk: 5 });
check('计划阶段已有沉没成本触发红灯', stagePlan.gates.find((g) => g.id === 'stage').level === 'red');

const stageMid = evaluate({ ...good, stage: 'mid', stageDiscipline: 'no' });
check('中期没有复核点触发红灯', stageMid.gates.find((g) => g.id === 'stage').level === 'red');

const stageLate = evaluate({ ...good, stage: 'late', lateBehaviour: 'add' });
check('后期还在加注触发红灯', stageLate.gates.find((g) => g.id === 'stage').level === 'red');

const costLose = evaluate({ ...good, remainingReturn: 4, furtherCost: 2 });
check('剩余收益小于已投入触发红灯', costLose.gates.find((g) => g.id === 'costReturn').level === 'red');

const costMore = evaluate({ ...good, remainingReturn: 40, furtherCost: 60 });
check('继续投入大于可得收益触发红灯', costMore.gates.find((g) => g.id === 'costReturn').level === 'red');

const locked = evaluate({ ...good, directionOk: 'no', exitCost: 8 });
check('方向不对且退出代价接近已投入触发红灯', locked.gates.find((g) => g.id === 'lockIn').level === 'red');

const noPause = evaluate({ ...good, pauseOption: 'no' });
check('没有暂停选项触发红灯', noPause.gates.find((g) => g.id === 'pause').level === 'red');

const restWins = evaluate({ ...good, continueLoss: 9, pauseCost: 2 });
const restGate = restWins.gates.find((g) => g.id === 'pause');
check('继续损失大于暂停代价时闸门为绿灯', restGate.level === 'green', restGate.level);
check('继续损失更大时给出「歇一歇」的动作', restGate.action.includes('歇一歇'), restGate.action);

const costAmber = evaluate({ ...good, sunk: 10, remainingReturn: 15, furtherCost: 5 });
check('收益不足已投入两倍触发黄灯', costAmber.gates.find((g) => g.id === 'costReturn').level === 'amber');

check('阶段对照表覆盖五个阶段', STAGE_COST_MAP.length === 5, `len=${STAGE_COST_MAP.length}`);

// 10. 校准统计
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

// 11. 报告导出
const md = buildReport({ title: '测试决定', category: '投资', inputs: good, outcome: { result: 'fail', notes: '复盘' } }, green);
check('报告包含标题', md.includes('# 预判：测试决定'));
check('报告包含 17 道闸门', (md.match(/^### /gm) || []).length === 17, String((md.match(/^### /gm) || []).length));
check('报告包含事后校准', md.includes('## 事后校准'));

console.log(`\n${failures === 0 ? '全部通过' : failures + ' 项失败'}（共 ${GATES.length} 道闸门）`);
process.exit(failures === 0 ? 0 : 1);
