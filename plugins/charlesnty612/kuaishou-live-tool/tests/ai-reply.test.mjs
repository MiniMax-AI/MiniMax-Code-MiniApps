// AI 自动回复回归测试：模型校验 / 策略判定 / 启停与中止 / 配置持久化 / 弹幕联动 / HTTP 路由 / UI 契约。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, testAsync, assert, equal, throws, tempDir, summary } from './_harness.mjs';
import { clientSource } from './_client-source.mjs';
import { createClientEnv } from './_client-vm.mjs';
import {
  AIReplyEngine, normalizeModelSelection, shouldReply, buildPrompt, AI_SESSION_MAX_TURNS,
} from '../miniapp/node/lib/ai-reply.mjs';
import { LiveAssistantDomain } from '../miniapp/node/lib/domain.mjs';
import { createAiService } from '../miniapp/node/lib/services/ai.mjs';
import { start } from '../miniapp/node/server.mjs';
import { ok, fail, AppError } from '../miniapp/node/lib/result.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const flush = async (n = 8) => { for (let i = 0; i < n; i += 1) await Promise.resolve(); };

test('miniapp.json 声明 agent.run 权限', () => {
  const mini = JSON.parse(readFileSync(path.join(ROOT, 'miniapp/miniapp.json'), 'utf8'));
  assert(Array.isArray(mini.permissions?.agent) && mini.permissions.agent.includes('run'), '缺少 permissions.agent=["run"]');
});

test('normalizeModelSelection：对象校验与字符串拒绝', () => {
  equal(normalizeModelSelection(null).ok, true);
  equal(normalizeModelSelection(null).value, null);
  equal(normalizeModelSelection('[object Object]').ok, false);
  equal(normalizeModelSelection({}).ok, false);
  equal(normalizeModelSelection([]).ok, false);
  const g = normalizeModelSelection({
    providerId: 'minimax', modelId: 'MiniMax-M3.1-Flash', variant: 'thinking', thinking: { effort: 'high' },
  });
  equal(g.ok, true);
  equal(g.value.providerId, 'minimax');
  equal(g.value.modelId, 'MiniMax-M3.1-Flash');
  equal(g.value.variant, 'thinking');
  equal(g.value.thinking.effort, 'high');
});

test('shouldReply：排除词优先于触发词，兼容快手弹幕字段', () => {
  equal(shouldReply({}, { commentContent: '   ' }).reason, 'empty');
  equal(shouldReply({ triggerKeywords: ['价格'], excludeKeywords: ['退款'] }, { commentContent: '价格多少能退款吗' }).reason, 'excluded');
  equal(shouldReply({ triggerKeywords: ['价格'] }, { commentContent: '你好' }).reason, 'no-keyword-match');
  equal(shouldReply({ triggerKeywords: ['价格'] }, { commentContent: '这个价格多少' }).reply, true);
  equal(shouldReply({}, { commentContent: '主播好' }).reply, true);
  assert(buildPrompt('', '多少钱', { nickName: '小王' }).includes('快手直播间主播助理'));
});

await testAsync('AIReplyEngine：默认不传 model、选模型传对象、复用 sessionId、空文本失败', async () => {
  const calls = [];
  const fakeAgent = {
    run: async (input) => { calls.push(input); return { sessionId: 'sess-1', status: 'finished', text: '拍一号链接哦' }; },
  };
  const e = new AIReplyEngine({ agent: fakeAgent, send: async () => ok(true) });
  const r1 = await e.generate({ commentContent: '怎么拍', fromUserName: '小王' });
  equal(r1.ok, true);
  equal(r1.value, '拍一号链接哦');
  equal(calls[0].model, undefined);

  e.setConfig({ model: { providerId: 'minimax', modelId: 'MiniMax-M3' } });
  await e.generate({ commentContent: '有运费险吗', fromUserName: '小王' });
  equal(calls[1].model.providerId, 'minimax');
  equal(calls[1].model.modelId, 'MiniMax-M3');
  equal(calls[1].sessionId, 'sess-1');

  let threw = '';
  try { e.setConfig({ model: 'minimax/M3' }); } catch (err) { threw = err.message; }
  assert(threw.includes('不接受字符串'));

  const eEmpty = new AIReplyEngine({ agent: { run: async () => ({ status: 'finished', text: '  ' }) } });
  const rEmpty = await eEmpty.generate({ commentContent: 'hi' });
  equal(rEmpty.ok, false);
  assert(/未返回可用文本/.test(rEmpty.error.message));
});

