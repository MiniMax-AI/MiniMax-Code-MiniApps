// I6 脱敏：账号名与凭据值都必须脱掉，且重复脱敏不能变形。
import {
  redactAccountNames, redactSensitiveValues, redactForLog, redactDeep,
  maskAccountLabel, isAccountName, REDACTED_ACCOUNT, REDACTED_VALUE,
} from '../miniapp/node/lib/privacy.mjs';
import { test, assert, equal, summary } from './_harness.mjs';

test('账号名：长串被替换成占位标记', () => {
  equal(redactAccountNames('账号 账号_1234567890 在线'), '账号 账号_<redacted> 在线');
});

test('账号名：短于 8 位的业务序号不误伤', () => {
  equal(redactAccountNames('账号_1234'), '账号_1234');
});

test('账号名：已脱敏形态幂等', () => {
  const once = redactAccountNames('账号_1234567890');
  equal(once, REDACTED_ACCOUNT);
  equal(redactAccountNames(once), REDACTED_ACCOUNT);
});

test('账号名：CJK 账号名不在形态内（不属于凭据泄露面）', () => {
  equal(redactAccountNames('账号_小明的小店'), '账号_小明的小店');
});

test('凭据值：cookie 串里的值被替换、键名保留', () => {
  const out = redactSensitiveValues('Cookie: sid=abc123; kuaishou.shop.b_st=zzz; safe=keep');
  assert(out.includes('sid=<redacted>'), out);
  assert(out.includes('kuaishou.shop.b_st=<redacted>'), out);
  assert(out.includes('safe=keep'), '非敏感键不应被改：' + out);
});

test('凭据值：JSON 字段形态也能脱敏', () => {
  const out = redactSensitiveValues('{"userId":"98765","msg":"ok"}');
  assert(out.includes('"userId":"<redacted>"'), out);
  assert(out.includes('"msg":"ok"'), '非敏感字段不应被改：' + out);
});

test('凭据值：重复脱敏不变形', () => {
  const once = redactSensitiveValues('sid=abc');
  equal(redactSensitiveValues(once), once);
  equal(once, 'sid=' + REDACTED_VALUE);
});

test('组合入口：账号名与凭据值同时脱敏', () => {
  const out = redactForLog('账号_1234567890 登录失效 passToken=xyz');
  assert(out.includes(REDACTED_ACCOUNT), out);
  assert(!out.includes('1234567890'), '账号名仍可见：' + out);
  assert(!out.includes('xyz'), '凭据值仍可见：' + out);
});

test('递归脱敏：嵌套结构里的字符串都被处理', () => {
  const out = redactDeep({ a: ['账号_1234567890', { tid: 'token=abc' }], n: 3 });
  equal(out.n, 3);
  assert(out.a[0] === REDACTED_ACCOUNT, JSON.stringify(out));
  assert(out.a[1].tid === 'token=' + REDACTED_VALUE, JSON.stringify(out));
});

test('显示名：平台 ID 形态与普通昵称各自的掩码', () => {
  equal(maskAccountLabel('账号_12345678'), REDACTED_ACCOUNT);
  equal(maskAccountLabel('abcdefgh'), 'abc****gh');
  equal(maskAccountLabel('小明'), '***');
  equal(maskAccountLabel('__system__'), '系统');
});

test('形态判定：整体匹配而不是包含', () => {
  assert(isAccountName('账号_12345678'), '应判为账号名');
  assert(!isAccountName('前账号_12345678 后'), '包含不算');
  assert(!isAccountName('账号_123'), '不足 8 位不算');
});

test('P0-4 结构化脱敏：对象里的敏感键（数字/布尔/null）直接置标记', () => {
  const out = redactDeep({ userId: 987654321, cookie: true, sid: null, count: 5, label: 'ok' });
  equal(out.userId, REDACTED_VALUE);
  equal(out.cookie, REDACTED_VALUE);
  equal(out.sid, REDACTED_VALUE);
  equal(out.count, 5, '非敏感键不应被改');
  equal(out.label, 'ok');
});

test('P0-4 文本兜底：无引号的数值/布尔敏感字段被脱敏，输出仍可 JSON.parse', () => {
  const out = redactSensitiveValues('{"userId":987654321,"token":12345,"cookie":true,"sid":null,"msg":"ok"}');
  const parsed = JSON.parse(out);
  equal(parsed.userId, REDACTED_VALUE);
  equal(parsed.token, REDACTED_VALUE);
  equal(parsed.cookie, REDACTED_VALUE);
  equal(parsed.sid, REDACTED_VALUE);
  equal(parsed.msg, 'ok', '非敏感字段不应被改');
  assert(!out.includes('987654321'), '数值原值仍可见：' + out);
});

test('P0-4 幂等：二次调用结果不变（结构化与文本两条路径都要）', () => {
  const once = redactSensitiveValues('{"userId":987654321,"cookie":true}');
  equal(redactSensitiveValues(once), once);
  const deepOnce = redactDeep({ userId: 987654321, nested: { sid: null } });
  equal(redactDeep(deepOnce), deepOnce);
});

summary();
