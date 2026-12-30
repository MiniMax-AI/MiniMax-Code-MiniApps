import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redact, suggest } from '../miniapp/client/redact.js';

const word = (text, x, y = 10, width = 8, height = 6) => ({ text, x, y, width, height });
const row = (...tokens) => tokens.map((text, i) => word(text, i * 10));

// All values and coordinates below are synthetic.
test('email, IPv4 and Chinese mobiles in prose, logs and mixed line endings', () => {
  const text = '📧示例+tag.name-7@sample.example.org，\r\nip=192.168.0.255:9070\n手机 +86 138-0000-0000 / 15900000000\r末尾';
  assert.deepEqual(redact(text), {
    text: '📧示例***，\r\nip=***:9070\n手机 *** / ***\r末尾', count: 4,
  });
  for (const sample of ['a@sample.io', '0.0.0.0', '255.255.255.255', '0086 186 0000 0000']) {
    assert.deepEqual(redact(sample), { text: '***', count: 1 });
  }
});

test('absolute POSIX, drive, UNC and quoted paths stop at surrounding delimiters', () => {
  const source = String.raw`in /home/demo/doc.md, /tmp/log.txt:82, /etc/hosts. C:\Users\demo\a.log; D:/docs/report.csv (\\files\demo\a.png) "/Users/demo/Test Folder/a.txt" 'C:\Program Files\Test\file.txt'`;
  assert.deepEqual(redact(source), {
    text: `in ***, ***:82, ***. ***; *** (***) "***" '***'`, count: 8,
  });
  const unquoted = String.raw`C:\Program Files\Demo\a.exe to /Users/Demo User/project.log and C:\Program Files (x86)\Demo\b.exe`;
  assert.deepEqual(redact(unquoted), { text: '*** to *** and ***', count: 3 });
});

test('ordinary text, invalid octets, larger numbers, URLs and relative paths stay unchanged', () => {
  const text = [
    '联系我 @ demo / A / B; incomplete@localhost email@example. \t',
    '256.1.1.1 1.2.3.999 1100.1.1.1 1.2.3.4.5 v2.0.1 v1.2.3.4',
    '12800000000 138000000000 313800000000 job13800000000',
    'https://site.example/demo/a/b?x=1 foo/bar ./file.txt ../demo/file.txt 2026/10/03',
    'token count, secret garden, API key, sk-x, ghp_short. <b>test</b>',
    '正常中文，换行\r保留。',
  ].join('\r\n');
  assert.deepEqual(redact(text), { text, count: 0 });
  assert.deepEqual(redact(''), { text: '', count: 0 });
});

test('bearer, JSON, shell and query assignments retain labels, delimiters and non-secret values', () => {
  const text = [
    'Authorization: Bearer synthetic.123+/==',
    `{"apiKey":"synthetic key", "access_token": "synthetic", "n": 7}`,
    `X-API-Key: sample-value, GITHUB_TOKEN='test-token' clientSecret = "demo\\"quoted"`,
    'token=demo123&limit=10',
    'refreshToken: demo-1; secret_key=demo+value=',
  ].join('\n');
  assert.deepEqual(redact(text), {
    text: [
      'Authorization: Bearer ***',
      `{"apiKey":"***", "access_token": "***", "n": 7}`,
      `X-API-Key: ***, GITHUB_TOKEN='***' clientSecret = "***"`,
      'token=***&limit=10',
      'refreshToken: ***; secret_key=***',
    ].join('\n'),
    count: 9,
  });
});

test('common stand-alone key prefixes and JWT-shaped strings', () => {
  for (const prefix of ['sk-', 'sk-proj-', 'sk-ant-', 'sk_live_', 'ghp_', 'gho_', 'github_pat_', 'glpat-', 'xoxb-']) {
    assert.deepEqual(redact(`[${prefix}synthetic_00000000]`), { text: '[***]', count: 1 });
  }
  for (const key of ['AKIA' + '0'.repeat(16), 'AIza' + 'x'.repeat(35), 'eyJdemo.demo.sig']) {
    assert.deepEqual(redact(key), { text: '***', count: 1 });
  }
});