await testAsync('AIReplyEngine：停止中止在途生成且不发送、不入待确认、阻断 confirm', async () => {
  const pendingResolvers = [];
  let abortedFlag = false;
  const sends = [];
  const gatedAgent = {
    run: (_input, opts) => new Promise((resolve) => {
      opts?.signal?.addEventListener?.('abort', () => { abortedFlag = true; });
      pendingResolvers.push(resolve);
    }),
  };
  const e = new AIReplyEngine({
    agent: gatedAgent,
    send: async (cand) => { sends.push(cand.reply); return ok(true); },
  });
  e.setConfig({ autoSend: true, perMinute: 30 });
  e.start({ accountId: 'acc1' });

  const p = e.onComment({ commentId: 'c1', commentContent: '多少钱', fromUserName: '小李' }, { accountId: 'acc1' });
  await flush();
  e.stop();
  equal(abortedFlag, true);
  // 即使不听话的 Agent 在 stop 后仍 resolve，代次检查也必须挡住发送
  pendingResolvers.forEach((fn) => fn({ sessionId: 's', status: 'finished', text: '十九块九' }));
  await p;
  equal(sends.length, 0);
  equal(e.snapshot().pending.length, 0);

  // 非自动发送：生成候选后 stop，confirm 必须被阻断且不丢候选
  e.setConfig({ autoSend: false });
  e.start({ accountId: 'acc1' });
  const p2 = e.onComment({ commentId: 'c2', commentContent: '发什么快递', fromUserName: '小张' }, { accountId: 'acc1' });
  await flush();
  pendingResolvers[pendingResolvers.length - 1]({ sessionId: 's2', status: 'finished', text: '默认中通快递' });
  await p2;
  equal(e.snapshot().pending.length, 1);
  const candId = e.snapshot().pending[0].id;
  e.stop();
  const cRes = await e.confirm(candId);
  equal(cRes.ok, false);
  assert(/已停止/.test(cRes.error.message));
  equal(e.snapshot().pending.length, 1);
  equal(sends.length, 0);
});

await testAsync('AIReplyEngine：SEND_UNCONFIRMED 标记待核查不自动重试', async () => {
  const e = new AIReplyEngine({
    agent: { run: async () => ({ sessionId: 's1', status: 'finished', text: '有现货' }) },
    send: async () => fail(new AppError('SEND_UNCONFIRMED', '结果未知，未重发')),
  });
  e.setConfig({ autoSend: true, perMinute: 30 });
  e.start({ accountId: 'acc1' });
  await e.onComment({ commentId: 'c3', commentContent: '有现货吗', fromUserName: '小赵' }, { accountId: 'acc1' });
  const snap = e.snapshot();
  equal(snap.stats.sent, 0);
  equal(snap.stats.failed, 1);
  equal(snap.pending.length, 1);
  equal(snap.pending[0].unconfirmed, true);
});

await testAsync('Domain + 弹幕联动：关键词优先短路 AI，未命中走 AI，重启回灌配置不自启', async () => {
  const t = tempDir('ks-ai-domain-');
  try {
    const aiCalls = [];
    const sentComments = [];
    const fakeAgent = {
      models: async () => ({ default: { providerId: 'minimax', modelId: 'MiniMax-M3' }, models: [{ providerId: 'minimax', modelId: 'MiniMax-M3', displayName: 'MiniMax M3' }] }),
      run: async (input) => { aiCalls.push(input); return { sessionId: 's-live', status: 'finished', text: '亲这是纯棉的哦' }; },
    };
    let polledOnce = false;
    const clientFactory = () => ({
      fetchLatestComments: async () => {
        if (polledOnce) return ok([]);
        polledOnce = true;
        return ok([
          { commentId: '101', fromUserId: 'u1', fromUserName: '买家A', commentContent: '拍了' },
          { commentId: '102', fromUserId: 'u2', fromUserName: '买家B', commentContent: '这是什么面料' },
        ]);
      },
      commentPublish: async ({ commentContent }) => { sentComments.push(commentContent); return ok({ result: 1 }); },
      checkLiveStatus: async () => ok({ liveStreamId: '888888' }),
    });

    const d1 = new LiveAssistantDomain({
      dataDir: t.dir, agent: fakeAgent, clientFactory,
      followSleep: async () => {},
    });
    await d1.init();
    // 写入一个带 cookie 的测试账号
    d1.state.accounts.push({ id: 'acc-1', label: '测试号', nickname: '主播', status: 'online', hasCookies: true });
    await d1.secrets.save('acc-1', [{ name: 'userId', value: '999999' }]);
    d1.liveSessions.set('acc-1', { id: '888888', at: Date.now() });

    await d1.addKeywordReply({ accountId: 'acc-1', keyword: '拍了', replyContent: '感谢下单' });
    const cfgRes = await d1.aiSetConfig({
      autoSend: true, prompt: '简短友好回答', triggerKeywords: [], excludeKeywords: ['退货'],
      perMinute: 10, model: { providerId: 'minimax', modelId: 'MiniMax-M3' },
    });
    equal(cfgRes.ok, true);

    const startRes = await d1.aiStart({ accountId: 'acc-1' });
    equal(startRes.ok, true);
    equal(startRes.value.running, true);

    const dmRes = await d1.startDanmaku({ accountId: 'acc-1' });
    equal(dmRes.ok, true);
    await new Promise((r) => setTimeout(r, 80));

    // 评论 101 命中关键词「拍了」→ 固定话术发送，AI 不应被调用；评论 102 未命中 → AI 回复发送
    equal(aiCalls.length, 1);
    assert(aiCalls[0].text.includes('这是什么面料'));
    assert(sentComments.some((s) => s.includes('感谢下单')));
    assert(sentComments.some((s) => s.includes('亲这是纯棉的哦')));

    const modelsRes = await d1.aiModels();
    equal(modelsRes.ok, true);
    equal(modelsRes.value.models.length, 1);

    await d1.dispose();

    // 重启新实例：配置回灌成功，但 running 必须为 false
    const d2 = new LiveAssistantDomain({ dataDir: t.dir, agent: fakeAgent, clientFactory });
    await d2.init();
    const snap2 = d2.snapshot().ai;
    equal(snap2.prompt, '简短友好回答');
    equal(snap2.autoSend, true);
    equal(snap2.perMinute, 10);
    equal(snap2.model.modelId, 'MiniMax-M3');
    equal(snap2.running, false);
    equal(snap2.enabled, false);
    await d2.dispose();
  } finally {
    t.cleanup();
  }
});

