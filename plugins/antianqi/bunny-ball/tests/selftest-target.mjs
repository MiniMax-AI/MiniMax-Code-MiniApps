// @ts-check

/**
 * 专项自检：**换用户换机器**时，投递目标要自动落到「那位用户自己的 Bunny 主会话」，
 * 而且投递失败不许静默降级成「另开一条空会话」的假成功。
 *
 * ## 为什么单独一个文件
 *
 * 这个包的自检主文件（selftest.mjs）还有别的任务在同时改（浮窗面板 / 问卷卡）。
 * 把这一段放在独立文件里：
 *   · 断言不会被并行改动冲掉；
 *   · 冲突面只有 selftest.mjs 里的一行 import + 一行调用。
 *
 * ## 两种跑法
 *
 *   · 跟着主自检跑：node selftest.mjs（末尾会调用 runTargetChecks）
 *   · 单独跑：node selftest-target.mjs（自己打勾、自己退出码）
 *
 * @module miniapp/node/selftest-target
 */

import { mkdtemp, rm, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BallState, DEFAULT_TARGET_SESSION_ID } from '../miniapp/node/state.mjs';
import {
  deliver,
  reclaimReply,
  RECLAIM_MARKER,
  RECLAIM_TIMEOUT_MS,
  RECLAIM_DELAY_MS,
  reclaimTimeoutMs,
  reclaimDelayMs,
  reclaimRetryDelaysMs,
  replyAlreadyMirrored,
  RELAY_MARKER,
  looksLikeMissingTarget,
  looksLikeTargetUnusable,
} from '../miniapp/node/delivery.mjs';
import { readAgentMainSession, sessionOnThisMachine } from '../miniapp/node/discover.mjs';
// ⚠️ 服务端起一套真的（2026-11-27 · A/B/C/F2）：
//   「点一下继续」「候选器」「定期重跑」「失效目标」这几条**都在服务端**
//   ⇒ 光测纯函数测不到 ⇒ 这里起一套真服务端（假宿主 + 假宿主库）。
import { start } from '../miniapp/node/server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const pluginRoot = join(here, '..');

/**
 * ⚠️ **整串不写进这个文件**（拆两半拼出来）—— 否则「包里没有残留写死会话 id」
 *   这条判据自己就把那条 id 带进包里了。
 */
const FORBIDDEN_SESSION_ID = ['mvs_deadbeef', '0000dead0000beef0000dead'].join('');
/**
 * ⚠️ **真正的判据是这个形状扫描**（mvs_ + 32 位十六进制）——
 *   任何机器上的任何会话 id 写死进来都会被抓住。
 */
const SESSION_ID_SHAPE = /mvs_[0-9a-f]{32}/g;
/** 自检自己合法持有的合成 fixture（不算泄漏）。 */
const ALLOWED_FIXTURE_IDS = new Set([
  'mvs_00000000000000000000000000000000',
  'mvs_11111111111111111111111111111111',
]);

/**
 * 假宿主信号（投递只需要它能被传给 agent.run）。
 */
const fakeSignal = () => ({
  aborted: false,
  addEventListener() {},
  removeEventListener() {},
  abort() { this.aborted = true; },
});

/**
 * 造一个**假的宿主目录**（含 runtime-state.sqlite）—— 只写自己的临时目录，不碰真宿主。
 *
 * ⚠️ **为什么需要真的造一个库**（2026-11-27 · B/C/F2）：
 *   「宿主不列举 hidden 会话」「宿主库里没有 bunny 行」「这条会话本机不存在」
 *   这三条判据**只有对着真表结构跑**才测得到 ⇒ 这里用 node:sqlite 造同构的表。
 *
 * @param {{agents?: Array<{name: string, mainSessionId: string}>,
 *   sessions?: Array<{sessionId: string, title?: string, visibility?: string}>,
 *   withDb?: boolean}} [options]
 */
async function makeFakeHost(options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'bunny-ball-91-home-'));
  await writeFile(join(root, 'config.yaml'), 'permissionMode: bypassPermissions\n', 'utf8');
  const sqliteDir = join(root, 'v2', 'sqlite');
  await mkdir(sqliteDir, { recursive: true });
  const dbPath = join(sqliteDir, 'runtime-state.sqlite');
  if (options.withDb !== false) {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE agents (agent_name TEXT PRIMARY KEY, main_session_id TEXT, legacy_history_session_id TEXT)');
    db.exec('CREATE TABLE local_runtime_sessions (session_id TEXT PRIMARY KEY, title TEXT, visibility TEXT)');
    const insAgent = db.prepare('INSERT OR REPLACE INTO agents (agent_name, main_session_id, legacy_history_session_id) VALUES (?, ?, ?)');
    const insSession = db.prepare('INSERT OR REPLACE INTO local_runtime_sessions (session_id, title, visibility) VALUES (?, ?, ?)');
    for (const item of options.agents || []) insAgent.run(String(item.name), String(item.mainSessionId), '');
    for (const item of options.sessions || []) {
      insSession.run(String(item.sessionId), String(item.title || ''), String(item.visibility || ''));
    }
    db.close();
  }
  return {
    root,
    dbPath,
    dataDir: join(root, 'v2', 'plugin-data', 'liveboards', 'bunny-ball'),
  };
}

/**
 * 往（已经存在的）宿主库里补一行主会话 —— 模拟「用户这会儿在 MCode 里打开了 Bunny」。
 */
async function insertHostMainSession(dbPath, sessionId, title = 'Main', visibility = 'hidden') {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare('INSERT OR REPLACE INTO agents (agent_name, main_session_id, legacy_history_session_id) VALUES (?, ?, ?)')
      .run('bunny', String(sessionId), '');
    db.prepare('INSERT OR REPLACE INTO local_runtime_sessions (session_id, title, visibility) VALUES (?, ?, ?)')
      .run(String(sessionId), String(title), String(visibility));
  } finally {
    db.close();
  }
}

/**
 * 假宿主 Agent 通道（服务端那几条腿要用的）。
 *
 * ⚠️ **和宿主契约一致**：Mini App 只能续**自己创建**的会话 ⇒
 *   续别人的（hidden 的主会话）就报宿主那句原话。
 */
