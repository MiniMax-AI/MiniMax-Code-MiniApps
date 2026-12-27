import { readFile, writeFile, mkdir, rename, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';

/**
 * 多 Agent 群聊室 · Node 运行时
 *
 * 房间状态持久化在 context.dataDir；所有写操作先落盘再返回。
 * Agent 调用只发生在 HTTP 请求处理链路里，不在 start(context) 内。
 */

const ROLES = [
  { id: 'moderator', label: '主持人', color: '#0094fc', agentName: '', brief: '主持讨论、裁决分歧、判断目标是否达成，并在收敛时给出最终结论。' },
  { id: 'planner', label: '规划者', color: '#7c5cff', agentName: 'explore', brief: '把目标拆成可执行的子任务，并明确分配给谁。' },
  { id: 'builder', label: '执行者', color: '#04b54b', agentName: 'worker', brief: '真正动手完成任务：写代码、查资料、产出可验证的结果。' },
  { id: 'reviewer', label: '审查者', color: '#f56811', agentName: 'verifier', brief: '检查产出是否有漏洞、缺项或站不住脚的地方，并指出要补什么。' }
];

const MAX_ROUNDS = 2;
const MAX_TURNS = 10;
const TURN_TIMEOUT_MS = 90_000;

function nowIso() { return new Date().toISOString(); }
function id(prefix) { return prefix + '_' + Math.random().toString(36).slice(2, 10); }

function readJson(request, fallback) {
  return new Promise((resolve) => {
    let raw = '';
    request.on('data', (chunk) => { raw += chunk; if (raw.length > 1_000_000) request.destroy(); });
    request.on('end', () => {
      if (!raw) return resolve(fallback);
      try { resolve(JSON.parse(raw)); } catch (error) { resolve(fallback); }
    });
    request.on('error', () => resolve(fallback));
  });
}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

/* ---------------- 持久化 ---------------- */

class Store {
  constructor(dir) { this.dir = dir; this.rooms = new Map(); }

  async load() {
    await mkdir(this.dir, { recursive: true });
    const entries = await readdir(this.dir).catch(() => []);
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      try {
        const raw = await readFile(join(this.dir, entry), 'utf8');
        const room = JSON.parse(raw);
        if (room && room.id) this.rooms.set(room.id, room);
      } catch (error) { /* 跳过损坏的房间文件 */ }
    }
  }

  async save(room) {
    room.updatedAt = nowIso();
    this.rooms.set(room.id, room);
    const target = join(this.dir, room.id + '.json');
    const tmp = target + '.tmp';
    await writeFile(tmp, JSON.stringify(room, null, 2), 'utf8');
    await rename(tmp, target);
  }

  list() {
    return [...this.rooms.values()].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  }
}

/* ---------------- 房间 ---------------- */

function newRoom(title) {
  const room = {
    id: id('room'),
    title: title || '新的群聊',
    goal: '',
    status: 'idle',
    round: 0,
    progress: 0,
    conclusion: '',
    error: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    participants: ROLES.map((role) => ({
      id: role.id,
      kind: 'role',
      name: role.label,
      roleId: role.id,
      color: role.color,
      brief: role.brief,
      preferredAgent: role.agentName,
      sessionId: null
    })),
    tasks: [],
    messages: [],
    approvals: [],
    log: []
  };
  room.messages.push({
    id: id('msg'), at: nowIso(), kind: 'system', author: '系统',
    text: '房间已就绪。写下目标后开始协商，Agent 会轮流发言、互相分工，直到收敛。'
  });
  return room;
}

function pushMessage(room, message) {
  const entry = { id: id('msg'), at: nowIso(), ...message };
  room.messages.push(entry);
  if (room.messages.length > 400) room.messages.splice(0, room.messages.length - 400);
  return entry;
}

function publicRoom(room) {
  return {
    ...room,
    participants: room.participants.map((p) => ({ ...p, sessionId: undefined })),
    messages: room.messages.slice(-120)
  };
}

/* ---------------- Agent 协议 ---------------- */