await testAsync('HTTP 路由：/api/ai/* 全链路可用', async () => {
  const t = tempDir('ks-ai-http-');
  const fakeAgent = {
    models: async () => ({ default: { providerId: 'minimax', modelId: 'M3' }, models: [{ providerId: 'minimax', modelId: 'M3', displayName: 'M3' }] }),
    run: async () => ({ sessionId: 's1', status: 'finished', text: '欢迎光临' }),
  };
  const srv = await start({
    listen: { host: '127.0.0.1', port: 0 },
    dataDir: t.dir,
    pluginRoot: ROOT,
    agent: fakeAgent,
  });
  try {
    const base = `http://127.0.0.1:${srv.port}`;
    const post = async (p, body) => {
      const r = await fetch(base + p, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-miniapp-request': '1' },
        body: JSON.stringify(body || {}),
      });
      return { status: r.status, json: await r.json() };
    };
    const g1 = await (await fetch(base + '/api/ai')).json();
    equal(g1.ok, true);
    equal(g1.data.running, false);

    const m1 = await (await fetch(base + '/api/ai/models')).json();
    equal(m1.ok, true);
    equal(m1.data.models[0].modelId, 'M3');

    const c1 = await post('/api/ai/config', { config: { prompt: '路由测试', perMinute: 8, model: { providerId: 'minimax', modelId: 'M3' } } });
    equal(c1.status, 200);
    equal(c1.json.data.prompt, '路由测试');

    const s1 = await post('/api/ai/stop', {});
    equal(s1.status, 200);
    equal(s1.json.data.running, false);
  } finally {
    await srv.dispose();
    t.cleanup();
  }
});

await testAsync('AIReplyEngine：回合未 finished / 停在问卷上时绝不发送（status 与 pendingQuestion 守卫）', async () => {
  const sent = [];
  const cases = [
    ['error 带文本', { sessionId: 's', status: 'error', text: '半截失败回复', error: { code: 'X' } }],
    ['aborted 非我方中止', { sessionId: 's', status: 'aborted', text: '半截中止回复' }],
    ['停在问卷上', { sessionId: 's', status: 'finished', text: '未完成的半截回答', pendingQuestion: { requestId: 'q1', request: { steps: [] } } }],
  ];
  for (const [label, result] of cases) {
    const e = new AIReplyEngine({
      agent: { run: async () => result },
      send: async (c) => { sent.push(c.reply); return ok(true); },
    });
    e.setConfig({ autoSend: true, perMinute: 30 });
    e.start({ accountId: 'acc1' });
    await e.onComment({ commentId: 'c-' + label, commentContent: '多少钱', fromUserName: 'A' }, { accountId: 'acc1' });
    const snap = e.snapshot();
    equal(sent.length, 0, label + '：不应发送');
    equal(snap.stats.sent, 0, label + '：sent 必须为 0');
    equal(snap.stats.generated, 0, label + '：generated 必须为 0');
    equal(snap.stats.failed, 1, label + '：应记一次失败');
    equal(snap.pending.length, 0, label + '：不应进待确认');
    assert(snap.lastError && snap.lastError.message, label + '：必须留痕失败原因');
  }
});

await testAsync('AIReplyEngine：权限被拒优先于 abort 判定并留痕（不能记成跳过）', async () => {
  const e = new AIReplyEngine({
    agent: { run: async () => { throw { code: 'PERMISSION_DENIED', message: '回合已中止' }; } },
    send: async () => ok(true),
  });
  e.setConfig({ autoSend: true, perMinute: 30 });
  e.start({ accountId: 'acc1' });
  await e.onComment({ commentId: 'p1', commentContent: '多少钱', fromUserName: 'A' }, { accountId: 'acc1' });
  const snap = e.snapshot();
  equal(snap.stats.failed, 1, '权限被拒必须记失败');
  equal(snap.stats.skipped, 0, '不能被 abort 正则误判成跳过');
  equal(snap.lastError.code, 'PERMISSION_DENIED');
  assert(/agent:run/.test(snap.lastError.message), '必须提示去插件详情开 agent:run');
});

await testAsync('AIReplyEngine：unconfirmed 候选 confirm 拒绝且不重发', async () => {
  const sent = [];
  const e = new AIReplyEngine({
    agent: { run: async () => ({ sessionId: 's', status: 'finished', text: '有现货' }) },
    send: async (c) => {
      sent.push(c.reply);
      return sent.length === 1 ? fail(new AppError('SEND_UNCONFIRMED', '结果未知')) : ok(true);
    },
  });
  e.setConfig({ autoSend: true, perMinute: 30 });
  e.start({ accountId: 'acc1' });
  await e.onComment({ commentId: 'u1', commentContent: '有现货吗', fromUserName: 'C' }, { accountId: 'acc1' });
  const pend = e.snapshot().pending;
  equal(pend.length, 1);
  equal(pend[0].unconfirmed, true);
  const r = await e.confirm(pend[0].id);
  equal(r.ok, false, '未确认候选必须拒绝确认');
  equal(r.error.code, 'AI_CANDIDATE_UNCONFIRMED');
  equal(sent.length, 1, '绝不能重发第二次');
  equal(e.snapshot().pending.length, 1, '候选必须留在列表里供人工核查');
});

