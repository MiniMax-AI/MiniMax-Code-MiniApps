// AI 实时打磨：把镜头素材与方法论约束组装成一次完整的业务请求，交给模型执行。
// 页面不直接调用模型，所有轮次都经由这里的 Node 服务，状态落在 dataDir。

import { randomUUID } from 'node:crypto';

const RULES = [
  '1. 命题句：当【触发事件】发生时，【身份不匹配的人】必须完成【不该由他完成的责任】，而他只能依靠【过去积累的具体证据】。',
  '2. 找一个能拿在手里的东西——拿不出实物的想法会写成散文。',
  '3. 证据链：每条行为必须同时含「可被拍摄的可见动作」+「可被说出的具体台词」；答不上来有没有实物/金额/动作就删。',
  '4. 功能标签六选一：立命题/攒证据/抛笑点/翻转认知/情绪释放/物证收束；3 分钟撑死 12–14 场有效戏。',
  '5. 对白四层：信息句 → 称谓句 → 行动句 → 回声句（首尾押韵）。',
  '6. 两次时间测试：3 秒钩子测试（能不能引出一个“非问不可”的问题）+ 15 秒刺激点测试（每 15–20 秒有无新信息/情绪/笑点）。',
  '7. 道具连表：体检表 → 复查报告 → 同一份报告 → 军装。能串成链才叫紧。',
  '8. 返工六个 Pass：结构（砍 30-40%）→ 对白（出声念）→ 细节（每场一个专属实物）→ 时间轴（所有角标列表核对有无打架）→ 植入 → 结尾（物证 + 当下落点）。',
  '9. 三个验收测试：把台词换成拼音还能看懂吗？把配乐撤掉还成立吗？把主角换成别人还成立吗？'
];

const BOUNDARIES = [
  '- 刘部长、王医生、周凯及其具体对白属于影视化创作，不代表真实人物逐字原话。',
  '- 军装段落属于艺术想象：不得暗示人物现实中曾经服役，不得出现真实部队番号、单位名称、真实军衔、胸标、臂章或勋章。',
  '- 不添加未经确认的重大经历；不为了煽情擅自增加哭泣、争吵或其他人物命运。',
  '- 不使用未经授权的电视剧画面或原声；军旅画面使用原创训练场景。',
  '- 不改写已经确认的事实边界，只在表达与执行层面提建议。'
];

const OUTPUT_FORMAT = [
  '1. 一句话结论：这条镜头（或这一场）现在真正成立的是什么。',
  '2. 问题清单：逐条引用具体镜头号与原句。',
  '3. 改法清单：给出可直接替换的台词或动作文字。',
  '4. 边界检查：说明改动是否触碰创作原则与事实边界。',
  '5. 验收自检：按 3 秒钩子测试 / 15 秒刺激点测试 / 拼音测试 / 撤配乐测试 / 换主角测试给出结论。'
].join('\n');

export function describeShot(shot) {
  const lines = [];
  lines.push('【镜头】' + shot.no + '｜' + shot.tc + '｜' + shot.scene + '｜' + shot.title + '｜' + shot.framing);
  lines.push('画面：' + shot.action);
  if (shot.dialogue.length) {
    lines.push('对白：');
    for (const line of shot.dialogue) lines.push('  ' + line.role + '：' + line.text);
  } else {
    lines.push('对白：（无台词）');
  }
  lines.push('表演要求：' + shot.performance);
  lines.push('声音设计：' + shot.sound);
  lines.push('功能标签：' + shot.tag);
  lines.push('AI 画面要点：镜头 ' + shot.prompt.camera + '；光线 ' + shot.prompt.light + '；' + shot.prompt.extra + '；禁忌 ' + shot.prompt.negative);
  return lines.join('\n');
}

export function describeScene(shots) {
  return shots.map((shot) => describeShot(shot)).join('\n\n');
}

function buildPrompt(scope, payload, shots) {
  const parts = [];
  parts.push('你是短剧剧本打磨顾问，正在处理竖屏情感短片《十八岁的梦》（V6.1 正式拍摄稿）的剧本打磨任务。');
  parts.push('');
  parts.push('【任务范围】' + scope.label);
  parts.push(scope.material);
  if (payload.instruction && payload.instruction.trim()) {
    parts.push('');
    parts.push('【用户补充要求】');
    parts.push(payload.instruction.trim());
  }
  parts.push('');
  parts.push('【方法论约束（必须遵守）】');
  parts.push(RULES.join('\n'));
  parts.push('');
  parts.push('【创作边界（不可越界）】');
  parts.push(BOUNDARIES.join('\n'));
  parts.push('');
  parts.push('【允许的动作】');
  parts.push('只输出分析与改写建议文本。不要调用任何外部工具，不要读写任何文件，不要联网，不要访问其他会话。');
  parts.push('');
  parts.push('【输出格式】');
  parts.push(OUTPUT_FORMAT);
  parts.push('');
  parts.push('如果信息不足，直接指出缺口并说明你会如何假设，不要编造剧本文本。');
  return parts.join('\n');
}

