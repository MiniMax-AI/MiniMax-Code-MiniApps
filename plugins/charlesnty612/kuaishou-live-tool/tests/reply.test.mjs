// 跟播纯逻辑：自身消息过滤、关键词匹配、@前缀、导入解析、失败归因。
// 这些判定规则改一个字就可能出「自己回自己」或「把结果未知当失败重发」的事故，
// 所以每条规则都有对应断言；自身消息那条是重中之重。
import {
  MENTION_MAX_LEN,
  coerceId,
  resolveMentionUser,
  buildMentionedReply,
  buildSelfProfile,
  isSelfMessage,
  isSelfMessageWithReason,
  matchKeyword,
  parseReplyImportLines,
  classifyManualReplyFailure,
  truncate,
} from '../miniapp/node/lib/reply.mjs';
import { test, assert, equal, summary } from './_harness.mjs';

// ---------- coerceId ----------
test('coerceId：数字 id 与字符串 id 归一成同一串', () => {
  equal(coerceId(123), '123');
  equal(coerceId('123'), '123');
  equal(coerceId(' 123 '), '123');
});

test('coerceId：bool/None/空值归一成空串', () => {
  equal(coerceId(true), '');
  equal(coerceId(false), '');
  equal(coerceId(null), '');
  equal(coerceId(undefined), '');
  equal(coerceId(''), '');
});

test('coerceId：浮点整数走整串，非整保留精度', () => {
  equal(coerceId(12.0), '12');
  equal(coerceId(12.5), '12.5');
});

// ---------- resolveMentionUser ----------
test('resolveMentionUser：昵称优先，其次 id，兜底观众', () => {
  equal(resolveMentionUser({ fromUserName: '张三', fromUserId: 7 }), '张三');
  equal(resolveMentionUser({ fromUserId: 7 }), '7');
  equal(resolveMentionUser({}), '观众');
  equal(resolveMentionUser(null), '观众');
  equal(resolveMentionUser({ fromUserName: '  李四  ' }), '李四');
});

// ---------- buildMentionedReply ----------
test('buildMentionedReply：拼 @用户 正文，前缀完整', () => {
  equal(buildMentionedReply('张三', '欢迎光临'), '@张三 欢迎光临');
});

test('buildMentionedReply：正文按 40 字上限截断，前缀完整', () => {
  const out = buildMentionedReply('A', 'x'.repeat(100));
  equal(out.length, MENTION_MAX_LEN);
  assert(out.startsWith('@A '), '前缀必须完整');
});

test('buildMentionedReply：用户名过长时只发前缀', () => {
  const user = 'u'.repeat(50);
  const out = buildMentionedReply(user, '正文');
  equal(out.length, MENTION_MAX_LEN);
  assert(out.indexOf('u'.repeat(38)) === 1, '前缀自身超限时也按 40 字截');
});

// ---------- buildSelfProfile / isSelfMessage ----------
test('buildSelfProfile：从 cookie 身份字段与昵称构建画像', () => {
  const p = buildSelfProfile(
    { nickname: '我的小店' },
    [
      { name: 'userId', value: '123' },
      { name: 'sellerId', value: '456' },
      { name: 'other', value: '999' },
    ]
  );
  assert(p.userIds.has('123'));
  assert(p.userIds.has('456'));
  assert(!p.userIds.has('999'));
  assert(p.nicknames.has('我的小店'));
});

test('isSelfMessage：fromUserId 精确匹配（强证据）', () => {
  const p = { userIds: new Set(['123']), nicknames: new Set(['我']) };
  equal(isSelfMessage({ fromUserId: 123, fromUserName: '别人' }, p), true);
});

test('isSelfMessage：昵称兜底匹配（弱证据，strip 后逐字节相等）', () => {
  const p = { userIds: new Set(['123']), nicknames: new Set(['我的昵称']) };
  equal(isSelfMessage({ fromUserId: 999, fromUserName: ' 我的昵称 ' }, p), true);
});

test('isSelfMessage：无画像时不屏蔽，避免误伤观众', () => {
  const p = { userIds: new Set(), nicknames: new Set() };
  equal(isSelfMessage({ fromUserId: 123, fromUserName: '我' }, p), false);
  equal(isSelfMessage(null, p), false);
});

test('isSelfMessage：id 与昵称都不匹配时不屏蔽', () => {
  const p = { userIds: new Set(['123']), nicknames: new Set(['我']) };
  equal(isSelfMessage({ fromUserId: 999, fromUserName: '别人' }, p), false);
});