test('AIReplyEngine：maxConcurrent 固定单并发，回灌忽略持久化旧值', () => {
  const e = new AIReplyEngine({ agent: { run: async () => ({ status: 'finished', text: 'x' }) } });
  equal(e.snapshot().maxConcurrent, 1);
  e.setConfig({ maxConcurrent: 1 });
  equal(e.snapshot().maxConcurrent, 1, '传 1 视为幂等');
  throws(() => e.setConfig({ maxConcurrent: 2 }), '单并发');
  throws(() => e.setConfig({ maxConcurrent: 5 }), '单并发');
  e.applyPersisted({ prompt: 'p', maxConcurrent: 5 });
  equal(e.snapshot().maxConcurrent, 1, '持久化旧值不得抬高并发');
  equal(e.snapshot().prompt, 'p');
});

test('buildPrompt：无论是否自定义提示词都固定禁工具', () => {
  const a = buildPrompt('', '多少钱', { nickName: '小王' });
  const b = buildPrompt('只回答价格', '多少钱', { nickName: '小王' });
  assert(a.includes('不要调用任何工具') && b.includes('不要调用任何工具'), '两种提示词都必须禁工具');
  assert(b.includes('只回答价格'));
});

await testAsync('HTTP 路由：/api/ai/start、/confirm、/reject 写路由存在且语义正确', async () => {
  const t = tempDir('ks-ai-http2-');
  const fakeAgent = {
    models: async () => ({ default: { providerId: 'minimax', modelId: 'M3' }, models: [{ providerId: 'minimax', modelId: 'M3' }] }),
    run: async () => ({ sessionId: 's1', status: 'finished', text: '欢迎光临' }),
  };
  const srv = await start({ listen: { host: '127.0.0.1', port: 0 }, dataDir: t.dir, pluginRoot: ROOT, agent: fakeAgent });
  try {
    const base = 'http://127.0.0.1:' + srv.port;
    const post = async (p, body) => {
      const r = await fetch(base + p, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-miniapp-request': '1' },
        body: JSON.stringify(body || {}),
      });
      return { status: r.status, json: await r.json() };
    };
    const st = await post('/api/ai/start', { accountId: 'no-such-account' });
    equal(st.json.ok, false, '未知账号必须拒绝启动');
    assert(st.status >= 400 && st.status < 500, '应是 4xx 业务拒绝而不是 404/500：' + st.status);
    const cf = await post('/api/ai/confirm', { id: 'nope' });
    equal(cf.json.ok, false, '不存在的候选必须拒绝确认');
    const rj = await post('/api/ai/reject', { id: 'nope' });
    equal(rj.status, 200);
    equal(rj.json.ok, true, '忽略不存在的候选是幂等成功');
  } finally {
    await srv.dispose();
    t.cleanup();
  }
});
test('前端 UI 契约：AI 自动回复 Tab 与核心控件完整、无内联事件', () => {
  const html = readFileSync(path.join(ROOT, 'miniapp/client/index.html'), 'utf8');
  const js = clientSource();
  for (const id of ['follow-tab-ai', 'btn-ai-start', 'btn-ai-stop', 'btn-ai-save', 'btn-ai-models', 'ai-model', 'ai-prompt', 'ai-pending', 'ai-stats']) {
    assert(html.includes('id="' + id + '"'), '缺少控件：' + id);
  }
  assert(html.includes('data-tab="ai"'), '缺少 AI Tab 按钮');
  assert(js.includes('/api/ai/config') && js.includes('/api/ai/start') && js.includes('/api/ai/models'));
});

test('前端 UI 契约：开启 AI 处就近披露「弹幕与昵称会发给宿主模型」', () => {
  const html = readFileSync(path.join(ROOT, 'miniapp/client/index.html'), 'utf8');
  // 披露必须与「开启 AI 回复」按钮同处一个 Tab 面板，不能只藏在仓库文档里。
  const panelStart = html.indexOf('id="follow-tab-ai"');
  const btnAt = html.indexOf('id="btn-ai-start"');
  assert(panelStart >= 0 && btnAt > panelStart, 'AI 面板与开启按钮必须存在且按钮在面板内');
  const between = html.slice(panelStart, btnAt);
  assert(/弹幕/.test(between) && /昵称/.test(between) && /发送/.test(between),
    '开启按钮之前必须就近说明弹幕文本与观众昵称会发送给宿主模型');
});

