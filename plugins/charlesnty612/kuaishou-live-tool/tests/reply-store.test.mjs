// 关键词回复库与场控文案的持久化：落盘、重启保留、不重复入库、按位置 diff。
import { ReplyStore, collectNewLines, diffEnabledMsgs } from '../miniapp/node/lib/reply-store.mjs';
import { test, testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

await testAsync('关键词入库：同一词（大小写不敏感）不重复，返回 added/exists', async () => {
  const t = tempDir('ks-reply-store-');
  try {
    const s = new ReplyStore({ file: t.dir + '/reply.json' });
    await s.init();
    const a = await s.addKeywordReply('账号_1', '拍了', '感谢支持');
    equal(a.exists, false);
    equal(a.added, true);
    const b = await s.addKeywordReply('账号_1', '拍了', '另一句');
    equal(b.exists, true);
    equal(b.added, false);
    const c = await s.addKeywordReply('账号_1', 'VIP', '尊享');
    equal(c.added, true);
    const d = await s.addKeywordReply('账号_1', 'vip', '重复');
    equal(d.exists, true);
    const snap = s.snapshot('账号_1');
    equal(snap.keywordReplies.length, 2);
    equal(snap.keywordReplies[0].replyContent, '感谢支持', '重复词不改原内容');
  } finally { t.cleanup(); }
});

await testAsync('落盘重启：新建实例读同一文件，关键词与文案都还在', async () => {
  const t = tempDir('ks-reply-persist-');
  try {
    const file = t.dir + '/reply.json';
    const s1 = new ReplyStore({ file });
    await s1.init();
    await s1.addKeywordReply('账号_1', '拍了', '催单');
    await s1.saveFieldMsgs('账号_1', ['欢迎来到直播间', '点关注不迷路']);
    const s2 = new ReplyStore({ file });
    await s2.init();
    const snap = s2.snapshot('账号_1');
    equal(snap.keywordReplies.length, 1);
    equal(snap.keywordReplies[0].keyword, '拍了');
    equal(snap.fieldMsgs.length, 2);
    equal(snap.fieldMsgs[0].content, '欢迎来到直播间');
  } finally { t.cleanup(); }
});

await testAsync('更新 / 启停 / 删除：字段与 sort 正确落盘', async () => {
  const t = tempDir('ks-reply-crud-');
  try {
    const s = new ReplyStore({ file: t.dir + '/reply.json' });
    await s.init();
    const a = await s.addKeywordReply('账号_1', '拍了', '感谢');
    await s.updateKeywordReply('账号_1', a.id, { replyContent: '感谢下单', enabled: 0 });
    let row = s.snapshot('账号_1').keywordReplies[0];
    equal(row.replyContent, '感谢下单');
    equal(row.enabled, 0);
    await s.toggleKeywordReply('账号_1', a.id, true);
    row = s.snapshot('账号_1').keywordReplies[0];
    equal(row.enabled, 1);
    await s.deleteKeywordReply('账号_1', a.id);
    equal(s.snapshot('账号_1').keywordReplies.length, 0);
  } finally { t.cleanup(); }
});

await testAsync('批量导入：输入内重复跳过，库内已有算 exists', async () => {
  const t = tempDir('ks-reply-import-');
  try {
    const s = new ReplyStore({ file: t.dir + '/reply.json' });
    await s.init();
    await s.addKeywordReply('账号_1', '拍了', '已有');
    const out = await s.importKeywordReplies('账号_1', [['拍了', '新'], ['加急', '催'], ['加急', '重复']]);
    equal(out.added, 1);
    equal(out.exists, 1);
    equal(out.dups, 1);
    equal(s.snapshot('账号_1').keywordReplies.length, 2);
  } finally { t.cleanup(); }
});

await testAsync('账号隔离：不同账号的库互不干扰', async () => {
  const t = tempDir('ks-reply-isolate-');
  try {
    const s = new ReplyStore({ file: t.dir + '/reply.json' });
    await s.init();
    await s.addKeywordReply('账号_1', '拍了', 'A');
    await s.addKeywordReply('账号_2', '拍了', 'B');
    equal(s.snapshot('账号_1').keywordReplies[0].replyContent, 'A');
    equal(s.snapshot('账号_2').keywordReplies[0].replyContent, 'B');
  } finally { t.cleanup(); }
});

test('collectNewLines：非空行去重保序', () => {
  equal(collectNewLines('  a  \n b \n a \n\n c'), ['a', 'b', 'c']);
  equal(collectNewLines(''), []);
});

test('diffEnabledMsgs：公共段 update、旧多删、新多插，sort 恒为行索引', () => {
  const old = [
    { id: 1, content: 'A', enabled: 1, sort: 0 },
    { id: 2, content: 'B', enabled: 1, sort: 1 },
    { id: 3, content: 'C', enabled: 1, sort: 2 },
    { id: 9, content: '老禁用', enabled: 0, sort: 3 },
  ];
  const [updates, deletes, inserts] = diffEnabledMsgs(old, ['A2', 'B2', 'D', 'E']);
  equal(updates, [[1, 'A2', 0], [2, 'B2', 1], [3, 'D', 2]]);
  equal(deletes, []);
  equal(inserts, [['E', 3]]);
});

test('diffEnabledMsgs：新行更少时删除末尾多余启用文案', () => {
  const old = [
    { id: 1, content: 'A', enabled: 1, sort: 0 },
    { id: 2, content: 'B', enabled: 1, sort: 1 },
  ];
  const [updates, deletes, inserts] = diffEnabledMsgs(old, ['A']);
  equal(updates, [[1, 'A', 0]]);
  equal(deletes, [2]);
  equal(inserts, []);
});

await testAsync('saveFieldMsgs：按 diff 落盘，禁用文案完整保留', async () => {
  const t = tempDir('ks-reply-field-');
  try {
    const s = new ReplyStore({ file: t.dir + '/reply.json' });
    await s.init();
    await s.saveFieldMsgs('账号_1', ['A', 'B', 'C']);
    await s.saveFieldMsgs('账号_1', ['A2', 'B2']);
    const snap = s.snapshot('账号_1');
    equal(snap.fieldMsgs.map((m) => m.content), ['A2', 'B2']);
    equal(snap.fieldMsgs.map((m) => m.sort), [0, 1]);
  } finally { t.cleanup(); }
});

await testAsync('P2-3 同毫秒批量生成 ID 互不相同，重启后续接最大序号', async () => {
  const t = tempDir('ks-reply-seq-');
  try {
    const file = t.dir + '/reply.json';
    const clock = () => 1700000000000;
    const s1 = new ReplyStore({ file, now: clock });
    await s1.init();
    await s1.saveFieldMsgs('账号_1', ['A', 'B', 'C', 'D', 'E']);
    const ids = s1.snapshot('账号_1').fieldMsgs.map((m) => m.id);
    equal(ids.length, 5);
    equal(new Set(ids).size, 5, '同毫秒 5 行的 ID 必须互不相同：' + JSON.stringify(ids));
    const seqOf = (id) => Number(String(id).match(/^k(\d+)/)[1]);
    const lastOld = ids[ids.length - 1];
    const s2 = new ReplyStore({ file, now: clock });
    await s2.init();
    await s2.addKeywordReply('账号_2', '新词', '新回复');
    const newId = s2.snapshot('账号_2').keywordReplies[0].id;
    assert(seqOf(newId) > seqOf(lastOld), '重启后序号要续接历史最大值：' + newId + ' vs ' + lastOld);
    await s2.addKeywordReply('账号_2', '新词2', '新回复2');
    const newId2 = s2.snapshot('账号_2').keywordReplies[1].id;
    assert(seqOf(newId2) > seqOf(newId), '同实例内序号要严格递增');
  } finally { t.cleanup(); }
});

// ---------- P2-9：更新时也要守住非空与唯一，不能把规则改成死规则 ----------
await testAsync('P2-9 更新拒绝空关键词与空回复，原行不变', async () => {
  const t = tempDir('ks-reply-update-empty-');
  try {
    const s = new ReplyStore({ file: t.dir + '/reply.json' });
    await s.init();
    const a = await s.addKeywordReply('账号_1', '拍了', '催单');
    const emptyKw = await s.updateKeywordReply('账号_1', a.id, { keyword: '   ' });
    equal(emptyKw.ok, false);
    equal(emptyKw.reason, 'empty');
    const emptyReply = await s.updateKeywordReply('账号_1', a.id, { replyContent: '' });
    equal(emptyReply.ok, false);
    equal(emptyReply.reason, 'empty');
    const row = s.snapshot('账号_1').keywordReplies[0];
    equal(row.keyword, '拍了', '非法更新不能改写原行');
    equal(row.replyContent, '催单');
  } finally { t.cleanup(); }
});

await testAsync('P2-9 更新拒绝与别条重复（忽略大小写），但允许改回自己', async () => {
  const t = tempDir('ks-reply-update-dup-');
  try {
    const s = new ReplyStore({ file: t.dir + '/reply.json' });
    await s.init();
    const a = await s.addKeywordReply('账号_1', '拍了', '催单');
    const b = await s.addKeywordReply('账号_1', '加急', '优先');
    await s.addKeywordReply('账号_1', 'VIP', '尊享');
    const dup = await s.updateKeywordReply('账号_1', a.id, { keyword: '  VIp ' });
    equal(dup.ok, false);
    const dup2 = await s.updateKeywordReply('账号_1', a.id, { keyword: '拍了', replyContent: '换个说法' });
    equal(dup2.ok, true, '改成自己原来的词不算重复');
    const dup3 = await s.updateKeywordReply('账号_1', b.id, { keyword: 'vip' });
    equal(dup3.ok, false, '与别的行大小写不同也算重复');
    equal(dup3.reason, 'exists');
    equal(s.snapshot('账号_1').keywordReplies[1].keyword, '加急', '非法更新不能改写原行');
  } finally { t.cleanup(); }
});

summary();