function transcript(room, limit = 14) {
  return room.messages
    .filter((m) => m.kind === 'user' || m.kind === 'agent')
    .slice(-limit)
    .map((m) => (m.kind === 'user' ? '【用户】' : `【${m.author}】`) + m.text)
    .join('\n');
}

function taskBoard(room) {
  if (!room.tasks.length) return '（暂无）';
  return room.tasks.map((task) => {
    const owner = room.participants.find((p) => p.id === task.ownerId || p.name === task.owner);
    return `- [T${task.seq || room.tasks.indexOf(task) + 1}][${task.status}] ${task.title} → ${owner ? owner.name : task.owner || '待认领'}`;
  }).join('\n');
}

function buildPrompt(room, participant) {
  const mine = room.tasks.filter((t) => t.ownerId === participant.id && t.status !== 'done');
  const mineText = mine.length ? mine.map((t) => `- ${t.title}`).join('\n') : '（无）';
  const isModerator = participant.roleId === 'moderator';
  const doneField = isModerator ? ',\n  "done": true（已达成目标）或 false（还要继续）' : '';
  return [
    `你是群聊「${room.title}」里的「${participant.name}」。你的职责：${participant.brief}`,
    '',
    `目标：${room.goal}`,
    '',
    '讨论记录：',
    transcript(room) || '（还没有人发言）',
    '',
    '当前任务板：',
    taskBoard(room),
    '',
    '分配给你的待办：',
    mineText,
    '',
    '请只输出一个 JSON 对象本身，不要用 Markdown 代码块，不要有多余文字：',
    '{',
    '  "say": "你的发言：1-3 句（不超过 300 字），给出具体结论、进展或要指出的问题",',
    '  "assign": [{"to": "参与者名字", "task": "要对方做的事"}],',
    '  "finished": ["你这一轮已完成的任务编号，例如 T1"],' + doneField,
    '  "progress": 0.0',
    '  "needs": ["需要谁补充什么"]',
    '}',
    '',
    isModerator
      ? '你是主持人：先把你已完成的任务用 finished 标记出来；如果所有任务都已完成、且没有待认领的缺口，就必须把 "done" 设为 true，并在 say 里写出最终结论与取舍理由；如果还有没做完的子任务，就写清楚还差什么，并 assign 给对应的人。say 不超过 300 字，先写结论再写理由。'
      : '你不是主持人，不要输出 done 字段。如果你的待办做完了，在 say 里说明产出，并在 assign 里把结果指明给主持人。',
    '',
    '工具使用纪律：只有当目标明确要求你动手做事（读写文件、执行命令、查资料）时才使用工具。纯粹的讨论、拆解、判断、写作直接给出发言，不要发起工具调用或请求授权。',
    '如果目标只是写一段文字、给一个建议或做一次判断，请把完整结果直接写在 say 里，不要创建文件；只有目标明确要求产出文件时才写文件。'
  ].join('\n');
}

function isRetryable(error) {
  const code = String((error && error.code) || '');
  if (code === 'PERMISSION_DENIED' || code === 'PERMISSION_REQUIRED') return false;
  if (code === 'BUSY' || code === 'AGENT_UNAVAILABLE') return true;
  const message = String((error && error.message) || error || '');
  return /unavailable|busy|timed out|timeout|ECONNRESET|ETIMEDOUT|EAI_AGAIN/i.test(message);
}

function approvalStateText(decision) {
  if (decision === 'allowOnce') return '已允许';
  if (decision === 'deny') return '已拒绝';
  if (decision === 'expired') return '已过期';
  if (decision === 'cancelled') return '已取消';
  return '已处理';
}