test('multiline private blocks keep CRLF and LF, including an unfinished final block', () => {
  const text = 'ok\n-----BEGIN RSA PRIVATE KEY-----\r\nexample-only\r\n-----END RSA PRIVATE KEY-----\nafter\n-----BEGIN OPENSSH PRIVATE KEY-----\npartial';
  assert.deepEqual(redact(text), { text: 'ok\n***\r\n***\r\n***\nafter\n***\n***', count: 2 });
  const publicText = '-----BEGIN PUBLIC KEY-----\nexample\n-----END PUBLIC KEY-----';
  assert.deepEqual(redact(publicText), { text: publicText, count: 0 });
});

test('case-sensitive literals include punctuation, Unicode, self-overlap and overlapping built-ins', () => {
  assert.deepEqual(redact('a.b axb A.B a.b [x]*? $& \\ 🧪', ['a.b', '[x]*?', '$&', '\\', '🧪', '', 'a.b']), {
    text: '*** axb A.B *** *** *** *** ***', count: 6,
  });
  for (const terms of [['aba', 'babx', 'x!'], ['x!', 'babx', 'aba']]) {
    assert.deepEqual(redact('ababa babx!', terms), { text: '*** ***', count: 2 });
  }
  assert.deepEqual(redact('prefix:user@example.org!', ['prefix:user', 'org!']), { text: '***', count: 1 });
  assert.deepEqual(redact('a\r\nb', ['a\r\nb']), { text: '***\r\n***', count: 1 });
});

test('text and literal limits are enforced without exposing input or silently truncating', () => {
  const limit = 1024 * 1024;
  assert.equal(redact('x'.repeat(limit), Array(30).fill('y'.repeat(80))).count, 0);
  assert.throws(() => redact('x'.repeat(limit + 1)), /文本/);
  assert.throws(() => redact('文'.repeat(Math.floor(limit / 3) + 1)), /文本/);
  assert.throws(() => redact('demo', Array(31).fill('demo')), /30/);
  assert.throws(() => redact('demo', ['x'.repeat(81)]), /80/);
  assert.throws(() => redact(null), /文本/);
  assert.throws(() => redact('demo', [null]), /自定义词/);
  assert.equal(redact('🧪'.repeat(80), ['🧪'.repeat(80)]).count, 1);
});

test('dense overlaps and long failed candidates finish within the normal input budget', () => {
  const text = 'a'.repeat(1024 * 1024);
  assert.deepEqual(redact(text, Array.from({ length: 30 }, (_, i) => 'a'.repeat(80 - i))), { text: '***', count: 1 });
  const partial = '-----BEGIN PRIVATE KEY-----\n'.repeat(15000);
  assert.equal(redact(partial).text, '***\n'.repeat(15000));
  for (const value of ['a.'.repeat(200000), 'a-'.repeat(200000), '-eyJdemo'.repeat(80000), ' '.repeat(400000)]) {
    assert.deepEqual(redact(value), { text: value, count: 0 });
  }
});

test('OCR maps English phrases and compact Chinese terms to only their words with padding', () => {
  const lines = [row('outside', 'Demo', 'Team', 'OK'), [word('张', 0.9, 19.25), word('三', 10.4, 20.2), word('。', 22, 21)]];
  assert.deepEqual(suggest(lines, ['Demo Team', '张三']), [
    { x: 7, y: 7, width: 24, height: 12 },
    { x: -3, y: 16, width: 25, height: 14 },
  ]);
  assert.deepEqual(suggest(lines, ['demo team', 'Team张']), []);
  assert.deepEqual(suggest([]), []);
});

test('a split mailbox covers its local part even if the second token is already a valid email', () => {
  const line = [word('samp', 44, 129, 73, 24), word('le@example.org', 122, 123, 264, 30)];
  assert.deepEqual(suggest([line]), [{ x: 41, y: 120, width: 348, height: 36 }]);
  const separate = [word('to', 5, 129, 26, 24), ...line];
  assert.deepEqual(suggest([separate]), [{ x: 41, y: 120, width: 348, height: 36 }]);
});

