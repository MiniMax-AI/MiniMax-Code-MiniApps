// P0-16：手动回复是非幂等写，四种结果（sent / needs_confirm / rejected / aborted）
// 必须如实展示；只有「确认已发出」才清空输入。弹幕列表的回复标签也必须按 state 区分。
import { createClientEnv, flush } from './_client-vm.mjs';
import { testAsync, assert, equal, summary } from './_harness.mjs';

const replyRoute = (payload) => (url) => {
  if (url.startsWith('/api/follow/reply/manual')) {
    if (payload && payload.throw) throw new Error(payload.throw);
    return { ok: true, data: payload };
  }
  return { ok: true, data: {} };
};

async function setup(payload) {
  const env = createClientEnv({ route: replyRoute(payload) });
  await flush();
  env.probe.follow.account = '1';
  env.probe.follow.selectedCommentId = 'c1';
  env.el('manual-reply-text').value = '你好，这款还有货吗';
  return env;
}

async function sendManual(env) {
  env.fire('btn-manual-reply', 'click');
  await flush(24);
}

await testAsync('P0-16 手动回复 sent：弹成功并清空输入', async () => {
  const env = await setup({ state: 'sent', message: 'ok' });
  await sendManual(env);
  equal(env.el('manual-reply-text').value, '', '确认发出后才清空输入');
  equal(env.el('toast').textContent, '手动回复已发送');
  assert(env.el('toast').className.includes('ok'), '成功提示应是 ok 色');
  equal(env.el('manual-note').textContent, '已发送');
});

await testAsync('P0-16 手动回复 needs_confirm：明确待确认，且保留输入', async () => {
  const env = await setup({ state: 'needs_confirm', message: '结果未知，未重发' });
  await sendManual(env);
  equal(env.el('manual-reply-text').value, '你好，这款还有货吗', '待确认时必须保留用户原文');
  assert(env.el('toast').textContent.includes('待人工确认'), '提示要说清待确认：' + env.el('toast').textContent);
  assert(!env.el('toast').className.includes('ok'), '待确认不能弹成功色');
  assert(env.el('manual-note').textContent.includes('结果未知'), '说明区要写清可能已发出：' + env.el('manual-note').textContent);
});

await testAsync('P0-16 手动回复 rejected：弹失败并保留输入', async () => {
  const env = await setup({ state: 'rejected', message: '平台拒绝：内容含敏感词' });
  await sendManual(env);
  equal(env.el('manual-reply-text').value, '你好，这款还有货吗', '失败时输入必须保留，方便改词重试');
  assert(env.el('toast').textContent.includes('回复失败'), '失败 toast 缺失：' + env.el('toast').textContent);
  assert(env.el('toast').textContent.includes('敏感词'), '要带出服务端原因：' + env.el('toast').textContent);
  assert(env.el('manual-note').textContent.includes('回复失败'), '说明区要写明失败');
});

await testAsync('P0-16 手动回复 aborted：弹中止提示并保留输入', async () => {
  const env = await setup({ state: 'aborted', message: '评论发送已中止，未发出' });
  await sendManual(env);
  equal(env.el('manual-reply-text').value, '你好，这款还有货吗', '中止时输入必须保留');
  assert(env.el('toast').textContent.includes('中止'), '中止提示缺失：' + env.el('toast').textContent);
  assert(env.el('manual-note').textContent.includes('未发出'), '要明确这条没有发出');
});

await testAsync('P0-16 手动回复请求异常：不得弹成功、不得清空输入', async () => {
  const env = await setup({ throw: '网络连接被重置' });
  await sendManual(env);
  equal(env.el('manual-reply-text').value, '你好，这款还有货吗', '请求失败时输入必须保留');
  assert(!env.el('toast').className.includes('ok'), '异常时不能弹成功色');
  assert(env.el('toast').textContent.includes('网络连接被重置'), '要展示失败原因');
});

async function withView(env, state) {
  const es = env.eventSources[0];
  es.onmessage({ data: JSON.stringify({
    type: 'danmaku',
    payload: {
      accountId: '1',
      view: {
        seenCount: 1,
        lastComments: [{ commentId: 'c1', fromUserName: '观众', commentContent: '多少钱' }],
        autoReplies: [{ comment: { commentId: 'c1' }, kw: '多少钱', content: '99 元', state }],
      },
    },
  }) });
  await flush();
  return env.el('danmaku-list').innerHTML;
}