export function createPolisher(context, store) {
  const calls = new Map();

  function snapshot(record) {
    return {
      id: record.id,
      scope: record.scope,
      shotId: record.shotId || null,
      title: record.title,
      instruction: record.instruction || '',
      status: record.status,
      text: record.text || '',
      error: record.error || null,
      sessionId: record.sessionId || null,
      turns: record.turns || [],
      pendingApprovals: record.pendingApprovals || [],
      pendingQuestion: record.pendingQuestion || null,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt
    };
  }

  function publish(record) {
    record.updatedAt = new Date().toISOString();
    void store.savePolish(record);
  }

  async function start(scope, payload, shots) {
    const record = {
      id: randomUUID(),
      scope: scope.key,
      shotId: payload.shotId || null,
      title: scope.label,
      instruction: payload.instruction || '',
      status: 'running',
      text: '',
      error: null,
      sessionId: null,
      turns: [],
      pendingApprovals: [],
      pendingQuestion: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    await store.savePolish(record);
    run(record, buildPrompt(scope, payload, shots), null);
    return snapshot(record);
  }

  function run(record, text, sessionId) {
    const controller = new AbortController();
    calls.set(record.id, controller);
    const onEvent = (event) => {
      if (event.type === 'turn.started') {
        record.sessionId = event.sessionId;
      } else if (event.type === 'permission.requested') {
        record.pendingApprovals = record.pendingApprovals || [];
        if (!record.pendingApprovals.some((item) => item.requestId === event.requestId)) {
          record.pendingApprovals.push({
            requestId: event.requestId,
            sessionId: event.sessionId,
            toolName: event.toolName,
            reason: event.reason,
            toolInput: event.toolInput || ''
          });
        }
      } else if (event.type === 'question.requested') {
        record.pendingQuestion = { requestId: event.requestId, mode: event.mode, request: event.request };
      }
      publish(record);
    };

    const options = { signal: controller.signal, onEvent };
    const request = sessionId ? { text, sessionId } : { text };

    void (async () => {
      try {
        const result = await context.agent.run(request, options);
        record.sessionId = result.sessionId || record.sessionId;
        record.status = result.status;
        record.text = result.text || '';
        if (result.error) record.error = { code: result.error.code, message: result.error.message };
        if (result.pendingQuestion) {
          record.pendingQuestion = { requestId: result.pendingQuestion.requestId, mode: result.pendingQuestion.mode, request: result.pendingQuestion.request };
        }
        record.turns = (record.turns || []).concat([{ role: 'agent', text: result.text || '' }]);
      } catch (error) {
        record.status = 'error';
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'APP_CALL_FAILED';
        const message = error && typeof error === 'object' && 'message' in error ? String(error.message) : '打磨请求失败。';
        record.error = { code, message };
      } finally {
        calls.delete(record.id);
        publish(record);
      }
    })();
  }

  async function followup(record, text) {
    if (!record.sessionId) throw new Error('no_session');
    record.status = 'running';
    record.turns = (record.turns || []).concat([{ role: 'user', text }]);
    publish(record);
    run(record, text, record.sessionId);
    return snapshot(record);
  }

  async function approve(record, requestId, decision) {
    await context.agent.reply({ sessionId: record.sessionId, requestId, decision });
    record.pendingApprovals = (record.pendingApprovals || []).filter((item) => item.requestId !== requestId);
    publish(record);
    return snapshot(record);
  }

  async function answer(record, requestId, answers) {
    if (!record.pendingQuestion || record.pendingQuestion.requestId !== requestId) throw new Error('no_pending_question');
    const pending = record.pendingQuestion;
    record.pendingQuestion = null;
    publish(record);
    const controller = new AbortController();
    calls.set(record.id, controller);
    const onEvent = (event) => {
      if (event.type === 'question.requested') {
        record.pendingQuestion = { requestId: event.requestId, mode: event.mode, request: event.request };
      } else if (event.type === 'permission.requested') {
        record.pendingApprovals = record.pendingApprovals || [];
        record.pendingApprovals.push({ requestId: event.requestId, sessionId: event.sessionId, toolName: event.toolName, reason: event.reason, toolInput: event.toolInput || '' });
      }
      publish(record);
    };
    void (async () => {
      try {
        const result = await context.agent.answer({ sessionId: record.sessionId, requestId, answers }, { signal: controller.signal, onEvent });
        record.status = result.status;
        record.text = result.text || record.text;
        record.turns = (record.turns || []).concat([{ role: 'agent', text: result.text || '' }]);
        if (result.error) record.error = { code: result.error.code, message: result.error.message };
      } catch (error) {
        record.status = 'error';
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'APP_CALL_FAILED';
        record.message = error && typeof error === 'object' && 'message' in error ? String(error.message) : '提交回答失败。';
        record.error = { code, message: record.message };
      } finally {
        calls.delete(record.id);
        publish(record);
      }
    })();
    return snapshot(record);
  }

  function cancel(id) {
    const controller = calls.get(id);
    if (controller) controller.abort();
  }

  function get(id) {
    const record = store.findPolish(id);
    return record ? snapshot(record) : null;
  }

  return { start, followup, approve, answer, cancel, get };
}