test('前端 aiSelectedModel：同模型保留 variant/thinking，换模型不串用，variant:"" 不当未指定丢弃', () => {
  const env = createClientEnv();
  const sel = env.el('ai-model');
  const probe = env.probe;
  assert(typeof probe.aiSelectedModel === 'function', 'aiSelectedModel 必须可被测试探针取到');
  const pick = (curModel, optionValue) => {
    sel.value = optionValue;
    probe.state.data = { ai: { model: curModel } };
    return probe.aiSelectedModel();
  };
  // 无当前模型：只带 providerId/modelId，不得凭空造档位。
  const bare = pick(null, 'minimax::M3');
  equal(bare.providerId, 'minimax');
  equal(bare.modelId, 'M3');
  equal('variant' in bare, false, '无当前模型不应凭空造 variant');
  equal('thinking' in bare, false, '无当前模型不应凭空造 thinking');
  // 同模型 + 非空 variant + thinking：两者都必须保留（否则点一次保存就静默清掉思考档位）。
  const keep = pick({ providerId: 'minimax', modelId: 'M3', variant: 'thinking', thinking: { effort: 'high' } }, 'minimax::M3');
  equal(keep.variant, 'thinking', '同模型必须保留 variant');
  equal(keep.thinking.effort, 'high', '同模型必须保留 thinking.effort');
  // 同模型 + variant:''（明确关闭思考）：不能当「未指定」丢弃。
  const emptyVariant = pick({ providerId: 'minimax', modelId: 'M3', variant: '' }, 'minimax::M3');
  equal(emptyVariant.variant, '', 'variant:"" 表示明确关闭思考，必须保留');
  // 换模型：不得沿用旧模型的档位（串用会把 A 模型的思考档位带到 B 模型）。
  const switched = pick({ providerId: 'minimax', modelId: 'M3', variant: 'thinking', thinking: { effort: 'high' } }, 'minimax::M4');
  equal(switched.modelId, 'M4');
  equal('variant' in switched, false, '换模型不得沿用旧 variant');
  equal('thinking' in switched, false, '换模型不得沿用旧 thinking');
  // 同模型但当前没有 thinking：只保留 variant，不新增 thinking。
  const noThinking = pick({ providerId: 'minimax', modelId: 'M3', variant: 'thinking' }, 'minimax::M3');
  equal(noThinking.variant, 'thinking');
  equal('thinking' in noThinking, false, '当前无 thinking 时不应新增 thinking');
  // 下拉为空（Host 默认）：返回 null，不带任何档位。
  sel.value = '';
  probe.state.data = { ai: { model: { providerId: 'minimax', modelId: 'M3' } } };
  equal(probe.aiSelectedModel(), null, '下拉为空应返回 null（Host 默认）');
});

await testAsync('AIReplyEngine：待确认队列满 20 条时拒绝新候选并留痕，绝不静默丢弃已有候选', async () => {
  const events = [];
  const e = new AIReplyEngine({
    agent: { run: async () => ({ sessionId: 's', status: 'finished', text: '回复' }) },
    emit: (type, payload) => { if (type === 'ai') events.push(payload); },
    send: async () => ok(true),
  });
  e.setConfig({ autoSend: false, perMinute: 30 });
  e.start({ accountId: 'acc1' });
  for (let i = 0; i < 20; i += 1) {
    await e.onComment({ commentId: 'c' + i, commentContent: '问' + i, fromUserName: 'U' }, { accountId: 'acc1' });
  }
  equal(e.snapshot().pending.length, 20, '应填满到容量上限');
  equal(e.snapshot().stats.pendingOverflow, 0, '未超容量前不应有溢出计数');
  // 第 21 条：必须被拒绝并留痕，且不得挤掉已有候选。
  await e.onComment({ commentId: 'c20', commentContent: '问20', fromUserName: 'U' }, { accountId: 'acc1' });
  const snap = e.snapshot();
  equal(snap.pending.length, 20, '队列仍为容量上限，不得丢已有候选');
  equal(snap.stats.pendingOverflow, 1, '溢出必须计数');
  equal(snap.pending[0].comment, '问0', '最旧候选必须仍在（不被静默挤出）');
  equal(events.some((ev) => ev.phase === 'pending-overflow'), true, '必须发出 pending-overflow 事件');
  equal(snap.pendingCapacity, 20, '快照必须给出容量，供界面提示');
  // 快照必须整份下发：界面不能因「只取一端」而漏看候选。
  equal(snap.pending.length, e.pending.length, '快照必须与内部队列等长');
});

await testAsync('AIReplyEngine：confirm 明确失败时候选回插队列不消失，二次确认可成功', async () => {
  const events = [];
  let attempt = 0;
  const e = new AIReplyEngine({
    agent: { run: async () => ({ sessionId: 's', status: 'finished', text: '回复' }) },
    emit: (type, payload) => { if (type === 'ai') events.push(payload); },
    send: async () => {
      attempt += 1;
      if (attempt === 1) return fail(new AppError('SEND_FAILED', '平台拒绝'));
      return ok(true);
    },
  });
  e.setConfig({ autoSend: false, perMinute: 30 });
  e.start({ accountId: 'acc1' });
  await e.onComment({ commentId: 'f1', commentContent: '有货吗', fromUserName: 'A' }, { accountId: 'acc1' });
  const candId = e.snapshot().pending[0].id;
  const r = await e.confirm(candId);
  equal(r.ok, false, '发送失败必须返回失败');
  const after = e.snapshot();
  equal(after.pending.length, 1, '候选必须回插队列，不得无声消失');
  equal(after.pending[0].id, candId, '回插的是同一条候选');
  equal('unconfirmed' in after.pending[0], false, '明确失败不是结果未知，不标 unconfirmed');
  assert(/平台拒绝/.test(after.pending[0].message || ''), '回插候选要带失败原因');
  equal(after.stats.failed, 1, '明确失败只记一次失败');
  // 明确失败后仍可再次手动确认（不会造成重复发送，因为第一次确实没发出去）。
  const r2 = await e.confirm(candId);
  equal(r2.ok, true, '明确失败后可再次手动确认');
  equal(e.snapshot().pending.length, 0, '成功后候选出队');
  equal(e.snapshot().stats.sent, 1, '成功只记一次已发');
});