function parseAgentOutput(text) {
  const fallback = { say: (text || '').trim(), assign: [], finished: [], progress: null, needs: [], done: false };
  if (!text) return fallback;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return fallback;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return {
      say: String(parsed.say || '').trim(),
      assign: Array.isArray(parsed.assign) ? parsed.assign : [],
      finished: Array.isArray(parsed.finished) ? parsed.finished : [],
      progress: typeof parsed.progress === 'number' ? Math.max(0, Math.min(1, parsed.progress)) : null,
      needs: Array.isArray(parsed.needs) ? parsed.needs : [],
      done: Boolean(parsed.done)
    };
  } catch (error) {
    // JSON 被截断或夹杂了多余文字时，做一次宽松抽取，尽量保住 done 与 say
    const sayMatch = text.match(/"say"\s*:\s*"([^"]*)"/);
    if (sayMatch) {
      let value = sayMatch[1];
      try { value = JSON.parse('"' + value + '"'); } catch (inner) { /* 保留原样 */ }
      fallback.say = value;
    }
    fallback.done = /"done"\s*:\s*true/i.test(text);
    return fallback;
  }
}

/* ---------------- 协商循环 ---------------- */

class Runner {
  constructor(context, store) {
    this.context = context;
    this.store = store;
    this.active = new Map();
    this.controllers = new Map();
  }

  isRunning(roomId) { return this.active.get(roomId) === true; }

  /** 记录房间里正在跑的回合，供「停止」和超时中断使用 */
  setController(roomId, controller) {
    if (controller) this.controllers.set(roomId, controller);
    else this.controllers.delete(roomId);
  }

  /** 中止房间里正在跑的回合；返回是否真的中止了一个回合 */
  abortRoom(roomId) {
    const controller = this.controllers.get(roomId);
    this.controllers.delete(roomId);
    if (!controller) return false;
    try { controller.abort(); } catch (error) { /* ignore */ }
    return true;
  }

  /**
   * 中止一个回合并等宿主确认它真的结束了。
   * 只有等到底，宿主才会释放这个会话，连同挂起的授权请求一起结束，
   * 下一回合才不会因为会话还占着而 BUSY。
   */
  async abortAndSettle(controller, runPromise, timeoutMs = 10000) {
    try { controller.abort(); } catch (error) { /* ignore */ }
    return Promise.race([
      runPromise.then(() => true, () => true),
      new Promise((resolve) => setTimeout(() => resolve(false), timeoutMs))
    ]);
  }

  async resolveAgentName(preferred) {
    if (!preferred) return undefined;
    try {
      const listed = await this.context.agent.list();
      const names = (listed.agents || []).map((a) => a.name);
      return names.includes(preferred) ? preferred : undefined;
    } catch (error) { return undefined; }
  }

  async ensureSession(room, participant) {
    if (participant.sessionId) return participant.sessionId;
    const agentName = await this.resolveAgentName(participant.preferredAgent);
    const created = await this.context.agent.create(agentName ? { agent: agentName } : {});
    participant.sessionId = created.sessionId;
    return participant.sessionId;
  }

  async run(room) {
    if (this.isRunning(room.id)) return;
    this.active.set(room.id, true);
    try {
      room.status = 'running';
      room.round = 0;
      room.conclusion = '';
      room.error = null;
      room.tasks = [];
      pushMessage(room, { kind: 'system', author: '系统', text: `协商开始，目标：${room.goal}` });
      await this.store.save(room);

      let turns = 0;
      while (room.status === 'running' && room.round < MAX_ROUNDS && turns < MAX_TURNS) {
        room.round += 1;
        pushMessage(room, { kind: 'system', author: '系统', text: `—— 第 ${room.round} 轮 ——` });
        await this.store.save(room);

        const order = [...room.participants].sort((a, b) => {
          const am = a.roleId === 'moderator' ? 1 : 0;
          const bm = b.roleId === 'moderator' ? 1 : 0;
          return am - bm;
        });

        for (const participant of order) {
          if (room.status !== 'running') break;
          if (turns >= MAX_TURNS) break;
          turns += 1;
          await this.speak(room, participant);
          await this.store.save(room);
        }
      }

      if (room.status === 'running') {
        pushMessage(room, { kind: 'system', author: '系统', text: `轮次上限（${MAX_ROUNDS} 轮）已到，请主持人给出最终结论。` });
        await this.summarize(room);
        if (room.status === 'running') {
          room.status = 'stopped';
          pushMessage(room, { kind: 'system', author: '系统', text: '协商结束。' });
        }
      }
    } catch (error) {
      if (room.status !== 'stopped') {
        room.status = 'error';
        room.error = String(error && error.message ? error.message : error);
        pushMessage(room, { kind: 'system', author: '系统', text: `协商出错：${room.error}` });
      }
    } finally {
      this.active.delete(room.id);
      this.abortRoom(room.id);
      for (const entry of room.approvals) {
        if (entry.decision !== 'pending') continue;
        entry.decision = room.status === 'stopped' ? 'cancelled' : 'expired';
      }
      await this.store.save(room).catch(() => undefined);
    }
  }

