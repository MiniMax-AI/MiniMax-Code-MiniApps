// @ts-check
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

/** @typedef {import('./miniapp-api.js').MiniAppContext} MiniAppContext */
/** @typedef {import('./miniapp-api.js').MiniAppLifecycle} MiniAppLifecycle */

const STATE_FILE = 'group-state.json';
const STATE_SCHEMA = 1;
const MAX_MESSAGES = 300;
const MAX_CARDS = 100;
const MAX_BODY_BYTES = 1_000_000;
const MAX_USER_TEXT = 20_000;
const MAX_NAME = 24;
const MAX_ROLE = 80;
const MAX_INSTRUCTIONS = 4_000;
const TRANSCRIPT_MESSAGES = 14;
const TRANSCRIPT_CHARS = 12_000;
const PERSIST_THROTTLE_MS = 400;
/** Must stay at or below the manifest's agentConcurrency. */
const RUN_LIMIT = 4;
const DEFAULT_CHAIN_DEPTH = 3;
const DEFAULT_MAX_RUNS = 6;

const ASSETS = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/group', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/client/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/client/app.js', { file: 'app.js', type: 'text/javascript; charset=utf-8' }],
]);

/**
 * @param {MiniAppContext} context
 * @returns {Promise<MiniAppLifecycle>}
 */