await testAsync('AIReplyEngine：unconfirmed 且已停止时候选仍留痕在队列（不只加统计后静默 return）', async () => {
  const events = [];
  const e = new AIReplyEngine({
    agent: { run: async () => ({ sessionId: 's', status: 'finished', text: '回复' }) },
    emit: (type, payload) => { if (type === 'ai') events.push(payload); },
    send: async () => fail(new AppError('SEND_UNCONFIRMED', '结果未知')),
  });
  e.setConfig({ autoSend: true, perMinute: 30 });
  e.start({ accountId: 'acc1' });
  // 让发送在「已停止」状态下返回未知：模拟发送途中被 stop。
  const origSend = e.send;
  e.send = async (cand, opts) => { e.stop(); return origSend(cand, opts); };
  await e.onComment({ commentId: 'u1', commentContent: '有现货吗', fromUserName: 'C' }, { accountId: 'acc1' });
  const snap = e.snapshot();
  equal(snap.pending.length, 1, '已停止时的未知结果候选必须留在队列供人工核查');
  equal(snap.pending[0].unconfirmed, true, '必须标成待核查');
  equal(snap.stats.failed, 1, '未知结果记一次失败');
  equal(snap.stats.pendingConfirm, 1, '入队只记一次待确认，不重复计数');
  equal(events.some((ev) => ev.phase === 'unconfirmed'), true, '必须发出 unconfirmed 事件');
});

await testAsync('ai 服务：onComment 的 fire-and-forget 调用必须收口异常，不产生未处理拒绝', async () => {
  const rejections = [];
  const onRejection = (e) => { rejections.push(e); };
  process.on('unhandledRejection', onRejection);
  const ctrl = createAiService({
    agent: { run: async () => ({ status: 'finished', text: 'x' }) },
    emit: () => {}, now: () => 1, getState: () => ({}), persist: async () => {},
    log: async () => {}, requireAccount: () => ({ id: 'acc1' }), cookiesFor: async () => ({}),
    clientFactory: () => ({}), ensureLiveId: async () => ({ id: 'L' }),
    commentSenderFor: () => ({ send: async () => ({ state: 'sent' }) }),
    liveSessions: new Map(), danmakuPollers: new Map(),
  });
  try {
    // 让引擎的 onComment 直接 reject：模拟弹幕回调里的未预期异常。
    ctrl.engine.onComment = async () => { throw Object.assign(new Error('弹幕回调炸了'), { code: 'BOOM' }); };
    ctrl.onComment('acc1', { commentContent: 'x', fromUserName: 'U' });
    await flush(10);
    equal(rejections.length, 0, '不得产生未处理拒绝');
    equal(ctrl.engine.snapshot().stats.failed, 1, '异常必须被收口并记一次失败');
    equal(ctrl.engine.snapshot().lastError.code, 'BOOM', '异常原因必须留痕到快照');
  } finally {
    process.off('unhandledRejection', onRejection);
  }
});

test('AIReplyEngine：reportInternalError 留痕并计数，绝不重试', () => {
  const events = [];
  const e = new AIReplyEngine({ emit: (type, payload) => { if (type === 'ai') events.push(payload); } });
  e.reportInternalError(Object.assign(new Error('内部炸了'), { code: 'BOOM' }));
  const snap = e.snapshot();
  equal(snap.stats.failed, 1, '内部异常必须记一次失败');
  equal(snap.lastError.code, 'BOOM', '必须留痕错误码');
  assert(/内部炸了/.test(snap.lastError.message), '必须留痕错误信息');
  equal(events.some((ev) => ev.phase === 'failed'), true, '必须发失败事件');
  // 无 code 时兜底为 AI_INTERNAL，不吞成空错误码。
  e.reportInternalError(new Error('无码'));
  equal(e.snapshot().lastError.code, 'AI_INTERNAL', '无 code 时兜底为 AI_INTERNAL');
});

await testAsync('AIReplyEngine：同会话回合数达上限后弃用 sessionId，下一条开新会话（控 token 增长）', async () => {
  const calls = [];
  let n = 0;
  const e = new AIReplyEngine({
    agent: { run: async (input) => { calls.push(input); n += 1; return { sessionId: 'sess', status: 'finished', text: '回复' + n }; } },
    send: async () => ok(true),
  });
  e.setConfig({ autoSend: true, perMinute: 30 });
  e.start({ accountId: 'acc1' });
  // 首条：不带 sessionId。
  await e.onComment({ commentId: 's1', commentContent: 'a', fromUserName: 'U' }, { accountId: 'acc1' });
  equal(calls[0].sessionId, undefined, '首条不带 sessionId');
  // 再灌到达到上限的那一条为止。
  for (let i = 2; i <= AI_SESSION_MAX_TURNS; i += 1) {
    await e.onComment({ commentId: 's' + i, commentContent: 'q' + i, fromUserName: 'U' }, { accountId: 'acc1' });
  }
  equal(calls[calls.length - 1].sessionId, 'sess', '达到上限前一条仍复用会话');
  // 达上限后：下一条必须开新会话（不带 sessionId），避免无界累积上下文。
  await e.onComment({ commentId: 'sx', commentContent: 'after', fromUserName: 'U' }, { accountId: 'acc1' });
  equal(calls[calls.length - 1].sessionId, undefined, '达上限后下一条必须开新会话');
  // 停止会清空会话与回合计数。
  e.stop();
  await e.start({ accountId: 'acc1' });
  await e.onComment({ commentId: 'sy', commentContent: 'again', fromUserName: 'U' }, { accountId: 'acc1' });
  equal(calls[calls.length - 1].sessionId, undefined, '停止后必须新建会话');
});