test('OCR resolves spaced email and IP punctuation without swallowing neighboring prose', () => {
  assert.deepEqual(suggest([row('mail', 'demo', '@', 'test', '.', 'example', 'today')]), [
    { x: 7, y: 7, width: 54, height: 12 },
  ]);
  assert.deepEqual(suggest([row('mail', 'demo', '+', 'tag', '@', 'test', '-', 'data', '.', 'org', 'today')]), [
    { x: 7, y: 7, width: 94, height: 12 },
  ]);
  assert.deepEqual(suggest([row('token', '=', 'demo', '@', 'test', '.', 'org', 'today')], ['demo']), [
    { x: 17, y: 7, width: 54, height: 12 },
  ]);
  assert.deepEqual(suggest([row('from', '192', '.', '168', '.', '1', '.', '20', 'to')]), [
    { x: 7, y: 7, width: 74, height: 12 },
  ]);
  assert.deepEqual(suggest([row('x @ example . org', 'ok', '138', '0000', '0000')]), [
    { x: -3, y: 7, width: 14, height: 12 },
    { x: 17, y: 7, width: 34, height: 12 },
  ]);
});

test('OCR covers overlapping terms, secrets and multiline keys, once per span and line', () => {
  assert.deepEqual(suggest([row('A', 'B', 'C')], ['AB', 'BC', 'A B']), [
    { x: -3, y: 7, width: 34, height: 12 },
  ]);
  assert.deepEqual(suggest([row('token', '=', 'synthetic', 'ok'), row('Bearer', 'example-abc')]), [
    { x: 17, y: 7, width: 14, height: 12 },
    { x: 7, y: 7, width: 14, height: 12 },
  ]);
  assert.deepEqual(suggest([
    row('-----BEGIN', 'PRIVATE', 'KEY-----'), [word('example', 3, 20)], row('-----END', 'PRIVATE', 'KEY-----'),
  ]), [
    { x: -3, y: 7, width: 34, height: 12 },
    { x: 0, y: 17, width: 14, height: 12 },
    { x: -3, y: 7, width: 34, height: 12 },
  ]);
});

test('malformed or excessive OCR data fails explicitly with no OCR content in errors', () => {
  assert.throws(() => suggest([[word('synthetic', NaN)]]), /^Error: 识别文字或坐标无效$/);
  assert.throws(() => suggest([Array(32769).fill(word('x', 0))]), /识别词数/);
  assert.throws(() => suggest([row('字'.repeat(400000))]), /文本/);
  assert.throws(() => suggest([row('ok')], ['a'.repeat(81)]), /80/);
});

test('label and mask share spans, including overlaps, without leaking partial values', () => {
  const input = 'demo@example.org 13800000000 192.0.2.10 /tmp/example\r\ntoken=DemoToken123; password="test word" 虚构小组';
  const terms = ['example.org', 'DemoToken', '虚构小组'];
  const output = '[邮箱] [手机号] [IPv4] [路径]\r\ntoken=[令牌]; password="[密码]" [自定义]';
  assert.deepEqual(redact(input, terms, 'label'), { text: output, count: 7 });
  assert.deepEqual(redact(input, terms, 'mask'), { text: output.replace(/\[[^\]]+\]/g, '***'), count: 7 });
  assert.deepEqual(redact(input, terms), redact(input, terms, 'mask'));
  assert.deepEqual(redact('-----BEGIN PRIVATE KEY-----\r\nfake\n-----END PRIVATE KEY-----', [], 'label'), {
    text: '[私钥]\r\n[私钥]\n[私钥]', count: 1,
  });
});

test('HTTP headers keep schemes, cookie names and Set-Cookie attributes', () => {
  const headers = [
    'Authorization: Basic RmFrZURlbW8xMjM=',
    'Authorization: Bearer FakeDemo.2==',
    'Cookie: session=demoX23; pref="demo value"; flag=on',
    'Set-Cookie: id=fake%3D; Path=/auth; HttpOnly; Secure; SameSite=Lax',
    'trace_id=123 status=401',
  ];
  assert.deepEqual(redact(headers.join('\r\n'), [], 'label'), {
    text: [
      'Authorization: Basic [凭据]',
      'Authorization: Bearer [令牌]',
      'Cookie: session=[Cookie]; pref="[Cookie]"; flag=[Cookie]',
      'Set-Cookie: id=[Cookie]; Path=/auth; HttpOnly; Secure; SameSite=Lax',
      headers[4],
    ].join('\r\n'), count: 6,
  });
  assert.deepEqual(suggest([row('Authorization:', 'Basic', 'RmFrZURlbW8xMjM=', 'ok'), row('Cookie:', 'sid=', 'fake', ';', 'lang=', 'demo')]), [
    { x: 17, y: 7, width: 14, height: 12 },
    { x: 17, y: 7, width: 14, height: 12 },
    { x: 47, y: 7, width: 14, height: 12 },
  ]);
});