await testAsync('P0-16 弹幕标签：只有 sent 显示「已回复」，待确认/失败分别显示', async () => {
  const env = createClientEnv();
  await flush();
  env.probe.follow.account = '1';
  env.probe.state.data = {};

  const sent = await withView(env, 'sent');
  assert(sent.includes('已回复'), 'sent 应显示已回复：' + sent);

  const pending = await withView(env, 'needs_confirm');
  assert(pending.includes('待确认'), 'needs_confirm 应显示待确认：' + pending);
  assert(!pending.includes('已回复'), '待确认不能标成已回复');

  const failed = await withView(env, 'rejected');
  assert(failed.includes('回复失败'), 'rejected 应显示回复失败：' + failed);
  assert(!failed.includes('已回复'), '失败不能标成已回复');

  const aborted = await withView(env, 'aborted');
  assert(aborted.includes('回复中止'), 'aborted 应显示回复中止：' + aborted);
});

// ---------- P1-33：防连点与批量规则串行化 ----------

await testAsync('P1-33 导入 cookie：同步连点两次只发一次 POST', async () => {
  const env = createClientEnv();
  await flush();
  env.el('cookie-text').value = '[{"name":"userId","value":"1"}]';
  const before = env.calls('/api/account/import-cookie').length;
  env.fire('btn-cookie-import-run', 'click');
  env.fire('btn-cookie-import-run', 'click');
  await flush(24);
  equal(env.calls('/api/account/import-cookie').length - before, 1, '连点只能发一次导入');
});

await testAsync('P1-33 跟播写操作：连点「开启监听」只发一次', async () => {
  const env = createClientEnv();
  await flush();
  env.probe.follow.account = '1';
  const before = env.calls('/api/follow/danmaku/start').length;
  env.fire('btn-dm-start', 'click');
  env.fire('btn-dm-start', 'click');
  await flush(24);
  equal(env.calls('/api/follow/danmaku/start').length - before, 1, '连点只能发一次开始请求');
});

await testAsync('P1-33 全部启用：顺序串行 + 只刷新一次状态 + 一次汇总提示', async () => {
  const inflight = { now: 0, max: 0 };
  const env = createClientEnv({
    route: async (url) => {
      if (url.startsWith('/api/follow/replies/toggle')) {
        inflight.now += 1;
        inflight.max = Math.max(inflight.max, inflight.now);
        await Promise.resolve();
        await Promise.resolve();
        inflight.now -= 1;
        return { ok: true, data: {} };
      }
      return { ok: true, data: {} };
    },
  });
  await flush();
  env.probe.follow.account = '1';
  env.probe.state.data = { replyKeywords: { 1: [
    { id: 'k1', keyword: 'a', replyContent: 'A', enabled: 0 },
    { id: 'k2', keyword: 'b', replyContent: 'B', enabled: 0 },
    { id: 'k3', keyword: 'c', replyContent: 'C', enabled: 0 },
  ] } };
  const stateBefore = env.calls('/api/state').length;
  env.fire('btn-reply-enable-all', 'click');
  await flush(40);
  equal(env.calls('/api/follow/replies/toggle').length, 3, '三条规则都要切');
  equal(inflight.max, 1, '批量操作必须顺序串行（并发就会出现 max>1）');
  equal(env.calls('/api/state').length - stateBefore, 1, '批量结束后只刷新一次状态');
  equal(env.el('toast').textContent, '已全部启用（3 条）');
});

await testAsync('P1-33 全部启用全失败：不得报成功', async () => {
  const env = createClientEnv({
    route: (url) => {
      if (url.startsWith('/api/follow/replies/toggle')) return { ok: false, error: '平台拒绝' };
      return { ok: true, data: {} };
    },
  });
  await flush();
  env.probe.follow.account = '1';
  env.probe.state.data = { replyKeywords: { 1: [
    { id: 'k1', keyword: 'a', replyContent: 'A', enabled: 0 },
    { id: 'k2', keyword: 'b', replyContent: 'B', enabled: 0 },
  ] } };
  env.fire('btn-reply-enable-all', 'click');
  await flush(40);
  const text = env.el('toast').textContent;
  assert(!text.includes('已全部启用'), '全失败不能报成功：' + text);
  assert(text.includes('失败'), '要明确报失败：' + text);
  assert(!env.el('toast').className.includes('ok'), '全失败不能是 ok 色');
});