test('isSelfMessageWithReason：返回 uid / nickname 判定原因', () => {
  const p = { userIds: new Set(['123']), nicknames: new Set(['我']) };
  equal(isSelfMessageWithReason({ fromUserId: 123 }, p), { isSelf: true, reason: 'uid' });
  equal(isSelfMessageWithReason({ fromUserName: '我' }, p), { isSelf: true, reason: 'nickname' });
  equal(isSelfMessageWithReason({ fromUserName: '别人' }, p), { isSelf: false, reason: null });
});

test('自循环路径：自己的弹幕命中关键词也不产生回复（监听层必须先拦下）', () => {
  const p = buildSelfProfile({ nickname: '主播本人' }, [{ name: 'userId', value: '888' }]);
  const c = { commentId: 'c1', fromUserId: '888', fromUserName: '主播本人', commentContent: '优惠券' };
  const keywords = [{ keyword: '优惠券', reply_content: '点小黄车' }];
  equal(isSelfMessage(c, p), true, '自己必须被识别');
  equal(matchKeyword(c.commentContent, keywords).kw, '优惠券', '命中规则本身成立');
  // 监听层的契约：self=true 时不进入发送。该契约在 danmaku.test.mjs 里用发送次数断言。
});

// ---------- matchKeyword ----------
test('matchKeyword：子串命中，大小写不敏感', () => {
  const kws = [{ keyword: '拍了', reply_content: '感谢' }];
  equal(matchKeyword('我拍了', kws).kw, '拍了');
  equal(matchKeyword('已拍了呀', kws).reply, '感谢');
  equal(matchKeyword('VIP', [{ keyword: 'vip', reply_content: '尊享' }]).kw, 'vip');
});

test('matchKeyword：空格分词「或」语义', () => {
  const kws = [{ keyword: '已拍 拍了 加急', reply_content: '催单' }];
  equal(matchKeyword('我加急了', kws).kw, '已拍 拍了 加急');
  equal(matchKeyword('已拍', kws).reply, '催单');
  equal(matchKeyword('没有关键词', kws).kw, null);
});

test('matchKeyword：只取首个命中', () => {
  const kws = [
    { keyword: '包邮', reply_content: '第一' },
    { keyword: '包邮 包邮', reply_content: '第二' },
  ];
  equal(matchKeyword('包邮吗', kws).reply, '第一');
});

test('matchKeyword：回复允许空串，由调用方决定不发', () => {
  const kws = [{ keyword: '你好', reply_content: '' }];
  equal(matchKeyword('你好', kws).reply, '');
  equal(matchKeyword('', kws).kw, null);
  equal(matchKeyword(null, kws).kw, null);
});

// ---------- parseReplyImportLines ----------
test('parseReplyImportLines：Tab 分隔，去输入内重复', () => {
  const text = '拍了\t催单\n加急\t加急处理\n拍了\t重复';
  const out = parseReplyImportLines(text);
  equal(out.pairs, [['拍了','催单'],['加急','加急处理']]);
  equal(out.dups, 1);
  equal(out.badLines, []);
});

test('parseReplyImportLines：兼容逗号与中文冒号，跳过空行', () => {
  const text = '好评，谢谢\n询问：在的\n\n无效行';
  const out = parseReplyImportLines(text);
  equal(out.pairs, [['好评','谢谢'],['询问','在的']]);
  equal(out.badLines, ['无效行']);
});

test('parseReplyImportLines：关键字内空格是「或」语义，不按空格切分', () => {
  const out = parseReplyImportLines('已拍 拍了\t催单');
  equal(out.pairs, [['已拍 拍了','催单']]);
});

test('parseReplyImportLines：关键字或回复为空算格式错误', () => {
  const out = parseReplyImportLines('\t回复\n关键词\t\n');
  equal(out.pairs, []);
  equal(out.badLines.length, 2);
});

// ---------- classifyManualReplyFailure ----------
test('classifyManualReplyFailure：登录态/风控/频率三类归因', () => {
  equal(classifyManualReplyFailure('登录态已失效').kind, 'login');
  equal(classifyManualReplyFailure('HTTP 401').kind, 'login');
  equal(classifyManualReplyFailure('触发风控').kind, 'risk');
  equal(classifyManualReplyFailure('rate limit').kind, 'rate');
  equal(classifyManualReplyFailure('其他错误'), null);
  equal(classifyManualReplyFailure(null), null);
});

// ---------- truncate ----------
test('truncate：超长截断，短文本原样', () => {
  equal(truncate('abcdef', 3), 'abc');
  equal(truncate('ab', 3), 'ab');
  equal(truncate(null, 3), '');
});

test('P2-4 同一行出现多种分隔符时取最靠前的分隔符切分', () => {
  equal(parseReplyImportLines('a：b,c').pairs, [['a', 'b,c']]);
  equal(parseReplyImportLines('a:b，c').pairs, [['a', 'b，c']]);
  equal(parseReplyImportLines('a，b：c').pairs, [['a', 'b：c']]);
});

summary();