function makeHostMockAgent(options = {}) {
  const calls = { create: [], run: [], sessions: 0 };
  const owned = new Set(options.owned || []);
  return {
    calls,
    async sessions() {
      calls.sessions += 1;
      return { sessions: options.sessions || [] };
    },
    async session(id) {
      if (!id) throw new Error('session_not_found');
      return { sessionId: id, agent: options.sessionAgent || 'bunny' };
    },
    async agents() {
      return { agents: (options.agents || ['mavis', 'bunny']).map((name) => ({ name })) };
    },
    async create(opts) {
      const id = 'own-91-' + (calls.create.length + 1);
      calls.create.push({ opts: opts ? { ...opts } : {}, sessionId: id });
      owned.add(id);
      return { sessionId: id, agent: (opts && opts.agent) || 'mavis' };
    },
    async run(payload) {
      calls.run.push({ payload: { ...payload } });
      const sid = String(payload?.sessionId ?? '');
      if (sid && !owned.has(sid)) {
        throw new Error('Mini App Agent session was not found');
      }
      const prompt = String(payload?.text ?? '');
      if (prompt.startsWith(RELAY_MARKER)) {
        const m = /目标会话 id：(\S+)/.exec(prompt);
        const target = m ? m[1] : '';
        if (target && options.relayFailsFor === target) {
          return { sessionId: sid, turnId: 't', status: 'finished', text: 'SEND_ERR=The Agent turn failed.' };
        }
        return { sessionId: sid, turnId: 't-relay-91', status: 'finished', text: 'SEND_TURN_ID=turn-91' };
      }
      return {
        sessionId: sid,
        turnId: 't-own-91',
        status: 'finished',
        text: options.reply || '（mock：自有会话里的回复）',
      };
    },
  };
}

/**
 * 起一套**真服务端**（假宿主 + 假宿主库）⇒ 服务端那几条腿能被真测。
 */
async function startFakeServer({ home, agent, deps = {} }) {
  const ctrl = new AbortController();
  const ctx = {
    pluginId: 'bunny-ball',
    // ⚠️ **pluginRoot 要指真包**（服务端要从这儿读 client/index.html）；
    //   **宿主数据目录**由 dataDir 决定（走 fake home）⇒ 两件事分开。
    pluginRoot,
    dataDir: home.dataDir,
    listen: { host: '127.0.0.1', port: 0 },
    signal: ctrl.signal,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    capabilities: { has: () => true },
    agent,
  };
  await mkdir(home.dataDir, { recursive: true });
  const life = await start(ctx, {
    listWindows: async () => [],
    probeOcclusion: async () => ({ occluded: false }),
    exitProcess: () => {},
    startTray: async () => ({ ok: true, pid: 0 }),
    hostPendingPollMs: 0,
    hostPendingReader: async () => ({ available: false, reason: 'selftest' }),
    hostSessionTitleReader: async () => ({}),
    bringForward: async () => ({ ok: true }),
    ...deps,
  });
  return {
    base: 'http://127.0.0.1:' + life.port,
    life,
    ctx,
    stop: async () => {
      ctrl.abort();
      await life.dispose();
    },
  };
}

/**
 * 跑这一组断言。
 *
 * @param {(name: string, ok: boolean, detail?: string) => void} check
 * @returns {Promise<void>}
 */