test('connection credentials and signed parameters leave the host, path and public options readable', () => {
  const input = [
    'postgresql://demo:p%40ss@db.example:5432/test?sslmode=require',
    'mongodb+srv://guest:dummy@cluster.example/db',
    'jdbc:mysql://db.example:3306/app?user=test&password=demo&useSSL=true',
    'https://demo.example/get?file=1&X-Amz-Signature=fake%2Btest%3D&x=2#section',
    'https://demo.example/?sig=/abc123==#section',
  ];
  assert.deepEqual(redact(input.join('\n')), {
    text: [
      'postgresql://***:***@db.example:5432/test?sslmode=require',
      'mongodb+srv://***:***@cluster.example/db',
      'jdbc:mysql://db.example:3306/app?user=***&password=***&useSSL=true',
      'https://demo.example/get?file=1&X-Amz-Signature=***&x=2#section',
      'https://demo.example/?sig=***#section',
    ].join('\n'), count: 8,
  });
});

test('Chinese labels cover full values and preserve adjacent fields and prose', () => {
  const input = '账号：fixture_name，登录密码=Demo!23，验证码是 123 456，5分钟有效。\n收货地址：示例市 测试路 123 号 备注：前台\n错误码：452001';
  assert.deepEqual(redact(input, [], 'label'), {
    text: '账号：[账号]，登录密码=[密码]，验证码是 [验证码]，5分钟有效。\n收货地址：[地址] 备注：前台\n错误码：452001', count: 4,
  });
  assert.deepEqual(suggest([row('密', '码', '：', 'Demo!23', '。'), row('验证码', '：', '123', '456', '，')]), [
    { x: 27, y: 7, width: 14, height: 12 },
    { x: 17, y: 7, width: 24, height: 12 },
  ]);
});

test('a key at the end of a sentence carries over to the value, including short tails', () => {
  const input = '这是你的 access token：\r\neyJfakE42XZc9z.A1bcDefw\nXyZ789a6TEST.qrS\rZ9\ntrace_id=1234 status=403';
  assert.deepEqual(redact(input, [], 'label'), {
    text: '这是你的 access token：\r\n[令牌]\n[令牌]\r[令牌]\ntrace_id=1234 status=403', count: 1,
  });
  assert.deepEqual(redact('Here is the token:\nabc123XYZdef456UVW\n789abcGHIjkl123DEMO\nxy\nNormal log line'), {
    text: 'Here is the token:\n***\n***\n***\nNormal log line', count: 1,
  });
  assert.deepEqual(redact('token:\n  AAAAAAAABBBBBBBB  \r\n\tCCCCCCCCDDDDDDDD\n  zz\n2026-12-30 10:22:33 ERROR'), {
    text: 'token:\n  ***  \r\n\t***\n  ***\n2026-12-30 10:22:33 ERROR', count: 1,
  });
  assert.deepEqual(redact('password:\r\nDemo!45\nOK\n密码：\nTest_1234\n下一行保持原样'), {
    text: 'password:\r\n***\nOK\n密码：\n***\n下一行保持原样', count: 2,
  });
});

test('wrapped and copied opaque strings and JWT-shaped spans also work without a key', () => {
  for (const [before, after] of [
    ['token: abcD12 EFgh34 ijK56 LMno78\nPqR9\nstatus=ok', 'token: ***\n***\nstatus=ok'],
    ['token: a1b2 c3d4 e5f6 g7h8\nx9y0 z9j8\nZ9, status=200', 'token: ***\n***\n***, status=200'],
    ['A1B2C3D4'.repeat(6) + '\n' + 'E5F6G7H8'.repeat(6) + '\nZ9\n普通日志', '***\n***\n***\n普通日志'],
    ['eyJdemo . abcD1234\n. xyz\nOK', '***\n***\nOK'],
    ['aB12cdEFgh34ijKLmn56\nOP78qrSTuv90wxYZab12\nF7\n下一行', '***\n***\n***\n下一行'],
    ['Bearer fake12345AbC\nDEF6789_gHi\n7Y==\ntraceId=demo', 'Bearer ***\n***\n***\ntraceId=demo'],
  ]) assert.deepEqual(redact(before), { text: after, count: 1 });
});