  async summarize(room) {
    const moderator = room.participants.find((p) => p.roleId === 'moderator');
    if (!moderator) return;
    const prompt = [
      '你是群聊「' + room.title + '」的主持人。轮次已用完，请给出最终结论。',
      '',
      '目标：' + room.goal,
      '',
      '讨论记录：',
      transcript(room),
      '',
      '当前任务板：',
      taskBoard(room),
      '',
      '只输出 JSON：{"say": "最终结论：写清交付物、关键取舍、以及仍存在的风险", "done": true}'
    ].join('\n');
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      let timer = null;
      const controller = new AbortController();
      try {
        const sessionId = await this.ensureSession(room, moderator);
        this.setController(room.id, controller);
        const runPromise = this.context.agent.run({ text: prompt, sessionId }, { signal: controller.signal, onEvent: () => {} });
        runPromise.catch(() => undefined);
        const timeoutPromise = new Promise((resolve) => {
          timer = setTimeout(() => resolve({ timedOut: true }), TURN_TIMEOUT_MS);
        });
        const result = await Promise.race([runPromise, timeoutPromise]);
        if (result && result.timedOut) {
          const settled = await this.abortAndSettle(controller, runPromise);
          if (!settled) moderator.sessionId = null;
          pushMessage(room, { kind: 'system', author: '系统', text: '总结超时，正在重试…' });
          await new Promise((resolve) => setTimeout(resolve, 1200));
          continue;
        }
        if (room.status !== 'running') return;   // 房间已被停止：迟到的总结不再改状态
        const parsed = parseAgentOutput((result && result.text) || '');
        room.conclusion = parsed.say || (result && result.text) || '';
        room.progress = 1;
        room.status = 'converged';
        for (const task of room.tasks) task.status = 'done';
        pushMessage(room, { kind: 'agent', author: moderator.name, authorId: moderator.id, color: moderator.color, text: room.conclusion });
        pushMessage(room, { kind: 'system', author: '系统', text: '协商结束，主持人给出结论。' });
        return;
      } catch (error) {
        const code = String((error && error.code) || '');
        if (code === 'REQUEST_CANCELLED') {
          if (room.status === 'running') {
            pushMessage(room, { kind: 'system', author: '系统', text: '总结已中止。' });
          }
          break;
        }
        if (attempt >= 2 || !isRetryable(error)) {
          if (room.status === 'running') {
            pushMessage(room, { kind: 'system', author: '系统', text: '总结失败：' + String((error && error.message) || error) });
          }
          break;
        }
        pushMessage(room, { kind: 'system', author: '系统', text: '总结时模型暂不可用，正在重试…' });
        await new Promise((resolve) => setTimeout(resolve, 1500));
      } finally {
        if (timer) clearTimeout(timer);
        this.setController(room.id, null);
      }
    }
    if (room.status !== 'running') return;
    this.fallbackConclusion(room, moderator);
  }

  fallbackConclusion(room, moderator) {
    if (room.conclusion) return;
    if (room.status !== 'running') return;
    const last = room.messages
      .filter((m) => m.kind === 'agent' && m.authorId === moderator.id)
      .slice(-1)[0];
    room.conclusion = last
      ? last.text
      : '本轮协商未能产出结论，请把目标写得更具体后重试。';
    room.progress = 1;
    room.status = 'converged';
    pushMessage(room, { kind: 'system', author: '系统', text: '已把主持人的最后一次发言作为结论存档。' });
  }

  async speak(room, participant) {
    const prompt = buildPrompt(room, participant);
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        await this.speakOnce(room, participant, prompt);
        return;
      } catch (error) {
        if (attempt >= 2 || !isRetryable(error)) throw error;
        pushMessage(room, { kind: 'system', author: participant.name, text: '模型暂时不可用，正在重试一次…' });
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    }
  }

  async speakOnce(room, participant, prompt) {
    let streaming = '';
    let pending = null;

    let timer = null;
    const controller = new AbortController();
    try {
      const sessionId = await this.ensureSession(room, participant);
      this.setController(room.id, controller);
      const runPromise = this.context.agent.run(
        { text: prompt, sessionId },
        {
          signal: controller.signal,
          onEvent: (event) => {
            if (!event || typeof event !== 'object') return;
            if (event.type === 'text.delta') {
              streaming += event.text || event.delta || '';
              return;
            }
            if (event.type === 'permission.requested') {
              pending = event;
              room.approvals.push({
                requestId: event.requestId,
                sessionId: event.sessionId,
                participantId: participant.id,
                participantName: participant.name,
                at: nowIso(),
                decision: 'pending'
              });
              pushMessage(room, {
                kind: 'approval', author: participant.name,
                requestId: event.requestId,
                sessionId: event.sessionId,
                text: '需要你的授权才能继续这个动作。'
              });
              this.store.save(room).catch(() => undefined);
            }
          }
        }
      );
      runPromise.catch(() => undefined);
      const timeoutPromise = new Promise((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), TURN_TIMEOUT_MS);
      });
      const result = await Promise.race([runPromise, timeoutPromise]);

      if (result && result.timedOut) {
        // 中止这一回合：宿主会释放会话，连同挂起的授权请求一起结束。
        // 等它真正结算，下一回合才不会因为会话还占着而 BUSY。
        const settled = await this.abortAndSettle(controller, runPromise);
        if (!settled) participant.sessionId = null;   // 宿主没确认中止：换一个会话
        for (const entry of room.approvals) {
          if (entry.participantId === participant.id && entry.decision === 'pending') entry.decision = 'expired';
        }
        pushMessage(room, { kind: 'system', author: participant.name, text: '本轮超时（等待授权或模型响应过久），已中止并跳过。' });
        return;
      }

      // 房间已经停了：迟到的回复不再改状态、不再落盘
      if (room.status !== 'running') return;

      const text = (result && result.text) || streaming;
      const parsed = parseAgentOutput(text);

      pushMessage(room, {
        kind: 'agent',
        author: participant.name,
        authorId: participant.id,
        color: participant.color,
        text: parsed.say || text || '（没有内容）',
        progress: parsed.progress,
        needs: parsed.needs,
        raw: streaming && streaming !== text ? streaming : undefined
      });

      for (const fragment of parsed.finished || []) {
        const needle = String(fragment || '').trim();
        if (!needle) continue;
        const normalized = needle.toUpperCase().replace(/^T\s*/, 'T');
        const bySeq = room.tasks.find((t) => 'T' + (t.seq || 0) === normalized);
        if (bySeq) { bySeq.status = 'done'; continue; }
        for (const task of room.tasks) {
          if (task.status !== 'done' && task.title.includes(needle)) task.status = 'done';
        }
      }

      for (const assignment of parsed.assign) {
        const title = String(assignment.task || '').slice(0, 200);
        if (!title) continue;
        if (room.tasks.some((t) => t.title === title)) continue;
        const target = room.participants.find((p) => p.name === assignment.to || p.id === assignment.to)
          || room.participants.find((p) => participant.name.includes(assignment.to) || assignment.to.includes(p.name));
        const task = {
          id: id('task'),
          seq: room.tasks.length + 1,
          title,
          ownerId: target ? target.id : null,
          owner: target ? target.name : String(assignment.to || '待认领'),
          status: 'todo',
          createdAt: nowIso()
        };
        room.tasks.push(task);
      }

      if (typeof parsed.progress === 'number') {
        const values = room.participants
          .map((p) => room.messages.slice().reverse().find((m) => m.authorId === p.id && typeof m.progress === 'number'))
          .filter((m) => m && typeof m.progress === 'number')
          .map((m) => m.progress);
        room.progress = values.length ? Math.max(...values) : room.progress;
      }

      if (parsed.done && participant.roleId === 'moderator') {
        room.status = 'converged';
        room.progress = 1;
        room.conclusion = parsed.say;
        for (const task of room.tasks) task.status = 'done';
        pushMessage(room, { kind: 'system', author: '系统', text: '协商收敛，主持人给出结论。' });
      }
    } catch (error) {
      const code = String((error && error.code) || '');
      if (code === 'REQUEST_CANCELLED') {
        if (room.status === 'running') {
          pushMessage(room, { kind: 'system', author: participant.name, text: '本轮已中止。' });
        }
        return;
      }
      if (code === 'BUSY') participant.sessionId = null;   // 会话还占着：下一回合换一个新会话
      if (isRetryable(error)) throw error;
      if (room.status !== 'running') return;
      const message = String(error && error.message ? error.message : error);
      room.error = message;
      pushMessage(room, { kind: 'system', author: participant.name, text: `发言失败：${message}` });
      if (code === 'PERMISSION_DENIED') {
        room.status = 'stopped';
        pushMessage(room, { kind: 'system', author: '系统', text: 'Agent 权限已被关闭，请在插件设置里重新开启后重试。' });
      }
    } finally {
      if (timer) clearTimeout(timer);
      this.setController(room.id, null);
    }
  }
}