await testAsync('ai 服务：换场时在途自动发送必须拦截旧场次候选，绝不发进新直播间', async () => {
  const events = [];
  const sent = [];
  const agentCalls = [];
  let releaseFirst = null;
  let callIndex = 0;
  const liveSessions = new Map([['acc1', { id: 'L1', at: 1 }]]);
  const danmakuPollers = new Map([['acc1', { liveId: 'L1', running: true }]]);
  const ctrl = createAiService({
    agent: {
      run: async (input) => {
        agentCalls.push(input);
        callIndex += 1;
        if (callIndex === 1) {
          return new Promise((resolve) => { releaseFirst = resolve; });
        }
        return { sessionId: 'sess-L2', status: 'finished', text: '新场次回复' };
      },
    },
    emit: (type, payload) => { if (type === 'ai') events.push(payload); },
    now: () => 1000,
    getState: () => ({}),
    persist: async () => {},
    log: async () => {},
    requireAccount: () => ({ id: 'acc1' }),
    cookiesFor: async () => ([{ name: 'userId', value: '999' }]),
    clientFactory: () => ({}),
    ensureLiveId: async () => ({ id: 'L1' }),
    commentSenderFor: () => ({
      send: async (payload) => { sent.push(payload); return { state: 'sent' }; },
    }),
    liveSessions,
    danmakuPollers,
  });

  await ctrl.service.aiSetConfig({ autoSend: true, perMinute: 30 });
  const started = await ctrl.service.aiStart({ accountId: 'acc1' });
  equal(started.ok, true);

  // 旧场次 L1 收到弹幕并进入在途生成
  ctrl.onComment('acc1', { commentId: 'c-l1', commentContent: '多少钱', fromUserName: '买家1' }, 'L1');
  await flush(10);
  equal(agentCalls.length, 1);

  // 生成期间账号下播并开启新场次 L2
  danmakuPollers.set('acc1', { liveId: 'L2', running: true });
  liveSessions.set('acc1', { id: 'L2', at: 2 });

  // 旧场次生成完成：必须识别到场次已切换，绝不发送到 L2，也不入待确认队列
  releaseFirst({ sessionId: 'sess-L1', status: 'finished', text: '旧场次十九块九' });
  await flush(20);
  equal(sent.length, 0, '旧场次在途自动回复绝不能发到新场次 L2');
  equal(ctrl.service.aiSnapshot().pending.length, 0, '过期候选不得留在待确认队列');
  assert(ctrl.service.aiSnapshot().stats.skipped >= 1, '过期候选应计入 skipped');
  equal(events.some((ev) => ev.phase === 'discarded' && ev.reason === 'live-changed'), true, '应发出 live-changed 丢弃事件');

  // 新场次 L2 的新弹幕：正常发送且目标为 L2，不得继承 L1 的 sessionId
  ctrl.onComment('acc1', { commentId: 'c-l2', commentContent: '怎么拍', fromUserName: '买家2' }, 'L2');
  await flush(20);
  equal(sent.length, 1, '新场次弹幕应正常发送');
  equal(sent[0].liveId, 'L2', '新场次发送目标必须为 L2');
  equal(agentCalls[1].sessionId, undefined, '换场后不得复用旧场次 sessionId');
});

