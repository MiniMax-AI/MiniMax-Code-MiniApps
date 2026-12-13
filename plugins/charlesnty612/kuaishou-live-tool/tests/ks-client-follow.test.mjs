// 跟播两个接口方法：拉最新弹幕（只读可重试）与发评论（非幂等写，绝不重放）。
import { KsClient, FETCH_COMMENTS_PATH, COMMENT_PUBLISH_PATH } from '../miniapp/node/lib/ks-client.mjs';
import { buildSession } from '../miniapp/node/lib/ks-session.mjs';
import { NON_IDEMPOTENT_WRITE_PATHS, ERROR_CODES } from '../miniapp/node/lib/ks-errors.mjs';
import { test, testAsync, assert, equal, summary } from './_harness.mjs';

const cookies = [{ name: 'userId', value: '10010001', domain: '.kwaixiaodian.com' }];

const makeFetch = (script, log) => async (url, init) => {
  const path = String(url).replace('https://zs.kwaixiaodian.com', '').replace(/\?.*/, '');
  log.push({ path, method: init.method, body: init.body ? JSON.parse(init.body) : null });
  let res = typeof script === 'function' ? script(path) : script[path];
  if (!res) res = { status: 200, body: { result: 1 } };
  if (res instanceof Error) throw res;
  return {
    status: res.status ?? 200,
    headers: { get: () => null, getSetCookie: () => [] },
    async text() { return typeof res.body === 'string' ? res.body : JSON.stringify(res.body ?? ''); },
  };
};

const makeClient = (script, { log = [], retries = 2 } = {}) => {
  const session = buildSession({ cookies, area: 'zs' });
  return new KsClient({ session, fetchImpl: makeFetch(script, log), retries, backoffMs: 0, timeoutMs: 2000 });
};

test('路径常量与非幂等清单：发评论必须在清单里，拉弹幕不在', () => {
  equal(FETCH_COMMENTS_PATH, '/gateway/pc/live/assistant/comment/list/latest');
  equal(COMMENT_PUBLISH_PATH, '/rest/pc/live/assistant/comment/publish');
  assert(NON_IDEMPOTENT_WRITE_PATHS.has(COMMENT_PUBLISH_PATH), '发评论是非幂等写');
  assert(!NON_IDEMPOTENT_WRITE_PATHS.has(FETCH_COMMENTS_PATH), '拉弹幕是只读');
});

await testAsync('fetchLatestComments：解析 data.commentList，请求体是 liveStreamId(tab=1)', async () => {
  const log = [];
  const comments = [{ commentId: 'c1', fromUserName: '观众A', commentContent: '拍了' }];
  const client = makeClient({ [FETCH_COMMENTS_PATH]: { status: 200, body: { result: 1, data: { commentList: comments } } } }, { log });
  const r = await client.fetchLatestComments({ liveStreamId: '9001' });
  assert(r.ok);
  equal(r.value, comments);
  equal(log.length, 1);
  equal(log[0].body, { liveStreamId: '9001', tab: 1 });
});

await testAsync('fetchLatestComments：结构异常（缺 data/commentList）返回空列表，不抛', async () => {
  const client = makeClient({ [FETCH_COMMENTS_PATH]: { status: 200, body: { result: 1 } } });
  const r = await client.fetchLatestComments({ liveStreamId: '9001' });
  assert(r.ok);
  equal(r.value, []);
});

await testAsync('fetchLatestComments：网络失败可重试（只读，安全）', async () => {
  const log = [];
  let calls = 0;
  const session = buildSession({ cookies, area: 'zs' });
  const client = new KsClient({
    session, retries: 2, backoffMs: 0,
    fetchImpl: async () => { calls += 1; if (calls === 1) throw new Error('抖动'); return { status: 200, headers: { get: () => null }, async text() { return JSON.stringify({ result: 1, data: { commentList: [] } }); } }; },
  });
  const r = await client.fetchLatestComments({ liveStreamId: '9001' });
  assert(r.ok, '只读失败可重试');
  equal(calls, 2, '重试了一次');
});

await testAsync('commentPublish：成功原样返回 rawBody（result!=1 不判死）', async () => {
  const log = [];
  const client = makeClient({ [COMMENT_PUBLISH_PATH]: { status: 200, body: { result: 0, errorMsg: '内容违规' } } }, { log });
  const r = await client.commentPublish({ liveStreamId: '9001', commentContent: '测试' });
  assert(r.ok, 'rawBody 不判业务码');
  equal(r.value.result, 0);
  equal(log[0].body, { liveStreamId: '9001', commentContent: '测试' });
});

await testAsync('commentPublish：超时是结果未知，只发一次绝不重放', async () => {
  const log = [];
  let calls = 0;
  const session = buildSession({ cookies, area: 'zs' });
  const client = new KsClient({
    session, retries: 3, backoffMs: 0, timeoutMs: 2000,
    fetchImpl: async (url, init) => { calls += 1; log.push(init.body); throw new Error('网络中断'); },
  });
  const r = await client.commentPublish({ liveStreamId: '9001', commentContent: '测试' });
  assert(!r.ok);
  equal(r.error.code, ERROR_CODES.INDETERMINATE_WRITE);
  equal(calls, 1, '非幂等写超时绝不重发');
});

await testAsync('commentPublish：5xx 是结果未知，只发一次绝不重放', async () => {
  const log = [];
  const client = makeClient({ [COMMENT_PUBLISH_PATH]: { status: 500, body: {} } }, { log });
  const r = await client.commentPublish({ liveStreamId: '9001', commentContent: '测试' });
  assert(!r.ok);
  equal(r.error.code, ERROR_CODES.INDETERMINATE_WRITE);
  equal(log.length, 1, '5xx 不重放');
});

summary();