/* ---------------- HTTP ---------------- */

export async function start(context) {
  const store = new Store(context.dataDir);
  await store.load();
  const runner = new Runner(context, store);
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));

  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', 'http://miniapp.local');
    const path = url.pathname;

    try {
      if (request.method === 'GET' && path === '/dashboard') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(clientEntry);
        return;
      }

      if (request.method === 'GET' && path === '/api/bootstrap') {
        let agents = [];
        try {
          const listed = await context.agent.list();
          agents = listed.agents || [];
        } catch (error) { agents = []; }
        send(response, 200, {
          roles: ROLES.map((r) => ({ id: r.id, label: r.label, color: r.color, brief: r.brief })),
          agents,
          rooms: store.list().map((r) => ({ id: r.id, title: r.title, status: r.status, updatedAt: r.updatedAt }))
        });
        return;
      }

      if (request.method === 'GET' && path === '/api/rooms') {
        send(response, 200, { rooms: store.list().map((r) => ({ id: r.id, title: r.title, status: r.status, updatedAt: r.updatedAt })) });
        return;
      }

      if (request.method === 'POST' && path === '/api/rooms') {
        const body = await readJson(request, {});
        const room = newRoom(body.title);
        await store.save(room);
        send(response, 200, { room: publicRoom(room) });
        return;
      }

      const roomMatch = path.match(/^\/api\/rooms\/([\w-]+)(?:\/(\w+))?$/);
      if (roomMatch) {
        const room = store.rooms.get(roomMatch[1]);
        if (!room) { send(response, 404, { error: 'not_found' }); return; }
        const action = roomMatch[2];

        if (request.method === 'GET' && !action) {
          send(response, 200, { room: publicRoom(room) });
          return;
        }

        if (request.method === 'POST' && !action) {
          const body = await readJson(request, {});
          if (body.title) room.title = String(body.title).slice(0, 80);
          await store.save(room);
          send(response, 200, { room: publicRoom(room) });
          return;
        }

        if (request.method === 'POST' && action === 'participants') {
          const body = await readJson(request, {});
          const agentName = String(body.agentName || '');
          if (!agentName) { send(response, 400, { error: 'agentName_required' }); return; }
          if (room.participants.some((p) => p.agentName === agentName)) {
            send(response, 200, { room: publicRoom(room) });
            return;
          }
          const listed = await context.agent.list().catch(() => ({ agents: [] }));
          const meta = (listed.agents || []).find((a) => a.name === agentName);
          room.participants.push({
            id: id('p'),
            kind: 'agent',
            name: meta ? meta.displayName : agentName,
            agentName,
            color: '#e0559b',
            brief: '由你加入的已装 Agent。',
            preferredAgent: agentName,
            sessionId: null
          });
          pushMessage(room, { kind: 'system', author: '系统', text: `${meta ? meta.displayName : agentName} 加入了群聊。` });
          await store.save(room);
          send(response, 200, { room: publicRoom(room) });
          return;
        }

        if (request.method === 'DELETE' && action === 'participants') {
          const participantId = url.searchParams.get('id');
          room.participants = room.participants.filter((p) => p.id !== participantId);
          await store.save(room);
          send(response, 200, { room: publicRoom(room) });
          return;
        }

        if (request.method === 'POST' && action === 'goal') {
          const body = await readJson(request, {});
          const goal = String(body.goal || '').trim();
          if (!goal) { send(response, 400, { error: 'goal_required' }); return; }
          room.goal = goal.slice(0, 4000);
          room.tasks = [];
          room.conclusion = '';
          room.progress = 0;
          room.round = 0;
          room.status = 'running';
          pushMessage(room, { kind: 'user', author: '你', text: room.goal });
          await store.save(room);
          void runner.run(room);
          send(response, 200, { room: publicRoom(room) });
          return;
        }

        if (request.method === 'POST' && action === 'stop') {
          room.status = 'stopped';
          const aborted = runner.abortRoom(room.id);
          for (const entry of room.approvals) {
            if (entry.decision === 'pending') entry.decision = 'cancelled';
          }
          pushMessage(room, {
            kind: 'system', author: '系统',
            text: aborted ? '已停止协商，并中止了正在进行的回合。' : '已停止协商。'
          });
          await store.save(room);
          send(response, 200, { room: publicRoom(room) });
          return;
        }

        if (request.method === 'POST' && action === 'approvals') {
          const body = await readJson(request, {});
          const decision = body.decision === 'allowOnce' ? 'allowOnce' : 'deny';
          const entry = room.approvals.find((a) => a.requestId === body.requestId);
          if (!entry) {
            send(response, 404, { error: 'approval_not_found' });
            return;
          }
          if (entry.decision !== 'pending') {
            // 已经结束（超时中止 / 房间停止 / 已答复）：如实回报，不假装成功
            pushMessage(room, {
              kind: 'system', author: '系统',
              text: `这次授权请求已经结束（${approvalStateText(entry.decision)}），无需重复操作。`
            });
            await store.save(room);
            send(response, 200, { room: publicRoom(room), alreadyDecided: true, decision: entry.decision });
            return;
          }
          entry.decision = decision;
          try {
            await context.agent.reply({ sessionId: entry.sessionId, requestId: entry.requestId, decision });
            pushMessage(room, { kind: 'system', author: '系统', text: `已${decision === 'allowOnce' ? '允许' : '拒绝'}这次授权请求。` });
          } catch (error) {
            entry.decision = 'expired';
            pushMessage(room, { kind: 'system', author: '系统', text: `授权响应失败：${String((error && error.message) || error)}` });
          }
          await store.save(room);
          send(response, 200, { room: publicRoom(room) });
          return;
        }
      }

      send(response, 404, { error: 'not_found' });
    } catch (error) {
      context.logger.error('agent-roundtable.request.failed', { message: String(error && error.message || error) });
      send(response, 500, { error: 'internal_error', message: String(error && error.message || error) });
    }
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  context.logger.info('agent-roundtable.runtime.ready');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    context.signal.removeEventListener('abort', onAbort);
    await new Promise((resolve) => server.close(() => resolve()));
  };
  const onAbort = () => { void dispose(); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}