await testAsync('ai 服务：换场或停播后手动确认旧场次候选必须拒绝发送', async () => {
  const sent = [];
  const liveSessions = new Map([['acc1', { id: 'L1', at: 1 }]]);
  const danmakuPollers = new Map([['acc1', { liveId: 'L1', running: true }]]);
  let seq = 0;
  const ctrl = createAiService({
    agent: { run: async () => { seq += 1; return { sessionId: 's-' + seq, status: 'finished', text: '候选回复' + seq }; } },
    emit: () => {},
    now: () => 2000 + seq,
    getState: () => ({}),
    persist: async () => {},
    log: async () => {},
    requireAccount: () => ({ id: 'acc1' }),
    cookiesFor: async () => ([{ name: 'userId', value: '999' }]),
    clientFactory: () => ({}),
    ensureLiveId: async () => ({ id: 'L1' }),
    commentSenderFor: () => ({
      send: async (payload) => { sent.push(payload); return { state: 'sent' }; },
    }),
    liveSessions,
    danmakuPollers,
  });

  await ctrl.service.aiSetConfig({ autoSend: false, perMinute: 30 });
  await ctrl.service.aiStart({ accountId: 'acc1' });

  // L1 生成一条待确认候选，必须绑定来源 liveId='L1'
  ctrl.onComment('acc1', { commentId: 'm1', commentContent: '有货吗', fromUserName: '小王' }, 'L1');
  await flush(20);
  const snap1 = ctrl.service.aiSnapshot();
  equal(snap1.pending.length, 1);
  equal(snap1.pending[0].liveId, 'L1');
  equal(snap1.pending[0].bind.liveId, 'L1');
  const cand1 = snap1.pending[0].id;

  // 场景 A：旧场次已结束（liveSessions 清空且旧 poller 暂停），手动确认必须拒绝
  liveSessions.delete('acc1');
  danmakuPollers.set('acc1', { liveId: 'L1', running: false });
  const endRes = await ctrl.service.aiConfirm(cand1);
  equal(endRes.ok, false, '直播结束时应拒绝发送');
  equal(endRes.error.code, 'NO_LIVE_STREAM');
  equal(sent.length, 0, '不得发送');

  // 场景 B：开启新场次 L2 后再次手动确认 L1 候选，必须拒绝并清理过期候选
  liveSessions.set('acc1', { id: 'L2', at: 2 });
  danmakuPollers.set('acc1', { liveId: 'L2', running: true });
  const mismatchRes = await ctrl.service.aiConfirm(cand1);
  equal(mismatchRes.ok, false, '换场后手动确认旧候选必须被拒绝');
  equal(mismatchRes.error.code, 'AI_LIVE_MISMATCH');
  equal(sent.length, 0, '旧场次候选绝不能发到 L2');
  equal(ctrl.service.aiSnapshot().pending.length, 0, '过期候选应从待确认队列移除');

  // 新场次 L2 的新候选可以正常手动确认发送
  ctrl.onComment('acc1', { commentId: 'm2', commentContent: '包邮吗', fromUserName: '小李' }, 'L2');
  await flush(20);
  const snap2 = ctrl.service.aiSnapshot();
  equal(snap2.pending.length, 1);
  equal(snap2.pending[0].liveId, 'L2');
  const okRes = await ctrl.service.aiConfirm(snap2.pending[0].id);
  equal(okRes.ok, true, '新场次候选应确认发送成功');
  equal(sent.length, 1);
  equal(sent[0].liveId, 'L2');

  // 场景 C：停止后再换场重启，残留旧场次待确认候选应被清理
  ctrl.onComment('acc1', { commentId: 'm3', commentContent: '发什么快递', fromUserName: '小赵' }, 'L2');
  await flush(20);
  equal(ctrl.service.aiSnapshot().pending.length, 1);
  await ctrl.service.aiStop();
  liveSessions.set('acc1', { id: 'L3', at: 3 });
  danmakuPollers.set('acc1', { liveId: 'L3', running: true });
  await ctrl.service.aiStart({ accountId: 'acc1' });
  equal(ctrl.service.aiSnapshot().pending.length, 0, '停止后换场重启应清理旧场次待确认候选');
});

await testAsync('AIReplyEngine & buildPrompt：昵称缺失时不回退 fromUserId，模型输入省略该字段', async () => {
  const noNickPrompt = buildPrompt('', '多少钱', { nickName: '' });
  const blankNickPrompt = buildPrompt('', '多少钱', { nickName: '   ' });
  equal(noNickPrompt.includes('观众昵称'), false, '空昵称不应拼入观众昵称字段');
  equal(blankNickPrompt.includes('观众昵称'), false, '空白昵称不应拼入观众昵称字段');

  const calls = [];
  const e = new AIReplyEngine({
    agent: { run: async (input) => { calls.push(input); return { sessionId: 's', status: 'finished', text: '拍一号链接' }; } },
    send: async () => ok(true),
  });
  e.setConfig({ autoSend: false, perMinute: 30 });
  e.start({ accountId: 'acc1' });

  // 1) 缺失昵称但有 fromUserId：模型输入不得包含 fromUserId，也不得出现「观众昵称」
  const g1 = await e.generate({ commentId: 'n1', commentContent: '多少钱', fromUserId: 'uid-99887766' });
  equal(g1.ok, true);
  assert(calls[0].text.includes('观众评论：多少钱'));
  equal(calls[0].text.includes('uid-99887766'), false, '模型输入不得回退到 fromUserId');
  equal(calls[0].text.includes('观众昵称'), false, '昵称缺失时模型输入应省略观众昵称字段');

  // 2) 昵称为纯空白且有 fromUserId：同样不得回退
  const g2 = await e.generate({ commentId: 'n2', commentContent: '怎么拍', fromUserName: '   ', fromUserId: 'uid-55443322' });
  equal(g2.ok, true);
  equal(calls[1].text.includes('uid-55443322'), false, '空白昵称不得回退到 fromUserId');
  equal(calls[1].text.includes('观众昵称'), false, '空白昵称应省略观众昵称字段');

  // 3) 完整 onComment 链路（缺失昵称）：模型输入省略，待确认候选回退展示「观众」而不是 userId
  await e.onComment({ commentId: 'n3', commentContent: '有现货吗', fromUserId: 'uid-77665544' }, { accountId: 'acc1' });
  equal(calls[2].text.includes('uid-77665544'), false, 'onComment 不得把 fromUserId 发给模型');
  equal(calls[2].text.includes('观众昵称'), false, 'onComment 缺失昵称时应省略观众昵称字段');
  equal(e.snapshot().pending[0].nick, '观众', '界面展示可用通用称呼，但不把 userId 当昵称');

  // 4) 有真实昵称时正常携带昵称，且不带 fromUserId
  const g4 = await e.generate({ commentId: 'n4', commentContent: '包邮吗', fromUserName: '小王', fromUserId: 'uid-112233' });
  equal(g4.ok, true);
  assert(calls[3].text.includes('观众昵称：小王'), '有昵称时应携带观众昵称');
  equal(calls[3].text.includes('uid-112233'), false, '有昵称时同样不传 fromUserId');
});

summary();