test('OCR covers every wrapped token row with noisy punctuation and adjacent Chinese', () => {
  const lines = [row('复制', 't0ken', '；'), row('前', 'eyJfake123', '。', 'ABcd456', '后'),
    row('xYz789', 'QWe987', '.', 'TESTaB'), row('Z9', '。'), row('错误码', '403')];
  assert.deepEqual(suggest(lines), [
    { x: 7, y: 7, width: 34, height: 12 },
    { x: -3, y: 7, width: 44, height: 12 },
    { x: -3, y: 7, width: 14, height: 12 },
  ]);
  assert.deepEqual(suggest([row('这里是', 'token:'), row('Demo!123'), row('普通正文')]), [
    { x: -3, y: 7, width: 14, height: 12 },
  ]);
});

test('trace IDs, error codes, new fields, blank lines and normal prose stop continuation', () => {
  const plain = [
    'trace_id=123456789abcDEF123456789abcDEF12',
    'requestId: 12345678-90ab-cdef-1234-567890abcdef',
    '错误码：123456 账号异常，请重试。密码错误。验证码过期。',
    'error_code=401 status=retry', 'token:', 'normal log line', 'password:', 'status=ok',
    'token:', '下一行是普通中文。', 'token:', '', 'abc123', 'Basic information',
    'user=demo&limit=2', 'https://demo.example/?page=123&trace=demo',
  ];
  const text = plain.join('\n');
  assert.deepEqual(redact(text), { text, count: 0 });
  assert.deepEqual(suggest(plain.map(value => row(value))), []);
});

test('wrapped values may be quoted or contain punctuation; the next JSON key is not a value', () => {
  const input = 'my token:\n"fake secret"\n密码：\nDemo!@34#%a^&*1234。\npassword:\n"status": "ok"';
  assert.deepEqual(redact(input, [], 'label'), {
    text: 'my token:\n"[令牌]"\n密码：\n[密码]。\npassword:\n"status": "ok"', count: 2,
  });
  assert.deepEqual(redact('token:\neyJdemo\n.abc\n.def\nOK'), { text: 'token:\n***\n***\n***\nOK', count: 1 });
  assert.deepEqual(redact('token: aaaa bbbb cccc 1234 5678\nXYz\nOK'), { text: 'token: ***\n***\nOK', count: 1 });
});

test('a long unprefixed wrapped value covers the short tail, not the next log row', () => {
  const lines = ['A'.repeat(48), 'B'.repeat(48), 'abcde', '说明文字', 'status=200'];
  assert.deepEqual(redact(lines.join('\n')), { text: '***\n***\n***\n说明文字\nstatus=200', count: 1 });
  assert.deepEqual(suggest(lines.map((text, i) => [word(text, 0, 10 * i)])), [
    { x: -3, y: -3, width: 14, height: 12 },
    { x: -3, y: 7, width: 14, height: 12 },
    { x: -3, y: 17, width: 14, height: 12 },
  ]);
  for (const stop of ['403', '错误码：123456', 'Basic information', 'trace_id: 01AbCdEf23456789', '正常下一行', '2026-12-30 08:00:00 INFO startup']) {
    const text = `token: FakeSynthetic12345678\n${stop}`;
    assert.deepEqual(redact(text), { text: `token: ***\n${stop}`, count: 1 });
    assert.deepEqual(suggest([row('token:', 'FakeSynthetic12345678'), row(stop)]), [
      { x: 7, y: 7, width: 14, height: 12 },
    ]);
  }
  const normal = 'mobile 12300000000\nmobile 12300000000';
  assert.deepEqual(redact(normal), { text: normal, count: 0 });
  assert.deepEqual(suggest(normal.split('\n').map(line => row(line))), []);
});

test('dense copied chunks and many wrapped rows stay within the 1 MiB limit', () => {
  const spaced = 'a '.repeat(512 * 1024);
  assert.deepEqual(redact(spaced), { text: spaced, count: 0 });
  const wrapped = 'AbC123456789DEMO\n'.repeat(60000);
  assert.deepEqual(redact(wrapped), { text: '***\n'.repeat(60000), count: 1 });
});