export async function start(context) {
  const bootId = randomUUID();
  const clientDir = join(context.pluginRoot, 'miniapp', 'client');
  const statePath = join(context.dataDir, STATE_FILE);

  /** @type {any} */
  let state = null;
  let rev = 0;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let persistTimer = null;
  let persistChain = Promise.resolve();
  let disposed = false;

  const runtime = {
    /** @type {Map<string, any>} */
    runs: new Map(),
    /** @type {any[]} */
    queue: [],
    active: 0,
    /** @type {{ agents: any[]; error: string | null } | null} */
    agents: null,
  };

  // ---------------------------------------------------------------- helpers

  function codeOf(error) {
    if (error && typeof error === 'object' && 'code' in error) return String(/** @type {any} */ (error).code);
    return 'unknown';
  }

  function httpError(status, code) {
    const error = new Error(code);
    /** @type {any} */ (error).statusCode = status;
    /** @type {any} */ (error).code = code;
    return error;
  }

  function truncate(text, max) {
    const value = String(text ?? '');
    return value.length > max ? `${value.slice(0, max)}…` : value;
  }

  function bump() {
    rev += 1;
    schedulePersist();
  }

  function schedulePersist() {
    if (disposed || persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      void persistNow();
    }, PERSIST_THROTTLE_MS);
  }

  function persistNow() {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (!state) return persistChain;
    const payload = JSON.stringify({
      schema: STATE_SCHEMA,
      group: state.group,
      members: state.members,
      messages: state.messages,
      approvals: state.approvals,
      questions: state.questions,
      settings: state.settings,
    });
    persistChain = persistChain
      .then(async () => {
        await mkdir(context.dataDir, { recursive: true });
        const temp = `${statePath}.tmp-${randomUUID()}`;
        await writeFile(temp, payload, 'utf8');
        await rename(temp, statePath);
      })
      .catch((error) => {
        context.logger.error('miniapp.persist.failed', { code: codeOf(error) });
      });
    return persistChain;
  }

  // ------------------------------------------------------------- state load

  function normalize(raw) {
    const members = Array.isArray(raw?.members) ? raw.members : [];
    const messages = Array.isArray(raw?.messages) ? raw.messages : [];
    return {
      group: {
        name: typeof raw?.group?.name === 'string' && raw.group.name ? raw.group.name : '工作群',
        topic: typeof raw?.group?.topic === 'string' ? raw.group.topic : '',
      },
      members: members
        .filter((member) => member && typeof member.id === 'string' && typeof member.name === 'string')
        .map((member) => ({
          id: member.id,
          name: member.name,
          kind: member.kind === 'agent' ? 'agent' : 'role',
          agentName: typeof member.agentName === 'string' ? member.agentName : null,
          agentDisplayName: typeof member.agentDisplayName === 'string' ? member.agentDisplayName : null,
          role: typeof member.role === 'string' ? member.role : '',
          instructions: typeof member.instructions === 'string' ? member.instructions : '',
          coordinator: member.coordinator === true,
          sessionId: typeof member.sessionId === 'string' ? member.sessionId : null,
          createdAt: Number(member.createdAt) || Date.now(),
        })),
      messages: messages
        .filter((message) => message && typeof message.id === 'string')
        .map((message) => ({
          id: message.id,
          author: message.author === 'user' || message.author === 'system' ? message.author : 'member',
          memberId: typeof message.memberId === 'string' ? message.memberId : null,
          name: typeof message.name === 'string' ? message.name : '',
          text: typeof message.text === 'string' ? message.text : '',
          streaming: '',
          mentions: Array.isArray(message.mentions) ? message.mentions.map(String) : [],
          activity: Array.isArray(message.activity) ? message.activity : [],
          status: typeof message.status === 'string' ? message.status : 'done',
          error: typeof message.error === 'string' ? message.error : null,
          originId: typeof message.originId === 'string' ? message.originId : null,
          depth: Number(message.depth) || 0,
          trigger: typeof message.trigger === 'string' ? message.trigger : 'user',
          triggerName: typeof message.triggerName === 'string' ? message.triggerName : null,
          chained: Array.isArray(message.chained) ? message.chained.map(String) : [],
          runs: Number(message.runs) || 0,
          sessionId: typeof message.sessionId === 'string' ? message.sessionId : null,
          queued: 0,
          retry:
            message.retry && typeof message.retry === 'object' && typeof message.retry.memberId === 'string'
              ? {
                  memberId: message.retry.memberId,
                  originId: typeof message.retry.originId === 'string' ? message.retry.originId : null,
                  depth: Number(message.retry.depth) || 0,
                  trigger: typeof message.retry.trigger === 'string' ? message.retry.trigger : 'user',
                  triggerName: typeof message.retry.triggerName === 'string' ? message.retry.triggerName : null,
                }
              : null,
          createdAt: Number(message.createdAt) || Date.now(),
        })),
      approvals: Array.isArray(raw?.approvals) ? raw.approvals : [],
      questions: Array.isArray(raw?.questions) ? raw.questions : [],
      settings: {
        chainDepth: Number(raw?.settings?.chainDepth) || DEFAULT_CHAIN_DEPTH,
        maxRuns: Number(raw?.settings?.maxRuns) || DEFAULT_MAX_RUNS,
      },
    };
  }

  function recoverInterrupted() {
    for (const message of state.messages) {
      if (message.status === 'streaming' || message.status === 'waiting') {
        message.status = 'interrupted';
        message.streaming = '';
      }
    }
    for (const card of state.approvals) {
      if (card.status === 'pending') card.status = 'stale';
    }
    for (const card of state.questions) {
      if (card.status === 'pending') card.status = 'stale';
    }
  }

  async function listAgents() {
    if (!context.agent || typeof context.agent.agents !== 'function') {
      return { agents: [], error: 'unavailable' };
    }
    try {
      const result = await context.agent.agents();
      const agents = Array.isArray(result?.agents) ? result.agents : [];
      return {
        agents: agents.map((agent) => ({
          name: String(agent.name),
          displayName: String(agent.displayName || agent.name),
          primary: agent.primary === true,
        })),
        error: null,
      };
    } catch (error) {
      return { agents: [], error: codeOf(error) };
    }
  }

  async function seedState() {
    const { agents } = await listAgents();
    const byName = new Map(agents.map((agent) => [agent.name, agent]));
    const primary = agents.find((agent) => agent.primary) || agents[0] || null;
    const presets = [
      {
        name: '协调者',
        agentName: primary?.name ?? null,
        role: '理解目标、拆解任务、点名成员、汇总结论',
        instructions:
          '你是群里的协调者。收到消息后先判断目标，再决定自己回答还是点名其他成员（用 @成员名）。每次只推进一轮，不要代替别人发言，也不要替用户做决定。',
      },
      {
        name: '调研',
        agentName: 'explore',
        role: '只读调研：定位代码与资料，给出证据和结论',
        instructions:
          '你是调研成员。只做只读调查：定位文件、代码和资料，给出具体证据位置与结论。不修改任何文件。',
      },
      {
        name: '执行',
        agentName: 'worker',
        role: '按群里约定的范围完成具体改动或产出',
        instructions:
          '你是执行成员。按群里约定的范围完成具体改动或产出，说明改了哪些文件、验证了什么。范围不清时先说明你的假设。',
      },
      {
        name: '评审',
        agentName: 'verifier',
        role: '独立核对成果，给出通过或不通过及证据',
        instructions:
          '你是评审成员。独立核对成果是否满足要求，给出通过或不通过的结论和具体证据，不修改被评审的成果。',
      },
    ];
    const members = presets.map((preset, index) => {
      const agent = preset.agentName ? byName.get(preset.agentName) : null;
      return {
        id: randomUUID(),
        name: preset.name,
        kind: agent ? 'agent' : 'role',
        agentName: agent ? agent.name : null,
        agentDisplayName: agent ? agent.displayName : null,
        role: preset.role,
        instructions: preset.instructions,
        coordinator: index === 0,
        sessionId: null,
        createdAt: Date.now() + index,
      };
    });
    return {
      group: { name: '工作群', topic: '' },
      members,
      messages: [],
      approvals: [],
      questions: [],
      settings: { chainDepth: DEFAULT_CHAIN_DEPTH, maxRuns: DEFAULT_MAX_RUNS },
    };
  }

  async function ensureState() {
    if (state) return state;
    let loaded = null;
    try {
      loaded = JSON.parse(await readFile(statePath, 'utf8'));
    } catch {
      loaded = null;
    }
    if (loaded && typeof loaded === 'object' && Array.isArray(loaded.members)) {
      state = normalize(loaded);
      recoverInterrupted();
      rev += 1;
      await persistNow();
    } else {
      state = await seedState();
      rev += 1;
      await persistNow();
    }
    return state;
  }

  // -------------------------------------------------------------- members

  function findMember(id) {
    return state.members.find((member) => member.id === id) || null;
  }

  function memberName(id) {
    return findMember(id)?.name ?? '已移除成员';
  }

  function pickCoordinator() {
    return state.members.find((member) => member.coordinator) || state.members[0] || null;
  }

  function parseMentionNames(text) {
    const names = [];
    const pattern = /@([^\s@，。,.!?！？:：;；()（）[\]"'“”]{1,24})/g;
    let match = pattern.exec(text);
    while (match) {
      names.push(match[1]);
      match = pattern.exec(text);
    }
    return names;
  }

  function resolveMentions(text, explicitIds) {
    const resolved = [];
    const push = (id) => {
      if (id && !resolved.includes(id)) resolved.push(id);
    };
    for (const name of parseMentionNames(text)) {
      const lowered = name.toLowerCase();
      if (lowered === 'all' || name === '所有人' || name === '全体') {
        for (const member of state.members) push(member.id);
        continue;
      }
      const member = state.members.find(
        (candidate) =>
          candidate.name.toLowerCase() === lowered ||
          (candidate.agentDisplayName && candidate.agentDisplayName.toLowerCase() === lowered),
      );
      if (member) push(member.id);
    }
    for (const id of Array.isArray(explicitIds) ? explicitIds : []) {
      if (findMember(String(id))) push(String(id));
    }
    return resolved;
  }

  function sanitizeMemberInput(body, existing) {
    const out = {};
    const has = (key) => body[key] !== undefined;
    if (has('name') || !existing) {
      const name = String(body.name ?? '').trim();
      if (!name || name.length > MAX_NAME || name.includes('@')) throw httpError(400, 'invalid_name');
      const clash = state.members.some(
        (member) => member.name.toLowerCase() === name.toLowerCase() && member.id !== existing?.id,
      );
      if (clash) throw httpError(409, 'name_taken');
      out.name = name;
    }
    if (has('kind') || !existing) {
      const kind = body.kind === 'agent' ? 'agent' : 'role';
      out.kind = kind;
    }
    if (has('agentName') || !existing) {
      const agentName = typeof body.agentName === 'string' && body.agentName.trim() ? body.agentName.trim() : null;
      out.agentName = agentName;
      out.agentDisplayName =
        typeof body.agentDisplayName === 'string' && body.agentDisplayName.trim()
          ? body.agentDisplayName.trim().slice(0, 60)
          : null;
    }
    if (has('role') || !existing) {
      out.role = String(body.role ?? '').trim().slice(0, MAX_ROLE);
    }
    if (has('instructions') || !existing) {
      out.instructions = String(body.instructions ?? '').trim().slice(0, MAX_INSTRUCTIONS);
    }
    if (has('coordinator')) {
      out.coordinator = body.coordinator === true;
    }
    return out;
  }

  function validateMember(member) {
    if (member.kind === 'agent' && !member.agentName) throw httpError(400, 'agent_required');
    if (member.kind === 'role' && !member.instructions) throw httpError(400, 'instructions_required');
  }

  function applyCoordinator(member, coordinator) {
    if (!coordinator) return;
    for (const other of state.members) other.coordinator = other.id === member.id;
  }

  // ----------------------------------------------------------------- turns

  function trimMessages() {
    if (state.messages.length > MAX_MESSAGES) {
      state.messages.splice(0, state.messages.length - MAX_MESSAGES);
    }
    if (state.approvals.length > MAX_CARDS) state.approvals.splice(0, state.approvals.length - MAX_CARDS);
    if (state.questions.length > MAX_CARDS) state.questions.splice(0, state.questions.length - MAX_CARDS);
  }

  function enqueue(item) {
    const origin = state.messages.find((message) => message.id === item.originId);
    if (origin) {
      if (!item.force && (origin.runs || 0) >= state.settings.maxRuns) return false;
      origin.runs = (origin.runs || 0) + 1;
    }
    runtime.queue.push({ id: randomUUID(), ...item });
    return true;
  }

  function pump() {
    while (!disposed && runtime.queue.length > 0 && runtime.active < RUN_LIMIT) {
      const item = runtime.queue.shift();
      runtime.active += 1;
      void runTurn(item)
        .catch((error) => {
          context.logger.error('miniapp.turn.failed', { code: codeOf(error) });
        })
        .finally(() => {
          runtime.active -= 1;
          pump();
        });
    }
  }

  function buildPrompt(member, item, message) {
    const roster = state.members
      .map((other) => {
        const tag = other.kind === 'agent' && other.agentDisplayName ? `（${other.agentDisplayName}）` : '';
        const self = other.id === member.id ? ' ← 你' : '';
        return `- ${other.name}${tag}：${other.role || '群成员'}${self}`;
      })
      .join('\n');

    const history = state.messages
      .filter((entry) => entry.id !== message.id && entry.status !== 'streaming')
      .slice(-TRANSCRIPT_MESSAGES)
      .map((entry) => `[${entry.author === 'user' ? '用户' : entry.name}] ${truncate(entry.text, 800)}`)
      .join('\n');
    const transcript = truncate(history, TRANSCRIPT_CHARS);

    const latest = state.messages.find((entry) => entry.id === item.originId);
    const latestText = latest ? truncate(latest.text, 4000) : '';
    const trigger =
      item.trigger === 'chain'
        ? `成员「${item.triggerName || '其他成员'}」在回复里点名了你`
        : item.trigger === 'answer'
          ? '你刚才向用户提了问题，用户已经回答'
          : '用户在群里点名了你';

    const identity =
      member.kind === 'role'
        ? `你的身份：${member.name}。职责：${member.role || '群成员'}。\n${member.instructions}\n`
        : `你的身份：${member.name}。职责：${member.role || '群成员'}。\n${
            member.instructions ? `补充要求：${member.instructions}\n` : ''
          }`;

    return [
      '你正在一个工作群里和用户以及其他成员协作。',
      '',
      identity,
      '群成员：',
      roster,
      '',
      '群内最近的对话：',
      transcript || '（还没有历史消息）',
      '',
      `现在：${trigger}。请针对下面这条消息给出你在群里的回复。`,
      '---',
      latestText || '（见上方对话）',
      '---',
      '',
      '回复要求：',
      '1. 只输出你在群里要说的正文，不要写“好的”“收到”这类开场，也不要复述成员名单。',
      '2. 需要其他成员接手时，在回复里用 @成员名 点名，并说明要他做什么；不需要就只回答自己的部分。',
      '3. 不要代替其他成员发言，也不要替用户做决定。',
      '4. 需要调用工具才能回答时按需调用；工具审批由群里的用户决定。',
    ].join('\n');
  }

  function describeFailure(code, error) {
    switch (code) {
      case 'NOT_PERMITTED':
        return '此 Mini App 的 Agent 运行权限已关闭，请在插件详情里重新打开 session.run。';
      case 'BUSY': {
        const reason = /** @type {any} */ (error)?.reason;
        if (reason === 'rate_limited') return '已到每分钟启动上限，稍后点重试。';
        if (reason === 'queue_full') return '等待队列已满，稍后点重试。';
        return '该成员会话正忙（可能在侧栏聊天中），稍后点重试。';
      }
      case 'SESSION_NOT_FOUND':
        return '该成员会话已不存在，请重置该成员会话后重试。';
      case 'AGENT_OUTCOME_UNKNOWN':
        return '这一轮的结果无法确认（可能已经运行），请先在会话中查看再决定是否重试。';
      case 'REQUEST_CANCELLED':
        return '已取消。';
      case 'AGENT_UNAVAILABLE':
        return 'Agent 暂时不可用，稍后重试。';
      case 'INVALID_ARGUMENTS':
        return '请求未被接受，请检查成员绑定的 Agent 是否仍然存在。';
      default:
        return `运行失败（${code}）。`;
    }
  }

  function handleEvent(run, member, message, event) {
    if (!event || typeof event.type !== 'string') return;
    switch (event.type) {
      case 'run.queued':
        message.queued = Number(event.position) || 1;
        bump();
        break;
      case 'turn.started':
        run.rootSessionId = event.sessionId;
        member.sessionId = event.sessionId;
        message.sessionId = event.sessionId;
        message.queued = 0;
        bump();
        break;
      case 'text.delta':
        message.streaming = `${message.streaming || ''}${event.text ?? ''}`;
        bump();
        break;
      case 'message.committed': {
        const text = String(event.text ?? '');
        if (text) {
          message.text = message.text ? `${message.text}\n\n${text}` : text;
          run.lastCommitted = text;
        }
        message.streaming = '';
        bump();
        break;
      }
      case 'tool.started':
        message.activity.push({ name: String(event.name ?? 'tool'), ok: null });
        bump();
        break;
      case 'tool.finished': {
        for (let index = message.activity.length - 1; index >= 0; index -= 1) {
          const entry = message.activity[index];
          if (entry.name === String(event.name ?? '') && entry.ok === null) {
            entry.ok = event.ok !== false;
            break;
          }
        }
        bump();
        break;
      }
      case 'permission.requested':
        createApproval(run, member, message, event);
        break;
      case 'question.requested':
        createQuestion(run, member, message, {
          sessionId: event.sessionId,
          requestId: event.requestId,
          mode: event.mode,
          request: event.request,
        });
        break;
      default:
        break;
    }
  }

  function createApproval(run, member, message, event) {
    const card = {
      id: randomUUID(),
      runId: run.id,
      messageId: message.id,
      memberId: member.id,
      memberName: member.name,
      sessionId: String(event.sessionId ?? run.rootSessionId ?? ''),
      requestId: String(event.requestId ?? ''),
      toolName: String(event.toolName ?? '工具'),
      reason: truncate(event.reason ?? '', 600),
      toolInput: typeof event.toolInput === 'string' ? truncate(event.toolInput, 2000) : '',
      status: 'pending',
      createdAt: Date.now(),
    };
    state.approvals.push(card);
    trimMessages();
    run.pendingApprovals.add(card.id);
    bump();
  }

  function createQuestion(run, member, message, source) {
    if (!source.request) return;
    const card = {
      id: randomUUID(),
      runId: run.id,
      messageId: message.id,
      memberId: member.id,
      memberName: member.name,
      sessionId: String(source.sessionId ?? run.rootSessionId ?? ''),
      requestId: String(source.requestId ?? ''),
      mode: String(source.mode ?? 'questionnaire'),
      request: source.request,
      status: 'pending',
      createdAt: Date.now(),
    };
    state.questions.push(card);
    trimMessages();
    run.pendingQuestions.add(card.id);
    bump();
  }

  function createMemberMessage(member, item) {
    const message = {
      id: randomUUID(),
      author: 'member',
      memberId: member.id,
      name: member.name,
      text: '',
      streaming: '',
      mentions: [],
      activity: [],
      status: 'streaming',
      error: null,
      originId: item.originId ?? null,
      depth: Number(item.depth) || 0,
      trigger: item.trigger ?? 'user',
      triggerName: item.triggerName ?? null,
      chained: [],
      runs: 0,
      sessionId: member.sessionId ?? null,
      queued: 0,
      createdAt: Date.now(),
    };
    state.messages.push(message);
    trimMessages();
    bump();
    return message;
  }

  function scheduleChain(member, message, item) {
    if (!message.text || item.trigger === 'answer') return;
    if ((item.depth || 0) >= state.settings.chainDepth) return;
    const targets = resolveMentions(message.text, []).filter((id) => id !== member.id);
    for (const id of targets) {
      const queued = enqueue({
        memberId: id,
        originId: item.originId,
        depth: (item.depth || 0) + 1,
        trigger: 'chain',
        triggerName: member.name,
      });
      if (queued) message.chained.push(memberName(id));
    }
    if (message.chained.length) bump();
  }

  function settleRun(run, member, message, result, item) {
    if (result?.sessionId) {
      member.sessionId = result.sessionId;
      message.sessionId = result.sessionId;
    }
    const finalText = String(result?.text ?? '').trim();
    if (finalText && finalText !== String(run.lastCommitted ?? '').trim()) {
      message.text = message.text ? `${message.text}\n\n${finalText}` : finalText;
    }
    message.streaming = '';
    message.queued = 0;
    if (result?.pendingQuestion?.request) {
      createQuestion(run, member, message, {
        sessionId: result.sessionId,
        requestId: result.pendingQuestion.requestId,
        mode: result.pendingQuestion.mode,
        request: result.pendingQuestion.request,
      });
      message.status = 'waiting';
    } else if (result?.status === 'finished') {
      message.status = 'done';
    } else if (result?.status === 'aborted') {
      message.status = 'aborted';
    } else {
      message.status = 'error';
      message.error = describeFailure(String(result?.error?.code ?? 'error'), null);
    }
    bump();
    if (message.status === 'done') scheduleChain(member, message, item);
  }

  function failRun(run, member, message, error, item) {
    message.streaming = '';
    message.queued = 0;
    message.status = 'error';
    message.error = describeFailure(codeOf(error), error);
    message.retry = {
      memberId: member.id,
      originId: item.originId ?? null,
      depth: Number(item.depth) || 0,
      trigger: item.trigger ?? 'user',
      triggerName: item.triggerName ?? null,
    };
    bump();
  }

  async function runTurn(item) {
    await ensureState();
    const member = findMember(item.memberId);
    if (!member) return;
    const message = createMemberMessage(member, item);
    const run = {
      id: randomUUID(),
      memberId: member.id,
      messageId: message.id,
      controller: new AbortController(),
      pendingApprovals: new Set(),
      pendingQuestions: new Set(),
      settled: false,
      lastCommitted: '',
      rootSessionId: member.sessionId ?? null,
      item,
      /** @type {(() => void) | null} */
      resolveDone: null,
      done: Promise.resolve(),
    };
    run.done = new Promise((resolve) => {
      run.resolveDone = resolve;
    });
    runtime.runs.set(run.id, run);

    const onEvent = (event) => {
      try {
        handleEvent(run, member, message, event);
      } catch (error) {
        context.logger.error('miniapp.event.failed', { code: codeOf(error), type: String(event?.type ?? '') });
      }
    };

    const prompt = buildPrompt(member, item, message);
    try {
      if (!context.agent || typeof context.agent.run !== 'function') {
        throw Object.assign(new Error('agent_unavailable'), { code: 'NOT_PERMITTED' });
      }
      /** @type {any} */
      const request = { text: prompt };
      if (member.sessionId) {
        request.sessionId = member.sessionId;
        request.whenBusy = 'queue';
      } else if (member.kind === 'agent' && member.agentName) {
        request.agent = member.agentName;
      }
      let result;
      try {
        result = await context.agent.run(request, { signal: run.controller.signal, onEvent });
      } catch (error) {
        if (codeOf(error) !== 'SESSION_NOT_FOUND' || !member.sessionId) throw error;
        member.sessionId = null;
        message.sessionId = null;
        bump();
        /** @type {any} */
        const retry = { text: prompt };
        if (member.kind === 'agent' && member.agentName) retry.agent = member.agentName;
        result = await context.agent.run(retry, { signal: run.controller.signal, onEvent });
      }
      settleRun(run, member, message, result, item);
    } catch (error) {
      failRun(run, member, message, error, item);
    } finally {
      run.settled = true;
      runtime.runs.delete(run.id);
      run.resolveDone?.();
      await persistNow();
    }
  }

  async function runAnswer(card, answers) {
    await ensureState();
    const member = findMember(card.memberId);
    if (!member) throw httpError(404, 'member_not_found');
    const waiting = runtime.runs.get(card.runId);
    if (waiting) await waiting.done;

    const item = { originId: card.messageId, depth: state.settings.chainDepth, trigger: 'answer' };
    const message = createMemberMessage(member, item);
    const run = {
      id: randomUUID(),
      memberId: member.id,
      messageId: message.id,
      controller: new AbortController(),
      pendingApprovals: new Set(),
      pendingQuestions: new Set(),
      settled: false,
      lastCommitted: '',
      rootSessionId: card.sessionId,
      item,
      resolveDone: null,
      done: Promise.resolve(),
    };
    run.done = new Promise((resolve) => {
      run.resolveDone = resolve;
    });
    runtime.runs.set(run.id, run);
    const onEvent = (event) => {
      try {
        handleEvent(run, member, message, event);
      } catch (error) {
        context.logger.error('miniapp.event.failed', { code: codeOf(error), type: String(event?.type ?? '') });
      }
    };
    try {
      const result = await context.agent.answer(
        { sessionId: card.sessionId, requestId: card.requestId, answers },
        { signal: run.controller.signal, onEvent },
      );
      settleRun(run, member, message, result, item);
    } catch (error) {
      failRun(run, member, message, error, item);
    } finally {
      run.settled = true;
      runtime.runs.delete(run.id);
      run.resolveDone?.();
      await persistNow();
    }
  }

  function cancelMember(memberId) {
    let cancelled = 0;
    for (const run of runtime.runs.values()) {
      if (run.memberId === memberId && !run.settled) {
        run.controller.abort();
        cancelled += 1;
      }
    }
    const before = runtime.queue.length;
    runtime.queue = runtime.queue.filter((item) => item.memberId !== memberId);
    for (const card of state.approvals) {
      if (card.memberId === memberId && card.status === 'pending') card.status = 'cancelled';
    }
    for (const card of state.questions) {
      if (card.memberId === memberId && card.status === 'pending') card.status = 'cancelled';
    }
    bump();
    return { cancelled, dequeued: before - runtime.queue.length };
  }

  function stopAll() {
    for (const run of runtime.runs.values()) {
      if (!run.settled) run.controller.abort();
    }
    const dequeued = runtime.queue.length;
    runtime.queue = [];
    for (const card of state.approvals) {
      if (card.status === 'pending') card.status = 'cancelled';
    }
    for (const card of state.questions) {
      if (card.status === 'pending') card.status = 'cancelled';
    }
    bump();
    return { dequeued };
  }

  // ------------------------------------------------------------- snapshot

  function memberStatus(memberId) {
    for (const run of runtime.runs.values()) {
      if (run.memberId === memberId && !run.settled) return 'running';
    }
    if (state.approvals.some((card) => card.memberId === memberId && card.status === 'pending')) return 'waiting';
    if (state.questions.some((card) => card.memberId === memberId && card.status === 'pending')) return 'waiting';
    return 'idle';
  }

  function snapshot() {
    return {
      group: state.group,
      members: state.members.map((member) => ({ ...member, status: memberStatus(member.id) })),
      messages: state.messages,
      approvals: state.approvals,
      questions: state.questions,
      settings: state.settings,
      runtime: {
        queue: runtime.queue.length,
        active: runtime.active,
        agentAvailable: Boolean(context.agent && typeof context.agent.run === 'function'),
        agentsError: runtime.agents?.error ?? null,
      },
    };
  }

  // --------------------------------------------------------------- routes

  async function readJsonBody(request) {
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) throw httpError(413, 'body_too_large');
      chunks.push(chunk);
    }
    if (!chunks.length) return {};
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      throw httpError(400, 'invalid_json');
    }
  }

  function sendJson(response, status, payload) {
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(JSON.stringify(payload));
  }

  /** @type {Map<string, Buffer>} */
  const assetCache = new Map();
  async function readAsset(file) {
    const cached = assetCache.get(file);
    if (cached) return cached;
    const buffer = await readFile(join(clientDir, file));
    assetCache.set(file, buffer);
    return buffer;
  }

  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const path = url.pathname;
    const method = request.method ?? 'GET';

    const asset = ASSETS.get(path);
    if (asset && method === 'GET') {
      const body = await readAsset(asset.file);
      response.writeHead(200, { 'content-type': asset.type, 'cache-control': 'no-store' });
      response.end(body);
      return;
    }

    if (path === '/api/state' && method === 'GET') {
      await ensureState();
      const since = Number(url.searchParams.get('since') ?? -1);
      const sinceBoot = url.searchParams.get('boot') ?? '';
      if (sinceBoot === bootId && since === rev) {
        sendJson(response, 200, { unchanged: true, bootId, rev });
        return;
      }
      sendJson(response, 200, { bootId, rev, state: snapshot() });
      return;
    }

    if (path === '/api/agents' && method === 'GET') {
      const result = await listAgents();
      runtime.agents = result;
      sendJson(response, 200, result);
      return;
    }

    if (path === '/api/group' && method === 'POST') {
      await ensureState();
      const body = await readJsonBody(request);
      if (typeof body.name === 'string') {
        const name = body.name.trim().slice(0, 40);
        if (!name) throw httpError(400, 'invalid_group_name');
        state.group.name = name;
      }
      if (typeof body.topic === 'string') state.group.topic = body.topic.trim().slice(0, 200);
      bump();
      await persistNow();
      sendJson(response, 200, { ok: true, group: state.group });
      return;
    }

    if (path === '/api/members' && method === 'POST') {
      await ensureState();
      const body = await readJsonBody(request);
      const input = sanitizeMemberInput(body, null);
      const member = {
        id: randomUUID(),
        name: input.name,
        kind: input.kind,
        agentName: input.agentName ?? null,
        agentDisplayName: input.agentDisplayName ?? null,
        role: input.role ?? '',
        instructions: input.instructions ?? '',
        coordinator: input.coordinator === true,
        sessionId: null,
        createdAt: Date.now(),
      };
      validateMember(member);
      state.members.push(member);
      applyCoordinator(member, member.coordinator);
      bump();
      await persistNow();
      sendJson(response, 200, { ok: true, member });
      return;
    }

    const memberMatch = /^\/api\/members\/([^/]+)(?:\/([a-z]+))?$/.exec(path);
    if (memberMatch) {
      await ensureState();
      const member = findMember(decodeURIComponent(memberMatch[1]));
      if (!member) throw httpError(404, 'member_not_found');
      const action = memberMatch[2];

      if (!action && method === 'PATCH') {
        const body = await readJsonBody(request);
        const input = sanitizeMemberInput(body, member);
        const before = { kind: member.kind, agentName: member.agentName };
        Object.assign(member, input);
        validateMember(member);
        if (before.kind !== member.kind || before.agentName !== member.agentName) member.sessionId = null;
        applyCoordinator(member, member.coordinator === true);
        bump();
        await persistNow();
        sendJson(response, 200, { ok: true, member });
        return;
      }

      if (!action && method === 'DELETE') {
        const result = cancelMember(member.id);
        state.members = state.members.filter((entry) => entry.id !== member.id);
        if (!state.members.some((entry) => entry.coordinator) && state.members[0]) {
          state.members[0].coordinator = true;
        }
        bump();
        await persistNow();
        sendJson(response, 200, { ok: true, ...result });
        return;
      }

      if (action === 'cancel' && method === 'POST') {
        const result = cancelMember(member.id);
        await persistNow();
        sendJson(response, 200, { ok: true, ...result });
        return;
      }

      if (action === 'reset' && method === 'POST') {
        cancelMember(member.id);
        member.sessionId = null;
        bump();
        await persistNow();
        sendJson(response, 200, { ok: true, member });
        return;
      }

      throw httpError(405, 'method_not_allowed');
    }

    if (path === '/api/messages' && method === 'POST') {
      await ensureState();
      const body = await readJsonBody(request);
      const text = String(body.text ?? '').trim();
      if (!text) throw httpError(400, 'empty_message');
      if (text.length > MAX_USER_TEXT) throw httpError(400, 'text_too_long');
      const targets = resolveMentions(text, body.mentions);
      const message = {
        id: randomUUID(),
        author: 'user',
        memberId: null,
        name: '我',
        text,
        streaming: '',
        mentions: targets.map((id) => memberName(id)),
        activity: [],
        status: 'done',
        error: null,
        originId: null,
        depth: 0,
        trigger: 'user',
        triggerName: null,
        chained: [],
        runs: 0,
        sessionId: null,
        createdAt: Date.now(),
      };
      state.messages.push(message);
      trimMessages();
      const effective = targets.length ? targets : [pickCoordinator()?.id].filter(Boolean);
      let enqueued = 0;
      for (const id of effective) {
        if (enqueue({ memberId: id, originId: message.id, depth: 0, trigger: 'user' })) enqueued += 1;
      }
      bump();
      await persistNow();
      pump();
      sendJson(response, 200, { ok: true, message, enqueued });
      return;
    }

    if (path === '/api/retry' && method === 'POST') {
      await ensureState();
      const body = await readJsonBody(request);
      const message = state.messages.find((entry) => entry.id === String(body.messageId ?? ''));
      if (!message || !message.retry) throw httpError(404, 'retry_not_available');
      const retry = message.retry;
      message.retry = null;
      message.status = 'superseded';
      const queued = enqueue({
        memberId: retry.memberId,
        originId: retry.originId,
        depth: retry.depth,
        trigger: retry.trigger,
        triggerName: retry.triggerName,
        force: true,
      });
      bump();
      await persistNow();
      pump();
      sendJson(response, 200, { ok: true, queued });
      return;
    }

    const approvalMatch = /^\/api\/approvals\/([^/]+)$/.exec(path);
    if (approvalMatch && method === 'POST') {
      await ensureState();
      const body = await readJsonBody(request);
      const decision = body.decision === 'allowOnce' ? 'allowOnce' : body.decision === 'deny' ? 'deny' : null;
      if (!decision) throw httpError(400, 'invalid_decision');
      const card = state.approvals.find((entry) => entry.id === decodeURIComponent(approvalMatch[1]));
      if (!card) throw httpError(404, 'approval_not_found');
      if (card.status !== 'pending') throw httpError(409, 'already_settled');
      try {
        await context.agent.reply({ sessionId: card.sessionId, requestId: card.requestId, decision });
        card.status = decision === 'allowOnce' ? 'allowed' : 'denied';
      } catch (error) {
        card.status = codeOf(error) === 'REQUEST_NOT_FOUND' ? 'stale' : 'pending';
        if (card.status === 'pending') {
          bump();
          sendJson(response, 502, { error: 'reply_failed', code: codeOf(error) });
          return;
        }
      }
      card.decidedAt = Date.now();
      bump();
      await persistNow();
      sendJson(response, 200, { ok: true, approval: card });
      return;
    }

    const questionMatch = /^\/api\/questions\/([^/]+)$/.exec(path);
    if (questionMatch && method === 'POST') {
      await ensureState();
      const body = await readJsonBody(request);
      const card = state.questions.find((entry) => entry.id === decodeURIComponent(questionMatch[1]));
      if (!card) throw httpError(404, 'question_not_found');
      if (card.status !== 'pending') throw httpError(409, 'already_settled');
      const answers = Array.isArray(body.answers) ? body.answers : null;
      if (!answers) throw httpError(400, 'invalid_answers');
      const normalized = answers.map((answer) => ({
        stepId: String(answer?.stepId ?? ''),
        selectedOptionIds: Array.isArray(answer?.selectedOptionIds) ? answer.selectedOptionIds.map(String) : [],
        selectedOther: answer?.selectedOther === true,
        ...(typeof answer?.otherText === 'string' ? { otherText: answer.otherText.slice(0, 4000) } : {}),
        ...(answer?.skipped === true ? { skipped: true } : {}),
      }));
      card.status = 'answered';
      card.answeredAt = Date.now();
      bump();
      await persistNow();
      void runAnswer(card, normalized).catch((error) => {
        context.logger.error('miniapp.answer.failed', { code: codeOf(error) });
      });
      sendJson(response, 200, { ok: true, question: card });
      return;
    }

    if (path === '/api/stop' && method === 'POST') {
      await ensureState();
      const result = stopAll();
      await persistNow();
      sendJson(response, 200, { ok: true, ...result });
      return;
    }

    if (path === '/api/clear' && method === 'POST') {
      await ensureState();
      stopAll();
      state.messages = [];
      state.approvals = [];
      state.questions = [];
      for (const member of state.members) member.sessionId = null;
      bump();
      await persistNow();
      sendJson(response, 200, { ok: true });
      return;
    }

    sendJson(response, 404, { error: 'not_found' });
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch((error) => {
      const status = Number(/** @type {any} */ (error)?.statusCode) || 500;
      const code = codeOf(error);
      context.logger.error('miniapp.request.failed', { code, status });
      if (response.headersSent) {
        response.end();
        return;
      }
      sendJson(response, status, { error: code });
    });
  });

  await new Promise((resolve, reject) => {
    const onError = (/** @type {unknown} */ error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve(undefined);
    });
  });
  context.logger.info('miniapp.runtime.listening', { surface: '/group' });

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    for (const run of runtime.runs.values()) {
      if (!run.settled) run.controller.abort();
    }
    runtime.queue = [];
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    const flushed = Promise.race([
      persistNow(),
      new Promise((resolve) => setTimeout(resolve, 500)),
    ]);
    server.closeAllConnections?.();
    disposal = flushed.then(
      () =>
        new Promise((resolve) => {
          server.close(() => resolve(undefined));
        }),
    );
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