export async function runTargetChecks(check) {
  // ---------- ① 写死的默认会话 id 清干净了 ----------
  {
    const files = [
      'miniapp/node/state.mjs',
      'miniapp/node/delivery.mjs',
      'miniapp/node/discover.mjs',
      'miniapp/node/server.mjs',
      'miniapp/node/mcp.mjs',
      'miniapp/node/selftest-target.mjs',
      'miniapp/client/index.html',
      'miniapp/client/assets/mood-celebrate.source.json',
      'README.md',
    ];
    const hits = [];
    for (const rel of files) {
      const raw = await readFile(join(pluginRoot, rel), 'utf8');
      // ⚠️ 按**形状**扫（任何 mvs_ + 32 位十六进制都算），自检自己持有的合成 fixture 除外。
      const found = raw.match(SESSION_ID_SHAPE) || [];
      for (const id of found) {
        if (!ALLOWED_FIXTURE_IDS.has(id)) hits.push(rel + ':' + id);
      }
    }
    check('[90] 包里（源码 + README + 素材）没有写死的会话 id', hits.length === 0, hits.join(','));
    check('[90] 默认投递目标就是空串（不是某台机器的会话 id）',
      DEFAULT_TARGET_SESSION_ID === '', JSON.stringify(DEFAULT_TARGET_SESSION_ID));
  }

  // ---------- ② 「已清空」不会被回落成默认值（存 + 重启后） ----------
  {
    const dir = await mkdtemp(join(tmpdir(), 'bunny-ball-90-'));
    const st = new BallState(dir);
    await st.load();
    check('[90] 新装状态：目标是空的', st.data.targetSessionId === '');
    await st.setTargetSession('sess-user-pinned');
    await st.setTargetSession('');
    check('[90] 取消固定后目标是空', st.data.targetSessionId === '');
    const st2 = new BallState(dir);
    await st2.load();
    check('[90] 重启之后仍然是空（不被回落成默认值）',
      st2.data.targetSessionId === '' && st2.data.targetSessionCleared === true,
      JSON.stringify({ id: st2.data.targetSessionId, cleared: st2.data.targetSessionCleared }));
    // 自动发现写回的目标要标成「自动」，不是「用户手动固定」
    await st2.setAutoTargetSession('sess-auto-90', 'host-db');
    const st3 = new BallState(dir);
    await st3.load();
    check('[90] 自动发现写回的目标：标成自动（不是用户手动固定）',
      st3.data.targetSessionId === 'sess-auto-90' && st3.data.targetAuto === true
        && st3.data.targetSource === 'host-db',
      JSON.stringify({ id: st3.data.targetSessionId, auto: st3.data.targetAuto, src: st3.data.targetSource }));
    await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }

  // ---------- ③ 判据：兜底要认宿主那句实际文案 ----------
  {
    check('[90] 兜底判据：宿主那句「Mini App Agent session was not found」**算**目标投不进去',
      looksLikeTargetUnusable('Mini App Agent session was not found') === true, '');
    check('[90] 兜底判据：宿主那句「Mini App Agent is unavailable」**不算**（通道没就绪）',
      looksLikeTargetUnusable('Mini App Agent is unavailable') === false, '');
    check('[90] 兜底判据：真的「会话不存在」也算',
      looksLikeTargetUnusable('Session not found: mvs_6d29') === true
        && looksLikeTargetUnusable('目标会话已不存在') === true, '');
    check('[90] 「目标没了」这个老判据保持原语义（宿主那句不算目标没了）',
      looksLikeMissingTarget('Mini App Agent session was not found') === false
        && looksLikeMissingTarget('目标会话已不存在') === true, '');
  }

  // ---------- ④ 宿主库反查：拿得到本机 bunny 主会话 ----------
  const home = join(homedir(), '.minimax');
  const main = await readAgentMainSession(home, 'bunny');
  check('[90] 宿主库反查：拿得到本机 bunny 助手的主会话 id', !!main.sessionId, main.reason);
  {
    const none = await readAgentMainSession(home, 'nobody-agent-90');
    check('[90] 宿主库反查：本机没有那个助手 ⇒ 拿不到 id 且给出原因',
      none.sessionId === '' && !!none.reason, none.reason);
  }

  // ---------- ⑤ 没有固定目标 ⇒ 自动落到本机 bunny 主会话（真宿主库 + 假宿主 agent） ----------
  if (main.sessionId) {
    const sent = [];
    const ctx = {
      agent: {
        async sessions() { return { sessions: [] }; },
        async session(id) { return { sessionId: id, agent: 'bunny' }; },
        async agents() { return { agents: [{ name: 'mavis' }, { name: 'bunny' }] }; },
        async create() { return { sessionId: 'mock-relay-90' }; },
        async run(payload) {
          const prompt = String(payload?.text ?? '');
          if (prompt.startsWith(RELAY_MARKER)) {
            const m = /目标会话 id：(\S+)/.exec(prompt);
            sent.push(m ? m[1] : '');
            return { sessionId: 'mock-relay-90', turnId: 't90', status: 'finished', text: 'SEND_TURN_ID=turn-90' };
          }
          // 直跑那条路的原话：Mini App 不能直接续别人的会话
          throw new Error('Mini App Agent session was not found');
        },
      },
      signal: fakeSignal(),
    };
    const st = {
      data: { targetSessionId: '' },
      async setRelaySession() {}, async setBunnySession() {}, async setLastDelivery() {},
      async setAutoTargetSession() {},
    };
    const res = await deliver({
      context: ctx,
      state: st,
      mirror: { boundSessionId: '', list: () => [], append: async () => ({}) },
      text: '喂',
      hostHome: home,
    });
    check('[90] 没有固定目标 ⇒ 自动落到本机 bunny 主会话（宿主库反查）',
      res.ok === true && res.target.sessionId === main.sessionId && res.target.source === 'host-db',
      JSON.stringify(res.target));
    check('[90] 自动发现那条确实是被投的会话',
      sent.length === 1 && sent[0] === main.sessionId, JSON.stringify(sent));
    check('[90] 投进主对话 ⇒ **不是**降级投递', res.degraded === false, JSON.stringify(res.degradedReason));
  } else {
    check('[90] 本机没有 bunny 主会话 ⇒ 自动发现如实报「未连接」（本机环境差异，跳过投递断言）', true);
  }

  // ---------- ⑥ 目标投不进去 ⇒ 兜底改投自动发现 + 新目标落盘 ----------
  {
    const dead = 'mvs_00000000000000000000000000000000';
    const written = [];
    const st = {
      data: { targetSessionId: dead },
      async setRelaySession() {}, async setBunnySession() {}, async setLastDelivery() {},
      async setAutoTargetSession(id, source) { written.push({ id, source }); },
    };
    const ctx = {
      agent: {
        async sessions() { return { sessions: [{ sessionId: 'sess-auto-90', agent: 'bunny' }] }; },
        async session(id) { return { sessionId: id, agent: 'bunny' }; },
        async agents() { return { agents: [{ name: 'mavis' }, { name: 'bunny' }] }; },
        async create() { return { sessionId: 'mock-relay-90b' }; },
        async run(payload) {
          const prompt = String(payload?.text ?? '');
          const sid = String(payload?.sessionId ?? '');
          if (prompt.startsWith(RELAY_MARKER)) {
            const m = /目标会话 id：(\S+)/.exec(prompt);
            const target = m ? m[1] : '';
            if (target === dead) {
              // ⚠️ **中继只报一句 TURN_FAILED**（现场真实形态）⇒ 真实原因在中继那一侧丢了
              return { sessionId: sid, turnId: 't', status: 'finished', text: 'SEND_ERR=The Agent turn failed.' };
            }
            return { sessionId: sid, turnId: 't2', status: 'finished', text: 'SEND_TURN_ID=turn-90b' };
          }
          throw new Error('Mini App Agent session was not found');
        },
      },
      signal: fakeSignal(),
    };
    const res = await deliver({
      context: ctx,
      state: st,
      mirror: { boundSessionId: '', list: () => [], append: async () => ({}) },
      text: '喂',
    });
    check('[90] 目标投不进去 ⇒ 兜底改投自动发现的那条',
      res.ok === true && res.sessionId === 'sess-auto-90',
      JSON.stringify(res.attempts.map((a) => a.strategy + '：' + (a.error || a.sessionId || ''))));
    check('[90] 兜底命中后**把新目标写回 state 落盘**（下次不用再撞死 id）',
      written.length === 1 && written[0].id === 'sess-auto-90' && written[0].source === 'sessions',
      JSON.stringify(written));
    check('[90] 兜底要说清「为什么换会话」',
      res.target.fallback === true && /回退/.test(String(res.target.reason || '')),
      JSON.stringify(res.target));
  }

  // ---------- ⑦ 兜底也找不到 ⇒ 另开的那条必须显式标成降级 ----------
  {
    const emptyHome = await mkdtemp(join(tmpdir(), 'bunny-ball-nohome-90-'));
    const st = {
      data: { targetSessionId: 'mvs_11111111111111111111111111111111' },
      async setRelaySession() {}, async setBunnySession() {}, async setLastDelivery() {},
      async setAutoTargetSession() {},
    };
    const ctx = {
      agent: {
        async sessions() { return { sessions: [] }; },
        async session(id) { return { sessionId: id, agent: 'bunny' }; },
        async agents() { return { agents: [{ name: 'mavis' }, { name: 'bunny' }] }; },
        async create() { return { sessionId: 'mock-own-90' }; },
        async run(payload) {
          const prompt = String(payload?.text ?? '');
          const sid = String(payload?.sessionId ?? '');
          if (prompt.startsWith(RELAY_MARKER)) {
            return { sessionId: sid, turnId: 't', status: 'finished', text: 'SEND_ERR=The Agent turn failed.' };
          }
          if (sid === 'mock-own-90') {
            return { sessionId: sid, turnId: 't-own', status: 'finished', text: '另开这条会话里的回复' };
          }
          throw new Error('Mini App Agent session was not found');
        },
      },
      signal: fakeSignal(),
    };
    const res = await deliver({
      context: ctx,
      state: st,
      mirror: { boundSessionId: '', list: () => [], append: async () => ({}) },
      text: '喂',
      hostHome: emptyHome,
    });
    check('[90] 兜底也找不到 ⇒ 另开的这条会话**显式标成降级**',
      res.ok === true && res.mode === 'bunny-agent-session' && res.degraded === true,
      JSON.stringify({ ok: res.ok, mode: res.mode, degraded: res.degraded }));
    check('[90] 降级原因要说清「这不是你的主对话」',
      /没有投进你的 Bunny 主对话/.test(String(res.degradedReason || '')),
      String(res.degradedReason || ''));
    check('[90] 降级标记也挂在 target 上（界面拿得到）', res.target.degraded === true);
    await rm(emptyHome, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }

  // =========================================================
  // ⑧ 投递路径 / 回帖链路（2026-11-27 现场真凶）
  // =========================================================

  // ---------- ⑧-① 目标是隐藏的主会话 ⇒ 直连那条路**必然**失败，要直接跳过 ----------
  //
  // ⚠️ **宿主契约**（0.7.7 源码 chunk-JKZTY522.js）：
  //   nqe()：① 本插件自己开的会话；② 宿主会话列表里「在列」的（listed）。
  //   qqe()/Oqe()：listed = 排除原因 === undefined，而排除原因第一条就是
  //                 visibility === 'hidden'。
  //   ⇒ 用户自己的 Bunny 主会话（visibility='hidden'）**永远**直连不了。
  //   ⇒ 原来每投一条都先撞一次这个必然失败的回合才退到中继
  //      ⇒ 用户看到的就是「每次都走降级路径」。
  {
    const written = [];
    const st = {
      data: { targetSessionId: '' },
      async setRelaySession() {}, async setBunnySession() {}, async setLastDelivery() {},
      async setAutoTargetSession(id, source, visibility) { written.push({ id, source, visibility }); },
    };
    const sent = [];
    const ctx = {
      agent: {
        async sessions() { return { sessions: [] }; },
        async session(id) { return { sessionId: id, agent: 'bunny' }; },
        async agents() { return { agents: [{ name: 'mavis' }, { name: 'bunny' }] }; },
        async create() { return { sessionId: 'mock-relay-90c' }; },
        async run(payload) {
          const prompt = String(payload?.text ?? '');
          const sid = String(payload?.sessionId ?? '');
          if (prompt.startsWith(RELAY_MARKER)) {
            const m = /目标会话 id：(\S+)/.exec(prompt);
            sent.push(m ? m[1] : '');
            return { sessionId: sid, turnId: 't90c', status: 'finished', text: 'SEND_TURN_ID=turn-90c' };
          }
          // ⚠️ 直连那条路：宿主对隐藏的主会话就是这么答的。
          throw new Error('Mini App Agent session was not found');
        },
      },
      signal: fakeSignal(),
    };
    const res = await deliver({
      context: ctx,
      state: st,
      mirror: { boundSessionId: '', list: () => [], append: async () => ({}) },
      text: '喂',
      hostHome: home,
    });
    const directAttempt = (res.attempts || []).find((a) => a.strategy === 'continue-host-session');
    check('[90] 目标是隐藏的主会话 ⇒ 直连那条路被**跳过**（不再每次都先撞一次必然失败）',
      !!directAttempt && directAttempt.skipped === true,
      JSON.stringify((res.attempts || []).map((a) => a.strategy + ':' + (a.skipped ? 'skipped' : a.ok))));
    check('[90] 跳过直连后**直接走中继**，消息一样送得出去',
      res.ok === true && res.mode === 'peer-relay' && sent.length === 1,
      JSON.stringify({ ok: res.ok, mode: res.mode, sent }));
    check('[90] 自动发现的目标**连 visibility 一起落盘**（下次不用再查库）',
      written.length === 1 && written[0].source === 'host-db' && written[0].visibility === 'hidden',
      JSON.stringify(written));
  }

  // ---------- ⑧-② 投递被接受即返回（不等目标会话回完那一轮） ----------
  {
    const st = {
      data: { targetSessionId: 'sess-main' },
      async setRelaySession() {}, async setBunnySession() {}, async setLastDelivery() {},
      async setAutoTargetSession() {},
    };
    const ctx = {
      agent: {
        async sessions() { return { sessions: [] }; },
        async session(id) { return { sessionId: id, agent: 'bunny' }; },
        async agents() { return { agents: [{ name: 'mavis' }, { name: 'bunny' }] }; },
        async create() { return { sessionId: 'mock-relay-90d' }; },
        async run(payload) {
          const prompt = String(payload?.text ?? '');
          if (prompt.startsWith(RELAY_MARKER)) {
            // ⚠️ 目标会话**永远不会回话**（用户问的是「写个脚本」，跑几分钟）。
            return { sessionId: 'mock-relay-90d', turnId: 't90d', status: 'finished', text: 'SEND_TURN_ID=turn-90d' };
          }
          throw new Error('Mini App Agent session was not found');
        },
      },
      signal: fakeSignal(),
    };
    const started = Date.now();
    const res = await deliver({
      context: ctx,
      state: st,
      mirror: { boundSessionId: '', list: () => [], append: async () => ({}) },
      text: '写个脚本',
    });
    const spent = Date.now() - started;
    check('[90] 投递被接受即返回（**不等**目标会话那一轮跑完）',
      res.ok === true && res.mode === 'peer-relay' && spent < 1500,
      JSON.stringify({ ok: res.ok, mode: res.mode, spent }));
    check('[90] 投递结果标成「已送达、还在等回复」',
      res.ok === true && res.awaitingReply === true,
      JSON.stringify({ ok: res.ok, awaitingReply: res.awaitingReply }));
  }

  // ---------- ⑧-③ 回收：超时上限可配置 + 迟到的结果不丢弃 ----------
  {
    check('[90] 回收上限**可配置**（环境变量）',
      reclaimTimeoutMs(undefined, { BUNNY_BALL_RECLAIM_TIMEOUT_MS: '1234' }) === 1234
        && reclaimTimeoutMs(undefined, {}) === RECLAIM_TIMEOUT_MS,
      JSON.stringify({
        env: reclaimTimeoutMs(undefined, { BUNNY_BALL_RECLAIM_TIMEOUT_MS: '1234' }),
        def: RECLAIM_TIMEOUT_MS,
      }));
    check('[90] 回收上限**默认比 25s 宽**（辅助轮自己就要 15~30s）',
      RECLAIM_TIMEOUT_MS >= 60000, String(RECLAIM_TIMEOUT_MS));
    check('[90] 第一次回收的延迟可配置',
      reclaimDelayMs(undefined, { BUNNY_BALL_RECLAIM_DELAY_MS: '77' }) === 77
        && reclaimDelayMs(undefined, {}) === RECLAIM_DELAY_MS, String(RECLAIM_DELAY_MS));
    check('[90] 回收失败要**重试**（节奏可配置）',
      reclaimRetryDelaysMs({ BUNNY_BALL_RECLAIM_RETRY_DELAYS_MS: '10,20' }).join(',') === '10,20'
        && reclaimRetryDelaysMs({}).length >= 2, JSON.stringify(reclaimRetryDelaysMs({})));

    // 真跑一次：辅助轮**晚于上限**才回来 ⇒ 超时，但迟到的结果要交出来。
    const slowCtx = {
      agent: {
        async sessions() { return { sessions: [] }; },
        async session(id) { return { sessionId: id, agent: 'mavis' }; },
        async agents() { return { agents: [{ name: 'mavis' }, { name: 'bunny' }] }; },
        async create() { return { sessionId: 'mock-reclaim-90' }; },
        async run(payload) {
          const prompt = String(payload?.text ?? '');
          if (prompt.startsWith(RECLAIM_MARKER)) {
            await new Promise((r) => setTimeout(r, 150));
            return { sessionId: 'mock-reclaim-90', turnId: 't', status: 'finished', text: 'REPLY=迟到的回复正文' };
          }
          throw new Error('Mini App Agent session was not found');
        },
      },
      signal: fakeSignal(),
    };
    const st = {
      data: { targetSessionId: 'sess-main', reclaimSessionId: 'mock-reclaim-90' },
      async setRelaySession() {}, async setBunnySession() {}, async setLastDelivery() {},
      async setAutoTargetSession() {},
    };
    const late = [];
    const res = await reclaimReply({
      context: slowCtx,
      state: st,
      targetSessionId: 'sess-main',
      turnId: 'turn-x',
      sentText: '写个脚本',
      timeoutMs: 40,
      onLate: (reply) => late.push(reply),
    });
    check('[90] 回收超时时**自己**先返回「没取到」（不假装有回复）',
      res.ok === false && res.reply === '' && res.error === 'reclaim_timeout',
      JSON.stringify({ ok: res.ok, reply: res.reply, error: res.error }));
    await new Promise((r) => setTimeout(r, 260));
    check('[90] 迟到的回收结果**不丢弃**（超时之后照样把回复交出来）',
      late.length === 1 && late[0] === '迟到的回复正文', JSON.stringify(late));
  }

  // ---------- ⑧-④ 假失败气泡：回复已经落窗了 ⇒ 不许再补「没取回来」 ----------
  //
  // ⚠️ **现场的真凶，实测复现 3 次**（本机镜像时间戳）：
  //   同一 turnId 的回复**早就落进小窗了**（比失败提示早 10~17 秒），
  //   回收那一轮超时之后又补了一条「回复没取回来」⇒
  //   用户同时看到「回复」和「没取回来」⇒ 判定「小球不能跟我对话」。
  {
    const landed = [
      { role: 'user', turnId: 'turn-A', text: '写个脚本' },
      { role: 'bunny', turnId: 'turn-A', text: '这是那条回复' },
    ];
    check('[90] 这条 turn 的回复已经在窗口里 ⇒ 判据说「在」（假失败气泡的依据）',
      replyAlreadyMirrored({ list: () => landed }, 'turn-A') === true, '');
    check('[90] 别的 turn 的回复 ⇒ 判据说「不在」',
      replyAlreadyMirrored({ list: () => landed }, 'turn-B') === false, '');
    check('[90] 只有**回复**算（用户自己那条不算）',
      replyAlreadyMirrored({ list: () => [{ role: 'user', turnId: 'turn-C', text: '问' }] }, 'turn-C') === false, '');
    check('[90] 没有 turn id ⇒ 判据说「不在」（宁可不跳过，也不要误跳过）',
      replyAlreadyMirrored({ list: () => landed }, '') === false, '');
    const ssrcA = await readFile(join(pluginRoot, 'miniapp/node/server.mjs'), 'utf8');
    const noteAt = ssrcA.indexOf('async function noteReclaimPending');
    const guardAt = ssrcA.indexOf('replyAlreadyMirrored(mirror, turnId)', noteAt);
    // ⚠️⚠️ **2026-11-27 改口径**：等待/投递提示**不再作为气泡进消息列表**
    //   （老板原话「很突兀，而且很啰嗦」）⇒ 这条路**不许再 mirror.append**，只记日志。
    const fnEnd = ssrcA.indexOf('\n  }', noteAt);
    const fnBody = noteAt >= 0 && fnEnd > noteAt ? ssrcA.slice(noteAt, fnEnd) : '';
    check('[90] 回收那条路**不再往消息列表写气泡**（只记日志）',
      noteAt >= 0 && guardAt > noteAt && fnBody.length > 0 && !fnBody.includes('mirror.append'),
      JSON.stringify({ noteAt, guardAt, fnLen: fnBody.length }));
  }

  // ---------- ⑧-⑤ 超时文案：说清「已送达」，不许说含糊话 ----------
  {
    const dsrc = await readFile(join(pluginRoot, 'miniapp/node/delivery.mjs'), 'utf8');
    const ssrc = await readFile(join(pluginRoot, 'miniapp/node/server.mjs'), 'utf8');
    // ⚠️ **2026-11-27 反转**：等待提示**不再进消息列表** ⇒ 服务端源码里
    //   不该再有那套「已送达，回复还在路上」的长文案（改由输入框那一侧的状态位接管）。
    check('[90] **等待提示不再进消息列表**（「已送达，回复还在路上」整套没了）',
      !ssrc.includes('已送达，回复还在路上'), '');
    check('[90] 回收超时那一句**不再**说「可能已经发出去了」',
      !dsrc.includes('也没返回（已停止等待；那一轮可能还在跑，也可能已经发出去了）'), '');
    check('[90] 回收超时的提示**不再**说「回复没取回来」',
      !ssrc.includes('消息已经送出去了，但回复没取回来'), '');
    check('[90] 整条投递超时的措辞说清「中途可能已经送出去了」（不是含糊的「话可能已经发出去了」）',
      dsrc.includes('中途可能已经送出去了') && !dsrc.includes('话可能已经发出去了'), '');
    check('[90] 辅助轮没取到时要说「reply_not_ready / reclaim_timeout」（不是一句看不懂的 status）',
      dsrc.includes('reply_not_ready') && dsrc.includes('reclaim_timeout'), '');
  }

  // =========================================================
  // ⑨ 「零手工」三件套（A / B / C）+ F1 / F2（2026-11-27）
  // =========================================================
  //
  // ⚠️ **这一组的验收口径就是用户那句原话**：
  //   「怎么让它到新环境之后，自动获取到 id 并且跑通功能，
  //     而不是让人拿到之后，还得手动修一遍」
  //   ⇒ A = 连不上时点一下就能继续（不用配 id）
  //   ⇒ B = 候选器列得出 hidden 的主会话（不用手填 id）
  //   ⇒ C = 服务端定期重跑 ⇒ 浮窗自动接上（不用重启）
  //   ⇒ F1/F2 = 兜底写回不丢 visibility；升级时把「别人的写死 id」判成失效并清掉

  // ---------- ⑨-① A：目标为空 + 已有「自己那条会话」⇒ 消息进那条会话 ----------
  {
    const agent = makeHostMockAgent({ owned: ['own-91'] });
    const ctx = { agent, signal: fakeSignal() };
    const st = {
      data: { targetSessionId: '', bunnySessionId: 'own-91' },
      async setRelaySession() {}, async setBunnySession() {}, async setLastDelivery() {},
      async setAutoTargetSession() {},
    };
    const emptyHome = await mkdtemp(join(tmpdir(), 'bunny-ball-91-nohome-'));
    const res = await deliver({
      context: ctx,
      state: st,
      mirror: { boundSessionId: '', list: () => [], append: async () => ({}) },
      text: '喂',
      hostHome: emptyHome,
    });
    check('[91] A：目标为空但已有「自己那条会话」⇒ 消息**真的进那条会话**（不再早退 not-connected）',
      res.ok === true && res.mode === 'bunny-agent-session' && res.sessionId === 'own-91',
      JSON.stringify({ ok: res.ok, mode: res.mode, sid: res.sessionId, reason: res.reason }));
    check('[91] A：那条会话**明确标成降级**（不是用户的主对话）',
      res.degraded === true
        && /不是/.test(String(res.degradedReason || ''))
        && /主对话/.test(String(res.degradedReason || '')),
      String(res.degradedReason || ''));
    check('[91] A：消息**真的发进了那条会话**（不是只在返回值里说得好听）',
      agent.calls.run.some((r) => r.payload.sessionId === 'own-91' && r.payload.text === '喂'),
      JSON.stringify(agent.calls.run.map((r) => r.payload.sessionId)));
    await rm(emptyHome, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }

  // ---------- ⑨-② A：目标为空且没有自有会话 ⇒ 仍报未连接，且**不偷偷建会话** ----------
  {
    const agent = makeHostMockAgent();
    const ctx = { agent, signal: fakeSignal() };
    const st = {
      data: { targetSessionId: '', bunnySessionId: '' },
      async setRelaySession() {}, async setBunnySession() {}, async setLastDelivery() {},
      async setAutoTargetSession() {},
    };
    const emptyHome = await mkdtemp(join(tmpdir(), 'bunny-ball-91-nohome2-'));
    const res = await deliver({
      context: ctx,
      state: st,
      mirror: { boundSessionId: '', list: () => [], append: async () => ({}) },
      text: '喂',
      hostHome: emptyHome,
    });
    check('[91] A：目标为空且没有自有会话 ⇒ 仍然如实报「未连接」（不静默另开一条假会话）',
      res.ok === false && res.mode === 'not-connected',
      JSON.stringify({ ok: res.ok, mode: res.mode, reason: res.reason }));
    check('[91] A：「未连接」的说法要**给出下一步**（点一下继续）',
      /点一下/.test(String(res.reason || '')), String(res.reason || ''));
    check('[91] A：投递链路**没有偷偷建会话**（建会话只能由用户点一下触发）',
      agent.calls.create.length === 0, JSON.stringify(agent.calls.create));
    await rm(emptyHome, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }

  // ---------- ⑨-③ A：服务端 /api/connect ⇒ 自建 + 投递 + 标注「另开会话」 ----------
  {
    const home = await makeFakeHost();
    const agent = makeHostMockAgent();
    const srv = await startFakeServer({ home, agent });
    try {
      const res = await fetch(srv.base + '/api/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '你好' }),
      });
      const data = await res.json();
      check('[91] A：点一下「连不上，点一下继续」⇒ 服务端**自建了一条 Bunny 会话**',
        res.status === 200 && agent.calls.create.length === 1
          && agent.calls.create[0].opts && agent.calls.create[0].opts.agent === 'bunny',
        JSON.stringify(agent.calls.create));
      check('[91] A：自建的那条会话**真的收到了消息**（不是静默失败）',
        agent.calls.run.some((r) => r.payload.sessionId === data.sessionId && r.payload.text === '你好'),
        JSON.stringify(agent.calls.run.map((r) => ({
          sid: r.payload.sessionId,
          t: String(r.payload.text || '').slice(0, 12),
        }))));
      check('[91] A：状态**明确标注「另开会话、不是主对话」**',
        data.degraded === true
          && /不是/.test(String(data.degradedReason || ''))
          && /主对话/.test(String(data.degradedReason || '')),
        JSON.stringify({ degraded: data.degraded, reason: data.degradedReason }));
      const snap = await (await fetch(srv.base + '/api/state')).json();
      check('[91] A：状态快照里标出「现在走的是自己那条会话」',
        snap.delivery.ownSession === true && snap.delivery.ownSessionId === data.sessionId,
        JSON.stringify({ ownSession: snap.delivery.ownSession, id: snap.delivery.ownSessionId }));
      check('[91] A：存档里记下了那条会话（下次投递直接用）',
        snap.state.bunnySessionId === data.sessionId, String(snap.state.bunnySessionId));
    } finally {
      await srv.stop();
      await new Promise((r) => setTimeout(r, 250)); // ⚠️ 等落盘队列写完（否则删目录会撞 ENOTEMPTY）
      await rm(home.root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  }

  // ---------- ⑨-③b /api/connect 也要过权限闸门（不许开后门） ----------
  //
  // ⚠️ **这条是补漏**：/api/send、指令通道、MCP 三条投递路都过 gateDelivery，
  //   新加的 /api/connect 一开始**绕过了** ⇒ 它就是个绕过闸门的后门。
  {
    const home = await makeFakeHost();
    await mkdir(home.dataDir, { recursive: true });
    await writeFile(join(home.dataDir, 'state.json'), JSON.stringify({
      version: 1, targetSessionId: '', settings: { permissionMode: 'ask' },
    }), 'utf8');
    const agent = makeHostMockAgent();
    const srv = await startFakeServer({ home, agent });
    try {
      const res = await fetch(srv.base + '/api/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '这句话要过闸门' }),
      });
      const data = await res.json();
      check('[91] A：/api/connect **也过权限闸门**（「主动询问」档 ⇒ 不投递，先问）',
        res.status === 409 && data.error === 'needs_approval' && !!data.pendingId,
        JSON.stringify({ status: res.status, error: data.error, pendingId: data.pendingId }));
      check('[91] A：被闸门拦下时**一条消息都没投出去**',
        agent.calls.run.length === 0, JSON.stringify(agent.calls.run.map((r) => r.payload.sessionId)));
      const pend = await (await fetch(srv.base + '/api/pending')).json();
      check('[91] A：被拦下的那条**落在待确认里**（用户点确认才会投）',
        Array.isArray(pend.deliveries) && pend.deliveries.length === 1
          && pend.deliveries[0].text === '这句话要过闸门',
        JSON.stringify(pend.deliveries));
    } finally {
      await srv.stop();
      await rm(home.root, { recursive: true, force: true });
    }
  }

  // ---------- ⑨-④ B：候选器列得出 hidden 的主会话 ----------
  {
    const home = await makeFakeHost({
      agents: [{ name: 'bunny', mainSessionId: 'main-91' }],
      sessions: [{ sessionId: 'main-91', title: 'Main', visibility: 'hidden' }],
    });
    const agent = makeHostMockAgent();
    const srv = await startFakeServer({ home, agent });
    try {
      const t = await (await fetch(srv.base + '/api/target')).json();
      const mainCandidate = (t.candidates || []).find((c) => c.sessionId === 'main-91');
      check('[91] B：候选器**列得出 hidden 的主会话**（宿主自己是不列举它的）',
        !!mainCandidate, JSON.stringify(t.candidates));
      check('[91] B：主会话候选**标注成「你正在用的主对话」**',
        !!mainCandidate && mainCandidate.main === true
          && /你正在用的主对话/.test(String(mainCandidate.note || '')),
        JSON.stringify(mainCandidate));
      check('[91] B：候选里**没有**空 id / 假 id（只列真的）',
        (t.candidates || []).every((c) => typeof c.sessionId === 'string' && c.sessionId.length > 0),
        JSON.stringify((t.candidates || []).map((c) => c.sessionId)));
    } finally {
      await srv.stop();
      await new Promise((r) => setTimeout(r, 250)); // ⚠️ 等落盘队列写完（否则删目录会撞 ENOTEMPTY）
    }

    // ⚠️⚠️ **反例场景（这条才是 B 的真判据）**：
    //   上面那三条在「当前目标**就是**主会话」时也能过 ⇒ **会被别的路径兜住** ⇒ 假绿。
    //   ⇒ 这里**另起一套服务**，**启动前**把目标钉到**另一条**会话上
    //     ⇒ 当前目标 ≠ 主会话 ⇒ 候选里还能出现 main-91
    //     ⇒ 只可能是 **host-db 那条腿**出的力（拔掉那条腿，这条必须失败）。
    {
      const home2 = await makeFakeHost({
        agents: [{ name: 'bunny', mainSessionId: 'main-91' }],
        sessions: [
          { sessionId: 'main-91', title: 'Main', visibility: 'hidden' },
          { sessionId: 'other-91', title: '另一条会话', visibility: 'visible' },
        ],
      });
      await mkdir(home2.dataDir, { recursive: true });
      await writeFile(join(home2.dataDir, 'state.json'), JSON.stringify({
        version: 1, targetSessionId: 'other-91', targetAuto: false, targetSource: 'manual',
      }), 'utf8');
      const agent2 = makeHostMockAgent();
      const srv2 = await startFakeServer({ home: home2, agent: agent2 });
      try {
        const t2 = await (await fetch(srv2.base + '/api/target')).json();
        const mainCandidate2 = (t2.candidates || []).find((c) => c.sessionId === 'main-91');
        check('[91] B：当前目标是**别的**会话时，hidden 的主会话**仍然**列在候选里（host-db 那条腿在出力）',
          !!mainCandidate2 && mainCandidate2.main === true,
          JSON.stringify({ target: t2.target, candidates: t2.candidates }));
        check('[91] B：而且它和「当前目标」是**两条不同的**（不是同一条换了个标签）',
          !!mainCandidate2 && mainCandidate2.sessionId !== String(t2.target.sessionId || ''),
          JSON.stringify({ current: t2.target.sessionId, candidate: mainCandidate2 && mainCandidate2.sessionId }));
      } finally {
        await srv2.stop();
        await rm(home2.root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
      }
    }
    await rm(home.root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }

  // ---------- ⑨-⑤ C：定期重跑发现 ⇒ 浮窗自动接上 ----------
  //
  // ⚠️ **三种场景一起测**（少一条就可能被别的路径兜住 ⇒ 假绿）：
  //   ① deps 注入间隔 ⇒ 定时器真的会跑
  //   ② 只给环境变量（走默认值那条路）⇒ 默认接线也是通的
  //   ③ **间隔 = 0 ⇒ 必须真的不重跑**（这条是「假绿」的照妖镜：
  //      如果关掉定时器也能重跑，那 ①② 测到的就不是定时器的功劳）
  {
    const scenario = async ({ deps = {}, env = null, waitMs = 6000 }) => {
      const home = await makeFakeHost();
      const agent = makeHostMockAgent();
      const prev = process.env.BUNNY_BALL_TARGET_REDISCOVER_MS;
      if (env === null) delete process.env.BUNNY_BALL_TARGET_REDISCOVER_MS;
      else process.env.BUNNY_BALL_TARGET_REDISCOVER_MS = String(env);
      const srv = await startFakeServer({ home, agent, deps });
      const sseEvents = [];
      const sseAbort = new AbortController();
      const sseTask = (async () => {
        try {
          const res = await fetch(srv.base + '/api/events', { signal: sseAbort.signal });
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            buf += decoder.decode(chunk.value, { stream: true });
            let idx = buf.indexOf('\n\n');
            while (idx >= 0) {
              const frame = buf.slice(0, idx);
              buf = buf.slice(idx + 2);
              const ev = /event:\s*([^\n]+)/.exec(frame);
              const data = /data:\s*([\s\S]*)$/.exec(frame);
              sseEvents.push({ event: ev ? ev[1].trim() : '', data: data ? data[1] : '' });
              idx = buf.indexOf('\n\n');
            }
          }
        } catch {
          /* abort 了，正常 */
        }
      })();
      try {
        const before = await (await fetch(srv.base + '/api/state')).json();
        // 订阅已经连上（浮窗就是靠这条 SSE 更新画面的）⇒ 记下这一刻有几帧。
        await new Promise((r) => setTimeout(r, 200));
        const framesBefore = sseEvents.length;
        // 现在「用户在本机打开了 Bunny」⇒ 宿主库里出现那条主会话。
        await insertHostMainSession(home.dbPath, 'main-91');
        let after = null;
        const rounds = Math.max(4, Math.ceil(waitMs / 150));
        for (let i = 0; i < rounds; i += 1) {
          await new Promise((r) => setTimeout(r, 150));
          after = await (await fetch(srv.base + '/api/state')).json();
          if (after.state.targetSessionId === 'main-91') break;
        }
        const later = sseEvents.slice(framesBefore);
        return {
          before,
          after,
          sseStateWithTarget: later.some((e) => e.event === 'state' && e.data.includes('main-91')),
          sseCount: later.length,
        };
      } finally {
        sseAbort.abort();
        await sseTask;
        await srv.stop();
      await new Promise((r) => setTimeout(r, 250)); // ⚠️ 等落盘队列写完（否则删目录会撞 ENOTEMPTY）
        if (prev === undefined) delete process.env.BUNNY_BALL_TARGET_REDISCOVER_MS;
        else process.env.BUNNY_BALL_TARGET_REDISCOVER_MS = prev;
        await rm(home.root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
      }
    };

    const s1 = await scenario({ deps: { targetRediscoverMs: 250 } });
    check('[91] C：一开始没有目标 ⇒ 如实报「未连接」', !s1.before.target.sessionId,
      JSON.stringify(s1.before.target));
    // ⚠️⚠️ **别拿 target.sessionId 当判据**（2026-11-27 · 照妖镜）：
    //   /api/state 的快照**自己就会**解析目标（snapshot → resolveEffectiveTarget）
    //   ⇒ 即使定时器被关掉，它照样查得到 ⇒ 用它当判据 = **假绿**（负向注入已实测）。
    //   ⇒ 真判据是这两条：**落盘**（state.targetSessionId）和**广播**（SSE state 帧）——
    //     这两件只有定时器那条腿会做。
    check('[91] C：命中的目标**落盘**（下次不用再查库）—— 这条只有定时器那条腿会做',
      !!s1.after && s1.after.state.targetSessionId === 'main-91' && s1.after.state.targetAuto === true,
      JSON.stringify(s1.after && { id: s1.after.state.targetSessionId, auto: s1.after.state.targetAuto }));
    check('[91] C：并且**广播了 state**（浮窗不用刷新就能看到）',
      s1.sseStateWithTarget === true, 'later_frames=' + s1.sseCount);

    const s2 = await scenario({ env: '250' });
    check('[91] C：走**环境变量**那条路（默认接线）也一样会重跑并接上',
      !!s2.after && s2.after.state.targetSessionId === 'main-91'
        && s2.sseStateWithTarget === true,
      JSON.stringify(s2.after && { id: s2.after.state.targetSessionId, sse: s2.sseStateWithTarget }));

    const s3 = await scenario({ deps: { targetRediscoverMs: 0 } });
    check('[91] C：间隔设成 0 ⇒ **真的不重跑**（照妖镜：证明上面两条测的是定时器的功劳）',
      !!s3.after && s3.after.state.targetSessionId !== 'main-91',
      JSON.stringify(s3.after && { id: s3.after.state.targetSessionId, sse: s3.sseStateWithTarget }));
  }

  // ---------- ⑨-⑥ F1：②.5 兜底写回连 visibility 一起写 ----------
  {
    const home = await makeFakeHost({
      agents: [{ name: 'bunny', mainSessionId: 'main-91' }],
      sessions: [{ sessionId: 'main-91', title: 'Main', visibility: 'hidden' }],
    });
    const written = [];
    const st = {
      data: { targetSessionId: 'dead-91' },
      async setRelaySession() {}, async setBunnySession() {}, async setLastDelivery() {},
      async setAutoTargetSession(id, source, visibility) { written.push({ id, source, visibility }); },
    };
    const agent = makeHostMockAgent({ relayFailsFor: 'dead-91' });
    const ctx = { agent, signal: fakeSignal() };
    const res = await deliver({
      context: ctx,
      state: st,
      mirror: { boundSessionId: '', list: () => [], append: async () => ({}) },
      text: '喂',
      hostHome: home.root,
    });
    check('[91] F1：目标投不进去 ⇒ 兜底改投自动发现的那条（hidden 的主会话）',
      res.ok === true && res.sessionId === 'main-91',
      JSON.stringify((res.attempts || []).map((a) => a.strategy)));
    check('[91] F1：兜底写回**连 visibility 一起写**（不然下次又去撞必然失败的直连）',
      written.length === 1 && written[0].id === 'main-91' && written[0].visibility === 'hidden',
      JSON.stringify(written));
    await rm(home.root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }

  // ---------- ⑨-⑦ F2：升级后失效的固定目标 ⇒ 判为失效 + 清掉 + 重走自动发现 ----------
  {
    const home = await makeFakeHost({
      agents: [{ name: 'bunny', mainSessionId: 'main-91' }],
      sessions: [{ sessionId: 'main-91', title: 'Main', visibility: 'hidden' }],
    });
    await mkdir(home.dataDir, { recursive: true });
    // ⚠️ 模拟「从 1.0.0 升级」：存档里躺着一条**别的机器**的会话 id。
    await writeFile(join(home.dataDir, 'state.json'), JSON.stringify({
      version: 1, targetSessionId: 'stale-91', targetAuto: false, targetSource: 'manual',
    }), 'utf8');
    const agent = makeHostMockAgent();
    const srv = await startFakeServer({ home, agent });
    try {
      await new Promise((r) => setTimeout(r, 800));
      const t = await (await fetch(srv.base + '/api/target')).json();
      check('[91] F2：升级后那条**本机根本不存在**的会话被判为「失效目标」并清掉',
        !!(t.stale && t.stale.sessionId === 'stale-91'), JSON.stringify(t.stale));
      check('[91] F2：清掉之后**重走自动发现**（连上了本机自己的主会话）',
        !!(t.target && t.target.sessionId === 'main-91'), JSON.stringify(t.target));
      const saved = JSON.parse(await readFile(join(home.dataDir, 'state.json'), 'utf8'));
      // ⚠️ **判据是「它不再当生效目标」**，不是「存档里一个字节都不许提到它」——
      //   targetStale 那条**留痕**就是要记住「清掉的是哪一条」。
      check('[91] F2：失效目标**不再**是生效目标（不许当成「用户手动固定的」继续用）',
        saved.targetSessionId !== 'stale-91' && saved.targetAuto === false
          && saved.targetStale && saved.targetStale.sessionId === 'stale-91',
        JSON.stringify({
          id: saved.targetSessionId,
          auto: saved.targetAuto,
          stale: saved.targetStale,
        }));
    } finally {
      await srv.stop();
      await new Promise((r) => setTimeout(r, 250)); // ⚠️ 等落盘队列写完（否则删目录会撞 ENOTEMPTY）
      await rm(home.root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  }

  // ---------- ⑨-⑧ F2 反向：判不出来 ⇒ **不许**清用户钉的会话 ----------
  {
    const home = await makeFakeHost({ withDb: false });   // 宿主库读不到
    await mkdir(home.dataDir, { recursive: true });
    await writeFile(join(home.dataDir, 'state.json'), JSON.stringify({
      version: 1, targetSessionId: 'pinned-91', targetAuto: false, targetSource: 'manual',
    }), 'utf8');
    const agent = makeHostMockAgent();
    const srv = await startFakeServer({ home, agent });
    try {
      await new Promise((r) => setTimeout(r, 800));
      const t = await (await fetch(srv.base + '/api/target')).json();
      check('[91] F2 反向：宿主库**判不出来**时**不许清**用户钉的会话',
        !!(t.target && t.target.sessionId === 'pinned-91') && !(t.stale && t.stale.sessionId),
        JSON.stringify({ target: t.target, stale: t.stale }));
    } finally {
      await srv.stop();
      await new Promise((r) => setTimeout(r, 250)); // ⚠️ 等落盘队列写完（否则删目录会撞 ENOTEMPTY）
      await rm(home.root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    }
  }

  // ---------- ⑨-⑨ 客户端护栏（A/B 的入口 + 状态词优先级 + 未读落地即清） ----------
  {
    const html = await readFile(join(pluginRoot, 'miniapp/client/index.html'), 'utf8');
    check('[91] 客户端有**可点**的「连不上，点一下继续」入口',
      html.includes('id="connectBar"') && html.includes("post('/api/connect'"), '');
    check('[91] 目标选择器里「未连上」那行**不再**是 disabled（能点）',
      !/id: 'none',[\s\S]{0,200}disabled: true/.test(html), '');
    check('[91] 状态词「另开会话」排在「未连接」**前面**（点过之后不许还显示未连接）',
      html.indexOf("word = '另开会话'") > 0
        && html.indexOf("word = '另开会话'") < html.indexOf("word = '未连接'"), '');
    check('[91] 候选列表渲染**用上了**「你正在用的主对话」这个标注',
      html.includes('note: c.note ||'), '');
    check('[91] 消息**真正落到浮窗**就清未读（不再只靠点开才清）',
      /addEventListener\('mirror'[\s\S]{0,400}clearUnreadNow\(\)/.test(html), '');
  }
}

/**
 * 单独跑这个文件时的入口。
 */
const selfPath = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === resolve(selfPath)) {
  let passed = 0;
  let failed = 0;
  const check = (name, ok, detail = '') => {
    if (ok) {
      passed += 1;
      console.log('  ✓ ' + name + (detail ? ' — ' + detail : ''));
    } else {
      failed += 1;
      console.log('  ✗ ' + name + (detail ? ' — ' + detail : ''));
    }
  };
  console.log('\n[90] 换用户换机器：目标自动发现 / 兜底落盘 / 降级投递可辨识');
  await runTargetChecks(check);
  console.log('\n结果：通过 ' + passed + ' 项，失败 ' + failed + ' 项');
  process.exit(failed === 0 ? 0 : 1);
}