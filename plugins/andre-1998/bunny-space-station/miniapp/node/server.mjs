// @ts-check
// Bunny 空间站面板入口：只读呈现 Bunny 真实干过和正在干的事。
// 数据全部来自 Bunny 自己的两座 SQLite 与 spaces 镜像；面板不写 Bunny 任何东西。

import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { BunnyData, SourceError, dayKeyOf } from './bunny-db.mjs';
import { createTasks, TASK_STATES } from './tasks.mjs';
import { createMirror } from './mirror.mjs';
import { createNeeds } from './needs.mjs';
import { createCalendar } from './calendar.mjs';
import { createSearch } from './search.mjs';
import { createFiles, fileError, mimeOf } from './files.mjs';
import { FACT_ROOT_LAYOUT, STATION_DATA_DIR } from './paths.mjs';
import { checkWorkspace, pickFolder } from './workspace.mjs';
import { createPublicSessions, provenanceTable, SOURCE_INTERNAL, SOURCE_PUBLIC } from './public-sessions.mjs';

const MAX_BODY_BYTES = 256 * 1024;
const MAX_INFLIGHT = 8;

const STATIC_FILES = {
  '/dashboard': 'index.html',
  '/app.css': 'app.css',
  '/app.js': 'app.js',
  '/ask.js': 'ask.js',
  '/views.js': 'views.js',
  '/stack.js': 'stack.js',
  '/links.js': 'links.js',
};

class Semaphore {
  constructor(limit) {
    this.limit = limit;
    this.active = 0;
  }

  async run(task) {
    if (this.active >= this.limit) {
      const error = new Error('当前请求较多，请稍后再试');
      error.code = 'BUSY';
      error.status = 429;
      throw error;
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
    }
  }
}

/** 宿主会采样 stdout 带走路径：面板日志一律走 context.logger，不走 console。 */
function silenceConsole() {
  console.log = () => {};
  console.info = () => {};
  console.warn = () => {};
  console.debug = () => {};
  console.error = () => {};
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  response.end(body);
}

function sendError(response, error) {
  const status = error && error.status ? error.status : 500;
  const code = error && error.code ? String(error.code) : 'INTERNAL_ERROR';
  const message = error && error.message ? String(error.message) : '内部错误';
  sendJson(response, status, { error: { code, message } });
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error('请求体过大');
      error.code = 'BODY_TOO_LARGE';
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('请求体不是合法 JSON');
    error.code = 'BAD_JSON';
    error.status = 400;
    throw error;
  }
}

function badRequest(message) {
  const error = new Error(message);
  error.code = 'INVALID_ARGUMENTS';
  error.status = 400;
  return error;
}

function todayKey() {
  return dayKeyOf(Date.now());
}