await testAsync('P1-33 删除选中全失败：汇总失败且只刷新一次状态', async () => {
  const env = createClientEnv({
    route: (url) => {
      if (url.startsWith('/api/follow/replies/delete')) return { ok: false, error: '规则不存在' };
      return { ok: true, data: {} };
    },
  });
  await flush();
  const doc = env.ctx && env.ctx.document;
  assert(doc, '无法访问沙箱 document');
  const rows = ['k1', 'k2'].map((id) => ({
    querySelector: () => ({ checked: true }),
    getAttribute: () => id,
  }));
  doc.querySelectorAll = (sel) => (sel === '#reply-body tr' ? rows : []);
  env.probe.follow.account = '1';
  const stateBefore = env.calls('/api/state').length;
  env.fire('btn-reply-del', 'click');
  await flush(40);
  equal(env.calls('/api/follow/replies/delete').length, 2, '勾选两条就要发两次删除');
  equal(env.calls('/api/state').length - stateBefore, 1, '批量结束后只刷新一次状态');
  assert(!env.el('toast').textContent.includes('已删除'), '全失败不能报已删除：' + env.el('toast').textContent);
  assert(env.el('toast').textContent.includes('规则不存在'), '要带出失败原因');
});

await testAsync('P1-33 请求在途时触发按钮置灰，结束后恢复', async () => {
  let release = null;
  const gate = new Promise((r) => { release = r; });
  const env = createClientEnv({
    route: async (url) => {
      if (url.startsWith('/api/follow/danmaku/start')) { await gate; return { ok: true, data: {} }; }
      return { ok: true, data: {} };
    },
  });
  await flush();
  env.probe.follow.account = '1';
  equal(env.el('btn-dm-start').disabled, false, '前置：按钮初始可用');

  env.fire('btn-dm-start', 'click');
  await flush(4);
  equal(env.el('btn-dm-start').disabled, true, '请求在途时触发按钮必须置灰');

  release();
  await flush(24);
  equal(env.el('btn-dm-start').disabled, false, '请求结束后按钮必须恢复可用');
});

await testAsync('P1-33 批量入口：同一条 toggle 路径上的三个按钮一起置灰并恢复', async () => {
  let release = null;
  const gate = new Promise((r) => { release = r; });
  const env = createClientEnv({
    route: async (url) => {
      if (url.startsWith('/api/follow/replies/toggle')) { await gate; return { ok: true, data: {} }; }
      return { ok: true, data: {} };
    },
  });
  await flush();
  env.probe.follow.account = '1';
  env.probe.state.data = { replyKeywords: { 1: [
    { id: 'k1', keyword: 'a', replyContent: 'A', enabled: 0 },
    { id: 'k2', keyword: 'b', replyContent: 'B', enabled: 1 },
  ] } };
  const ids = ['btn-reply-toggle', 'btn-reply-enable-all', 'btn-reply-disable-all'];
  for (const id of ids) equal(env.el(id).disabled, false, '前置：按钮初始可用 ' + id);

  env.fire('btn-reply-enable-all', 'click');
  await flush(4);
  for (const id of ids) equal(env.el(id).disabled, true, '批量在途时该路径上的按钮都要置灰 ' + id);

  release();
  await flush(40);
  for (const id of ids) equal(env.el(id).disabled, false, '批量结束后按钮都要恢复 ' + id);
});

await testAsync('P1-33 手动回复入口：在途置灰，结束后恢复', async () => {
  let release = null;
  const gate = new Promise((r) => { release = r; });
  const env = createClientEnv({
    route: async (url) => {
      if (url.startsWith('/api/follow/reply/manual')) { await gate; return { ok: true, data: { state: 'sent', message: 'ok' } }; }
      return { ok: true, data: {} };
    },
  });
  await flush();
  env.probe.follow.account = '1';
  env.probe.follow.selectedCommentId = 'c1';
  env.el('manual-reply-text').value = '你好，这款还有货吗';
  equal(env.el('btn-manual-reply').disabled, false, '前置：按钮初始可用');

  env.fire('btn-manual-reply', 'click');
  await flush(4);
  equal(env.el('btn-manual-reply').disabled, true, '手动回复在途时按钮必须置灰');

  release();
  await flush(24);
  equal(env.el('btn-manual-reply').disabled, false, '结束后按钮必须恢复可用');
});

summary();