async function readPrefs(dataDir) {
  try {
    const text = await fs.readFile(path.join(dataDir, '面板偏好.json'), 'utf8');
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writePrefs(dataDir, patch) {
  const current = await readPrefs(dataDir);
  const next = { ...current, ...patch, updated_at: new Date().toISOString() };
  const file = path.join(dataDir, '面板偏好.json');
  const tmp = file + '.tmp';
  await fs.writeFile(tmp, JSON.stringify(next, null, 2), 'utf8');
  await fs.rename(tmp, file);
  return next;
}

export async function start(context) {
  silenceConsole();
  const dataDir = context.dataDir;
  await fs.mkdir(dataDir, { recursive: true });

  // 记账通道靠这个戳定位面板的数据目录（不靠猜）；写不了就如实记一条警告，面板照常起。
  try {
    await fs.writeFile(path.join(dataDir, '面板.json'), JSON.stringify({
      data_dir: dataDir,
      plugin_id: context.pluginId || 'bunny-space-station',
      started_at: new Date().toISOString(),
    }, null, 2), 'utf8');
  } catch (error) {
    context.logger.warn(`station.stamp_failed: ${error && error.message ? error.message : error}`);
  }

  const data = new BunnyData({ home: process.env.BUNNY_STATION_HOME });
  const mirror = createMirror(data);
  // 公开 API 会话源当主路径，宿主内部表只做兜底 —— 顺序不能反。
  const publicSessions = createPublicSessions(context);
  const tasks = createTasks(data, mirror, publicSessions);
  const needs = createNeeds(data, tasks);
  const calendar = createCalendar(data, tasks);
  const search = createSearch(data, tasks, () => context.agent);
  const files = createFiles({ tasks, mirror, calendar });
  const gate = new Semaphore(MAX_INFLIGHT);
  let lastSearch = { at: null, mode: null, note: null };

  // 名册先拉一次，后面按 TTL 续。拉不到也不影响启动：公开 API 不可用时内部表兜底。
  publicSessions.refresh().catch(() => {});

  /** 数据源不可用时如实报 503，页面据此显示「读不到」而不是空列表。 */
  function sourceUnavailable(error) {
    return {
      status: 503,
      body: {
        error: { code: 'SOURCE_UNAVAILABLE', message: error && error.message ? String(error.message) : '数据源不可用' },
        sources: data.status(),
      },
    };
  }

  /** 产物路径只认面板自己列出来的那几条；命中不了就是 404，不做任意路径代理。 */
  function fileTarget(scope, id, wanted) {
    if (!scope || !id || !wanted) throw badRequest('缺少 scope / id / path');
    const hit = files.resolve(String(scope), String(id), String(wanted));
    if (!hit) throw fileError(404, 'NOT_ALLOWED', '这个路径不在面板列出的产物里');
    return hit;
  }

  /** 宿主工具清单：设置页要知道这个宿主到底给不给得动 tool:call。 */
  function toolItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = raw.name || raw.tool || raw.id || '';
    if (!name) return null;
    return {
      name: String(name),
      tool: raw.tool ? String(raw.tool) : String(name),
      kind: raw.kind ? String(raw.kind) : (raw.type ? String(raw.type) : 'tool'),
      server: raw.server ? String(raw.server) : (raw.server_name ? String(raw.server_name) : null),
      description: raw.description ? String(raw.description) : '',
    };
  }

  async function loadHostTools() {
    const tool = context.tool;
    if (!tool || typeof tool.list !== 'function') {
      return { ok: false, tools: [], partial: false, error: '这个宿主没有暴露工具清单接口' };
    }
    let raw = null;
    try {
      raw = await tool.list();
    } catch (error) {
      const message = error && error.message ? String(error.message) : '读取工具列表失败';
      const denied = Boolean(error && error.code === 'NOT_PERMITTED') || /NOT_PERMITTED|not permitted/i.test(message);
      return {
        ok: false,
        tools: [],
        partial: false,
        error: denied ? '这个宿主未声明 tool:call 权限，读不到工具列表' : message,
      };
    }
    const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.tools) ? raw.tools : []);
    const tools = list.map(toolItem).filter(Boolean);
    return { ok: true, tools, partial: Boolean(raw && raw.partial), error: null };
  }

  /** 工具清单缓存 30 秒：设置页刷新别把宿主问麻了。宿主换了工具对象就重新问。 */
  let hostToolsCache = { at: 0, value: null, tool: null };
  async function hostTools() {
    const tool = context.tool;
    if (hostToolsCache.value && hostToolsCache.tool === tool && Date.now() - hostToolsCache.at < 30000) {
      return hostToolsCache.value;
    }
    const value = await loadHostTools();
    hostToolsCache = { at: Date.now(), value, tool };
    return value;
  }

  /**
   * 找插件自带的记账通道工具。
   * 名字由宿主给（可能加前缀或去重），所以按 server + tool 认，不硬编码。
   */
  async function findStationTool(toolName) {
    const list = await hostTools();
    if (!list.ok) return null;
    return list.tools.find((item) => item.tool === toolName && String(item.server || '').includes('bunny-station')) || null;
  }

  /**
   * 直接调插件自带 MCP 的入驻工具 —— 这是 Bunny 侧那条通道本身的实现，
   * 不经过模型、不受额度与限流影响。宿主第一次会让用户确认一次（Always allow 只发给本面板）。
   */
  async function stationSetupTool(workspace, signal) {
    const tool = context.tool;
    if (!tool || typeof tool.call !== 'function' || typeof tool.list !== 'function') {
      const error = new Error('这个宿主没有暴露工具调用接口，面板没法直接入驻');
      error.code = 'HOST_TOOL_UNAVAILABLE';
      error.status = 501;
      throw error;
    }
    const hit = await findStationTool('station_setup');
    if (!hit) {
      const error = new Error('宿主没有登记 station_setup 这个工具：记账通道可能没启用');
      error.code = 'STATION_TOOL_MISSING';
      error.status = 501;
      throw error;
    }
    let raw = null;
    try {
      raw = await tool.call(hit.name, { workspace }, signal ? { signal } : undefined);
    } catch (error) {
      const code = error && error.code ? String(error.code) : 'TOOL_CALL_FAILED';
      const message = error && error.message ? String(error.message) : '调用入驻工具失败';
      const wrapped = new Error(message);
      wrapped.code = code;
      wrapped.status = code === 'PERMISSION_DENIED' || code === 'TOOL_APPROVAL_REQUIRED' ? 403 : 502;
      wrapped.permissions = error && error.permissions ? error.permissions : null;
      throw wrapped;
    }
    // MCP 结果：{ kind:'mcp', isError, content }，工具自负的失败也在 content 里。
    const text = Array.isArray(raw && raw.content)
      ? raw.content.filter((item) => item && item.type === 'text').map((item) => item.text).join('\n')
      : '';
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    if (raw && raw.isError) {
      const error = new Error(parsed && parsed.error ? String(parsed.error) : (text || '入驻工具报错'));
      error.code = 'STATION_SETUP_FAILED';
      error.status = 502;
      throw error;
    }
    return { tool: hit.name, result: parsed, text };
  }

  /**
   * 启动自检：把「面板进程这一侧到底拿到了什么」写成一份文件。
   *
   * 为什么要写文件：面板开在独立窗口里时，人看不到 Node 侧的状态；出问题时只能靠这份
   * 记录说清楚是哪一环断了（宿主没给工具接口 / 工具没登记 / 数据源读不到），而不是猜。
   * 只读：不调工具、不写工作空间，只问一次清单。
   */
  async function writeSelfCheck() {
    const report = { at: new Date().toISOString(), host: {}, station_tool: null };
    try {
      const tool = context.tool;
      report.host.tool = {
        list: typeof (tool && tool.list) === 'function',
        call: typeof (tool && tool.call) === 'function',
      };
      if (report.host.tool.list) {
        const list = await hostTools();
        report.host.tools_ok = list.ok;
        report.host.tools_total = list.tools.length;
        report.host.tools_error = list.error || null;
        const hit = list.tools.find((item) => item.tool === 'station_setup');
        report.station_tool = hit ? { name: hit.name, server: hit.server } : null;
      }
    } catch (error) {
      report.host.error = error && error.message ? String(error.message) : 'unknown';
    }
    // 宿主公开的会话 API 到底给不给用、给多少：这是决定面板能不能不碰宿主内部表的关键。
    try {
      const session = context.session;
      report.host.session = {
        list: typeof (session && session.list) === 'function',
        get: typeof (session && session.get) === 'function',
        observe: typeof (session && session.observe) === 'function',
      };
      if (report.host.session.get) {
        try {
          const detail = await session.get();
          report.host.session.current_chat = detail ? {
            sessionId: detail.sessionId, title: detail.title || null, agent: detail.agent || null,
            status: detail.status || null, has_model: Boolean(detail.model),
            last_text_len: detail.lastAssistantText ? String(detail.lastAssistantText).length : 0,
            keys: Object.keys(detail).sort(),
          } : null;
        } catch (error) {
          report.host.session.current_chat_error = error && error.message ? String(error.message) : 'unknown';
        }
      }
      if (report.host.session.list) {
        // 宿主刚起来时会回「Mini App Agent is unavailable」，重试几次再下结论。
        let rows = null;
        let listError = null;
        for (let attempt = 0; attempt < 5; attempt += 1) {
          try {
            const listed = await session.list();
            rows = listed && Array.isArray(listed.sessions) ? listed.sessions : [];
            break;
          } catch (error) {
            listError = error && error.message ? String(error.message) : 'unknown';
            await new Promise((resolve) => setTimeout(resolve, 1500));
          }
        }
        if (rows === null) {
          report.host.session.list_error = listError;
        } else {
          report.host.session.count = rows.length;
          report.host.session.sample = rows.slice(0, 2).map((row) => ({
            sessionId: row.sessionId,
            title: row.title || null,
            agent: row.agent || null,
            status: row.status || null,
            keys: Object.keys(row).sort(),
          }));
          report.host.session.agents = [...new Set(rows.map((row) => row.agent).filter(Boolean))];
          // 全部 id 存下来，好跟宿主内部表逐条比覆盖率。
          report.host.session.ids = rows.map((row) => row.sessionId);
          // 单个会话能拿到什么：有没有回复正文，决定「任务详情里的原话」能不能走公开 API。
          if (report.host.session.get && rows.length) {
            try {
              const one = await session.get(rows[0].sessionId);
              report.host.session.one = one ? {
                sessionId: one.sessionId,
                agent: one.agent || null,
                status: one.status || null,
                has_model: Boolean(one.model),
                last_text_len: one.lastAssistantText ? String(one.lastAssistantText).length : 0,
                last_text_head: one.lastAssistantText ? String(one.lastAssistantText).slice(0, 120) : null,
                keys: Object.keys(one).sort(),
              } : null;
            } catch (error) {
              report.host.session.one_error = error && error.message ? String(error.message) : 'unknown';
            }
          }
        }
      }
    } catch (error) {
      report.host.session_error = error && error.message ? String(error.message) : 'unknown';
    }
    try { report.sources = data.status(); } catch { report.sources = null; }
    try { report.station = await stationStatus(); } catch { report.station = null; }
    // 对话名册的载荷跟路由共用一份：自检里看到的就是页面上会渲染的。
    try { report.conversations = await conversationsPayload(5); } catch { report.conversations = null; }
    try {
      await fs.writeFile(path.join(dataDir, '自检.json'), JSON.stringify(report, null, 2), 'utf8');
    } catch { /* 自检写不出来也不该拖住面板启动 */ }
  }

  /**
   * 入驻状态：只读。
   * 绝不建目录也不写文件 —— 缺什么就说什么，让人去补。
   */
  async function stationStatus() {
    let binding = null;
    try {
      binding = JSON.parse(await fs.readFile(path.join(dataDir, '绑定.json'), 'utf8'));
    } catch {
      binding = null;
    }
    const rawWorkspace = binding && typeof binding.workspace === 'string' ? binding.workspace.trim() : '';
    const bound = Boolean(rawWorkspace);
    const workspace = bound ? path.resolve(rawWorkspace) : null;
    const factRoot = workspace ? path.join(workspace, STATION_DATA_DIR) : null;
    let factRootExists = false;
    const recordDirs = [];
    if (factRoot) {
      const stat = await fs.lstat(factRoot).catch(() => null);
      factRootExists = Boolean(stat && stat.isDirectory());
      if (factRootExists) {
        for (const dir of FACT_ROOT_LAYOUT) {
          const sub = await fs.lstat(path.join(factRoot, dir)).catch(() => null);
          if (sub && sub.isDirectory()) recordDirs.push(dir);
        }
      }
    }
    const status = data.status();
    let spaceCount = 0;
    try { spaceCount = tasks.listSpaces().length; } catch { spaceCount = 0; }
    const missing = [];
    if (!bound) missing.push('还没有绑定工作空间');
    if (bound && !factRootExists) missing.push('工作空间里的记录区目录还没建好');
    const needed = !bound || !factRootExists;
    return {
      bound,
      workspace,
      bound_at: binding && binding.bound_at ? String(binding.bound_at) : null,
      fact_root: factRoot,
      fact_root_exists: factRootExists,
      record_dirs: recordDirs,
      mirror: { ok: Boolean(status.mirror && status.mirror.ok), count: spaceCount },
      data_dir: dataDir,
      sources: status,
      onboarding: {
        needed,
        reason: needed ? missing.join('；') : '已经入驻，记录区就绪',
      },
    };
  }

  function pulse() {
    const row = data.bunny.get('select max(updated_at_ms) as t from local_runtime_assignment_tasks');
    const event = data.bunny.get('select max(created_at_ms) as t from local_runtime_assignment_task_events');
    const session = data.runtime.get('select max(updated_at_ms) as t from local_runtime_sessions');
    const pending = data.runtime.get("select count(*) as n from questionnaire_requests where status = 'pending'");
    const started = data.runtime.get("select count(*) as n from local_runtime_sessions where status = 'started'");
    return {
      at: Date.now(),
      version: [row ? row.t : 0, event ? event.t : 0, session ? session.t : 0, pending ? pending.n : 0].join(':'),
      needs: pending ? Number(pending.n) || 0 : 0,
      started: started ? Number(started.n) || 0 : 0,
    };
  }

  function home() {
    const day = todayKey();
    const counts = tasks.counts();
    const needsList = needs.list(6);
    const active = tasks.listTasks({ state: 'active', limit: 8 });
    const recent = tasks.listTasks({ state: 'recent', limit: 6 });
    const spaces = tasks.listSpaces();
    const todayDetail = calendar.day(day);
    return {
      at: Date.now(),
      day,
      counts: {
        needs: needsList.total,
        running: counts.running,
        queued: counts.queued,
        waiting: counts.waiting,
        reviewing: counts.reviewing,
        paused: counts.paused,
        recent: counts.recent,
        done: counts.done,
        blocked: (counts.stalled || 0) + (counts.taken_over || 0),
        tasks: counts.all,
        spaces: spaces.length,
      },
      today: todayDetail
        ? { day, summary: todayDetail.summary, dispatched: todayDetail.dispatched.slice(0, 8), completed: todayDetail.completed.slice(0, 8), deliverables: todayDetail.deliverables.slice(0, 8) }
        : { day, summary: null, dispatched: [], completed: [], deliverables: [] },
      needs: needsList.items,
      active: active.items,
      recent: recent.items,
      spaces: spaces.slice(0, 12),
      states: TASK_STATES,
      sources: data.status(),
    };
  }

  /**
   * 对话名册：只走公开 API（session.list）。
   * 这是「不碰宿主内部表也能展示什么」的正面答案 —— 一行内部数据都没读。
   * 路由和自检共用这一份，免得两处算出两个样子。
   */
  async function conversationsPayload(limit) {
    const max = Math.min(Math.max(Number(limit) || 60, 1), 200);
    await publicSessions.refresh();
    const status = publicSessions.status();
    const all = publicSessions.list();
    const rows = [...all]
      .sort((a, b) => (Number(b.updated_at_ms) || 0) - (Number(a.updated_at_ms) || 0))
      .slice(0, max);
    return {
      items: rows.map((row) => ({
        session_id: row.session_id,
        title: row.title || '',
        status: row.status,
        agent: row.agent_name,
        workspace_dir: row.workspace_dir,
        created_at_ms: row.created_at_ms,
        updated_at_ms: row.updated_at_ms,
        data_source: SOURCE_PUBLIC,
      })),
      total: all.length,
      source: SOURCE_PUBLIC,
      api: 'session.list()',
      available: status.available,
      error: status.error,
    };
  }

  async function handle(request, response, url, signal) {
    const method = request.method || 'GET';
    const route = url.pathname;

    if (method === 'GET' && STATIC_FILES[route]) {
      const file = path.join(context.pluginRoot, 'miniapp', 'client', STATIC_FILES[route]);
      const body = await fs.readFile(file);
      const type = route.endsWith('.css') ? 'text/css; charset=utf-8'
        : route.endsWith('.js') ? 'text/javascript; charset=utf-8'
          : 'text/html; charset=utf-8';
      response.writeHead(200, { 'content-type': type, 'content-length': body.length, 'cache-control': 'no-store' });
      response.end(body);
      return;
    }

    if (method === 'POST' && request.headers['x-station-request'] !== '1') {
      sendJson(response, 403, { error: { code: 'FORBIDDEN', message: '缺少面板请求标记' } });
      return;
    }

    if (method === 'GET' && route === '/api/pulse') { sendJson(response, 200, pulse()); return; }
    if (method === 'GET' && route === '/api/home') { sendJson(response, 200, home()); return; }
    if (method === 'GET' && route === '/api/needs') {
      sendJson(response, 200, needs.list(url.searchParams.get('limit') || 50));
      return;
    }
    if (method === 'GET' && route === '/api/tasks') {
      const items = tasks.listTasks({
        state: url.searchParams.get('state') || 'active',
        space: url.searchParams.get('space') || '',
        day: url.searchParams.get('day') || '',
        query: url.searchParams.get('q') || '',
        limit: url.searchParams.get('limit') || 60,
        offset: url.searchParams.get('offset') || 0,
      });
      sendJson(response, 200, { ...items, states: TASK_STATES });
      return;
    }
    if (method === 'GET' && route.startsWith('/api/tasks/')) {
      const rest = route.slice('/api/tasks/'.length).split('/');
      const taskId = decodeURIComponent(rest[0] || '');
      if (!taskId) throw badRequest('缺少任务 ID');
      if (rest.length === 1) {
        const detail = await tasks.getTaskWithLatest(taskId);
        if (!detail) { sendJson(response, 404, { error: { code: 'NOT_FOUND', message: '没有这个任务' } }); return; }
        sendJson(response, 200, detail);
        return;
      }
      if (rest[1] === 'steps') {
        const detail = tasks.getSteps(taskId, {
          turnId: url.searchParams.get('turn_id') || '',
          from: url.searchParams.get('from') || '',
          to: url.searchParams.get('to') || '',
          limit: url.searchParams.get('limit') || 60,
          offset: url.searchParams.get('offset') || 0,
        });
        if (!detail) { sendJson(response, 404, { error: { code: 'NOT_FOUND', message: '没有这个任务' } }); return; }
        sendJson(response, 200, detail);
        return;
      }
      if (rest[1] === 'turns' && rest[2]) {
        const detail = tasks.getTurn(taskId, decodeURIComponent(rest[2]), {
          limit: url.searchParams.get('limit') || 120,
          offset: url.searchParams.get('offset') || 0,
        });
        if (!detail) { sendJson(response, 404, { error: { code: 'NOT_FOUND', message: '没有这个轮次' } }); return; }
        sendJson(response, 200, detail);
        return;
      }
      if (rest[1] === 'messages' && rest[2]) {
        const detail = tasks.getMessage(taskId, decodeURIComponent(rest[2]));
        if (!detail) { sendJson(response, 404, { error: { code: 'NOT_FOUND', message: '没有这条记录' } }); return; }
        sendJson(response, 200, detail);
        return;
      }
      throw badRequest('未知任务接口');
    }
    if (method === 'GET' && route === '/api/spaces') { sendJson(response, 200, { items: tasks.listSpaces() }); return; }
    /**
     * 对话名册：只走公开 API（session.list）。
     * 这是「不碰宿主内部表也能展示什么」的正面答案 —— 一行内部数据都没读。
     */
    if (method === 'GET' && route === '/api/conversations') {
      sendJson(response, 200, await conversationsPayload(url.searchParams.get('limit')));
      return;
    }    if (method === 'GET' && route.startsWith('/api/spaces/')) {
      const spaceId = decodeURIComponent(route.slice('/api/spaces/'.length));
      const detail = tasks.getSpace(spaceId);
      if (!detail) { sendJson(response, 404, { error: { code: 'NOT_FOUND', message: '没有这个事项' } }); return; }
      sendJson(response, 200, detail);
      return;
    }
    if (method === 'GET' && (route === '/api/file' || route === '/api/file/raw')) {
      const target = fileTarget(url.searchParams.get('scope'), url.searchParams.get('id'), url.searchParams.get('path'));
      if (route === '/api/file') { sendJson(response, 200, files.inspect(target)); return; }
      const raw = await files.readRaw(target);
      response.writeHead(200, {
        'content-type': mimeOf(raw.kind, target),
        'content-length': raw.buffer.length,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': 'sandbox',
        'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(raw.name)}`,
      });
      response.end(raw.buffer);
      return;
    }
    if (method === 'POST' && (route === '/api/file/open' || route === '/api/file/reveal')) {
      const body = await readJsonBody(request);
      const target = fileTarget(body.scope, body.id, body.path);
      if (route === '/api/file/open') await files.openWithDefaultApp(target);
      else await files.revealInFolder(target);
      sendJson(response, 200, { ok: true, path: target });
      return;
    }
    if (method === 'POST' && route === '/api/file/panel') {
      const body = await readJsonBody(request);
      const target = fileTarget(body.scope, body.id, body.path);
      const agent = context.agent;
      if (!agent || typeof agent.run !== 'function') {
        sendJson(response, 503, { error: { code: 'PANEL_UNAVAILABLE', message: '这个宿主没有可用的 Agent，面板预览走不通' } });
        return;
      }
      const absolute = path.resolve(target);
      const prompt = `请只调用 panel_open_file 工具，在右侧面板打开这个文件：${absolute}。不要做其它任何事，不要输出多余内容。`;
      let result = null;
      try {
        result = await agent.run({ text: prompt });
      } catch (error) {
        const reason = error && error.message ? String(error.message) : '未知原因';
        sendJson(response, 502, { error: { code: 'PANEL_FAILED', message: `让 Agent 在面板里打开这个文件失败：${reason}` } });
        return;
      }
      if (!result || result.status === 'error') {
        const reason = result && result.error && result.error.message
          ? String(result.error.message)
          : (result ? 'Agent 返回了错误状态' : 'Agent 没有返回结果');
        sendJson(response, 502, { error: { code: 'PANEL_FAILED', message: `让 Agent 在面板里打开这个文件失败：${reason}` } });
        return;
      }
      sendJson(response, 200, { ok: true, mode: 'agent', path: absolute });
      return;
    }
    if (method === 'GET' && route === '/api/host/tools') {
      sendJson(response, 200, await hostTools());
      return;
    }
    if (method === 'GET' && route === '/api/station') {
      sendJson(response, 200, await stationStatus());
      return;
    }
    if (method === 'POST' && route === '/api/station/setup') {
      const body = await readJsonBody(request);
      const wanted = String(body.workspace || '').trim();
      if (!wanted) throw badRequest('先给一个工作空间目录');
      if (!path.isAbsolute(wanted)) throw badRequest('工作空间目录要写绝对路径');
      const workspace = path.resolve(wanted);
      const stat = await fs.stat(workspace).catch(() => null);
      if (!stat || !stat.isDirectory()) throw badRequest('这个目录还不存在，先建好它再入驻');
      const outcome = await stationSetupTool(workspace, signal);
      // 入驻后立刻复核一遍：绑定真的写进去了才算成。
      const status = await stationStatus();
      const bound = Boolean(status.workspace && path.resolve(status.workspace) === workspace);
      sendJson(response, 200, {
        ok: bound,
        mode: 'tool',
        workspace,
        tool: outcome.tool,
        bound,
        record_root_exists: status.fact_root_exists,
        record_dirs: status.record_dirs,
        station: status,
        result: outcome.result,
      });
      return;
    }
    if (method === 'GET' && route === '/api/workspace/check') {
      const check = await checkWorkspace(url.searchParams.get('path') || '');
      const status = await stationStatus();
      check.is_current = Boolean(status.workspace && path.resolve(status.workspace) === check.path);
      sendJson(response, 200, check);
      return;
    }
    if (method === 'POST' && route === '/api/workspace/pick') {
      sendJson(response, 200, await pickFolder());
      return;
    }
    if (method === 'GET' && route === '/api/calendar') {
      const now = new Date();
      const year = Number(url.searchParams.get('year')) || now.getFullYear();
      const month = Number(url.searchParams.get('month')) || now.getMonth() + 1;
      if (month < 1 || month > 12) throw badRequest('月份不合法');
      if (year < 2000 || year > 2100) throw badRequest('年份不合法');
      sendJson(response, 200, calendar.month(year, month));
      return;
    }
    if (method === 'GET' && route === '/api/calendar/day') {
      const day = url.searchParams.get('day') || todayKey();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw badRequest('日期格式应为 YYYY-MM-DD');
      const detail = calendar.day(day);
      if (!detail) throw badRequest('日期不合法');
      sendJson(response, 200, detail);
      return;
    }
    if (method === 'POST' && route === '/api/search') {
      const body = await readJsonBody(request);
      const result = await search.research(body.query, { signal });
      lastSearch = { at: Date.now(), mode: result.mode, note: result.note || null };
      sendJson(response, 200, result);
      return;
    }
    if (method === 'GET' && route === '/api/runtime') {
      const probe = data.probe();
      const sessionStatus = publicSessions.status();
      sendJson(response, 200, {
        at: Date.now(),
        plugin_id: context.pluginId || null,
        host: {
          has_agent: Boolean(context.agent && typeof context.agent.run === 'function'),
          has_session: Boolean(context.session),
          capabilities: context.capabilities && typeof context.capabilities.has === 'function'
            ? ['agent.run', 'session.list', 'session.get', 'session.observe'].filter((name) => { try { return context.capabilities.has(name); } catch { return false; } })
            : null,
        },
        sources: {
          bunny: { ...probe.bunny, file: 'bunny/data/bunny.sqlite' },
          runtime: { ...probe.runtime, file: 'v2/sqlite/runtime-state.sqlite' },
          mirror: data.status().mirror,
        },
        // 每一块数据是从公开 API 拿的还是从宿主内部表拿的 —— 用户和评审都要看得见。
        data_sources: provenanceTable(),
        public_api: sessionStatus,
        counts: (() => { try { return tasks.counts(); } catch { return null; } })(),
        // 设置页要知道宿主给不给得动 tool:call：查一次，结果缓存 30 秒。
        host_tools: await hostTools().then((list) => ({
          ok: list.ok,
          count: list.tools.length,
          error: list.error,
        })),
        last_search: lastSearch,
      });
      return;
    }
    if (method === 'GET' && route === '/api/prefs') { sendJson(response, 200, await readPrefs(dataDir)); return; }
    if (method === 'POST' && route === '/api/prefs') {
      const body = await readJsonBody(request);
      const patch = {};
      for (const key of ['theme', 'default_tab', 'calendar_month']) {
        if (typeof body[key] === 'string') patch[key] = body[key].slice(0, 64);
      }
      // 引导只认 '1' / '0' 两个字符串，不当布尔用。
      if (typeof body.onboarding_done === 'string' && ['0', '1'].includes(body.onboarding_done)) {
        patch.onboarding_done = body.onboarding_done;
      }
      // 记住哪个模型跑通过：只收形状对得上的，别把任意对象原样写进偏好文件。
      const rawModel = body.bunny_model;
      if (rawModel && typeof rawModel === 'object') {
        const providerId = typeof rawModel.providerId === 'string' ? rawModel.providerId.slice(0, 128) : '';
        const modelId = typeof rawModel.modelId === 'string' ? rawModel.modelId.slice(0, 160) : '';
        if (providerId && modelId) {
          const model = { providerId, modelId };
          // '' 是「关掉思考」，和「没传」不是一回事，要留着。
          if (typeof rawModel.variant === 'string') model.variant = rawModel.variant.slice(0, 64);
          if (rawModel.thinking && typeof rawModel.thinking.effort === 'string') {
            model.thinking = { effort: rawModel.thinking.effort.slice(0, 32) };
          }
          patch.bunny_model = model;
        }
      }
      sendJson(response, 200, await writePrefs(dataDir, patch));
      return;
    }

    sendJson(response, 404, { error: { code: 'NOT_FOUND', message: '没有这个接口' } });
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    const controller = new AbortController();
    response.on('close', () => { if (!response.writableEnded) controller.abort(); });
    gate.run(() => handle(request, response, url, controller.signal)).catch((error) => {
      // 连接已经断了就别再往里写：面板关闭时子进程被杀会走这条分支。
      if (response.writableEnded || response.destroyed) return;
      if (response.headersSent) { response.end(); return; }
      if (error instanceof SourceError) {
        const unavailable = sourceUnavailable(error);
        sendJson(response, unavailable.status, unavailable.body);
        return;
      }
      sendError(response, error);
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(context.listen.port, context.listen.host, resolve);
  });
  context.logger.info('station.listening');
  // 起来之后立刻留一份自检，排障时直接看文件，不用让人在窗口里复现。
  writeSelfCheck().catch(() => {});

  let disposed = false;
  async function dispose() {
    if (disposed) return;
    disposed = true;
    await new Promise((resolve) => server.close(resolve));
    files.dispose();
    data.close();
  }

  const onAbort = () => { dispose().catch(() => {}); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
