// @ts-check
/**
 * Focus Stopwatch - the Node service.
 *
 * It owns the clock, the durable state and the end-of-block routine. When a block
 * ends it asks the agent, through the Host, to append the block to the spreadsheet
 * the user configured, describe the nature of the task, and close MiniMax Code.
 */

import { readFile, writeFile, rename } from 'node:fs/promises';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const DEFAULT_MINUTES = 25;
const ALLOWED_MINUTES = [15, 25, 45, 50];
const DEFAULT_BUDGET = 120;

const pad = (n) => String(n).padStart(2, '0');
const dateOf = (ms) => { const d = new Date(ms); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
const timeOf = (ms) => { const d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };
const stampOf = (ms) => dateOf(ms) + ' ' + timeOf(ms);
const errorText = (error) => (error && error.message ? String(error.message) : String(error));

const defaultConfig = () => ({
  area: 'Development',
  project: 'Focus',
  segment: '',
  sheetUrl: '',
  budgetMinutes: DEFAULT_BUDGET,
  closeOnEnd: true,
  durationMinutes: DEFAULT_MINUTES
});

const defaultState = () => ({
  status: 'idle',
  startedAt: null,
  durationMinutes: DEFAULT_MINUTES,
  config: defaultConfig(),
  fire: null,
  history: [],
  log: []
});

function logLine(state, message) {
  state.log = [{ at: Date.now(), message: message }, ...state.log].slice(0, 30);
}

/* --------------------------------------------------------------- brief ---- */

function buildBrief(block, options) {
  const lines = [];
  lines.push('Focus Stopwatch: log one ' + block.minutes + '-minute block of ' + block.area + ' / ' + block.project + '.');
  lines.push('');
  lines.push('Block facts');
  lines.push('- Fire ID: ' + block.id);
  lines.push('- Date: ' + block.date);
  lines.push('- Area: ' + block.area);
  lines.push('- Project: ' + block.project);
  lines.push('- Time (Minutes): ' + block.minutes);
  lines.push('- Started: ' + stampOf(block.startedAt) + ' (local)');
  lines.push('- Ended: ' + stampOf(block.endedAt) + ' (local)');
  lines.push('- Note the user typed: "' + (block.segment || '(none)') + '"');
  lines.push('');
  lines.push('Do these in order. Before writing, check whether this block is already in the table (same date, project and minutes) and add only what is missing, so a retry never doubles a row.');
  lines.push('');
  lines.push('1. Open the spreadsheet ' + block.sheetUrl + ' and append one row for this block.');
  lines.push('   - If its columns are Date | Area | Project | Segment | Time (Minutes): ' + block.date + ' | ' + block.area + ' | ' + block.project + ' | <segment> | ' + block.minutes);
  lines.push('   - If its columns are Date | Task | Minutes | Source: ' + block.date + ' | ' + block.area + ': ' + block.project + ', <segment> | ' + block.minutes + ' | Focus Stopwatch');
  lines.push('   - Write the date in the format the sheet already uses, and keep the Area and Project values spelled the way the existing rows spell them.');
  lines.push('   - If the spreadsheet has several tabs, use the one whose header row has a Date column and a minutes column.');
  lines.push('   - Use the browser for the sheet. Never invent the column layout, and never add a second copy of the row.');
  lines.push('   - A spreadsheet grid is a canvas, and keyboard.type() is swallowed by it, so the text never lands. Type one character at a time instead: fill the name box (the small input above the grid, id t-name-box) with the cell reference and press Enter, then press every character on its own with keyboard.press (use "Space" for a space; single characters like / and . can be pressed directly), then press Tab to step to the next cell and repeat for every column.');
  lines.push('   - Find the target row from A1 with Meta+ArrowDown, which jumps to the last row that has data, then ArrowDown once for the first empty row below it.');
  lines.push('');
  lines.push('2. <segment> is one short line naming the nature of the task worked on during the block. Use the note the user typed; when it is empty, describe the block as a focus block on ' + block.project + '.');
  lines.push('');
  if (options.closeApp) {
    lines.push('3. Do not close the app yourself. The app closes MiniMax Code by itself as soon as your reply lands, so a manual quit would cut the reply short.');
    lines.push('');
    lines.push('4. Reply with one line: what was written where, and anything that failed.');
  } else {
    lines.push('3. Reply with one line: what was written where, and anything that failed.');
  }
  return lines.join('\n');
}

/* --------------------------------------------------------------- close ---- */

function scheduleClose() {
  if (process.platform === 'darwin') {
    // A quit Apple Event is not enough: the app can answer it with a confirmation prompt and stay open.
    // Read the app's own pid from lsappinfo and kill that process, then sweep the bundle's helpers.
    const script = [
      'sleep 1',
      'PID=$(/usr/bin/lsappinfo info -only pid com.minimax.agent 2>/dev/null | tr -dc "0-9")',
      'if [ -n "$PID" ]; then kill -9 "$PID" 2>/dev/null; fi',
      'A="Contents/MacOS/"; B="MiniMax"',
      '/usr/bin/pkill -KILL -f "$A$B" 2>/dev/null'
    ].join('; ');
    try {
      const child = spawn('/bin/sh', ['-c', script], { detached: true, stdio: 'ignore' });
      child.unref();
      return true;
    } catch {
      return false;
    }
  }
  if (process.platform === 'win32') {
    try {
      const child = spawn('taskkill', ['/IM', 'MiniMax Code.exe'], { detached: true, stdio: 'ignore' });
      child.unref();
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/* ------------------------------------------------------------ dispatch ---- */

async function dispatch(context, state, brief) {
  try {
    const result = await context.agent.run({ text: brief });
    return { route: 'agent', status: result && result.status ? result.status : 'unknown' };
  } catch (error) {
    return { route: 'none', status: 'failed', error: errorText(error) };
  }
}

/* --------------------------------------------------------------- state ---- */

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function writeJson(file, value) {
  const tmp = file + '.tmp';
  await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  await rename(tmp, file);
}

/* --------------------------------------------------------------- start ---- */

export async function start(context) {
  const clientEntry = await readFile(join(context.pluginRoot, 'miniapp/client/index.html'));
  const dataDir = context.dataDir;
  const stateFile = join(dataDir, 'state.json');
  const configFile = join(dataDir, 'config.json');

  const saved = await readJson(stateFile, null);
  const state = Object.assign(defaultState(), saved || {}, { log: Array.isArray(saved && saved.log) ? saved.log : [] });
  state.config = Object.assign(defaultConfig(), await readJson(configFile, {}));
  state.durationMinutes = state.config.durationMinutes || DEFAULT_MINUTES;

  let timer = null;
  const clearTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };

  const endBlock = async (closeApp) => {
    clearTimer();
    const endedAt = Date.now();
    const startedAt = state.startedAt || endedAt;
    const minutes = Math.max(1, Math.round((endedAt - startedAt) / 60000));
    const date = dateOf(startedAt);
    const segment = String(state.config.segment || '').trim();
    const id = date + '-' + startedAt + '-' + minutes;

    const block = {
      id: id,
      date: date,
      minutes: minutes,
      startedAt: startedAt,
      endedAt: endedAt,
      segment: segment,
      area: state.config.area,
      project: state.config.project,
      sheetUrl: state.config.sheetUrl,
      closeApp: !!closeApp,
      sheet: 'pending',
      dispatch: null
    };

    state.status = 'fired';
    state.fire = block;
    state.history = [{ date: date, minutes: minutes, segment: segment }, ...(state.history || [])].slice(0, 60);
    logLine(state, 'Block ended: ' + minutes + ' minute' + (minutes === 1 ? '' : 's') + '.');
    await writeJson(stateFile, state);

    if (block.sheetUrl) {
      const brief = buildBrief(block, { closeApp: block.closeApp });
      void dispatch(context, state, brief).then(async (result) => {
        if (!state.fire) return;
        state.fire.dispatch = result;
        state.fire.sheet = result.status === 'finished' ? 'done' : result.status === 'failed' ? 'failed' : 'unknown';
        logLine(state, 'Agent turn: ' + result.status + (result.error ? ' (' + result.error + ')' : ''));
        await writeJson(stateFile, state);
        if (block.closeApp) {
          const closed = scheduleClose();
          logLine(state, closed ? 'Row written, so MiniMax Code closes now.' : 'Closing MiniMax Code is only wired for macOS and Windows.');
          await writeJson(stateFile, state);
        }
      });
    } else {
      block.sheet = 'no sheet configured';
      logLine(state, 'No spreadsheet configured, so no row was written.');
      if (block.closeApp) {
        const closed = scheduleClose();
        logLine(state, closed ? 'Closing MiniMax Code.' : 'Closing MiniMax Code is only wired for macOS and Windows.');
      }
      await writeJson(stateFile, state);
    }
  };

  const armTimer = () => {
    clearTimer();
    if (state.status !== 'running' || !state.startedAt) return;
    const remaining = state.startedAt + state.durationMinutes * 60000 - Date.now();
    timer = setTimeout(() => { void endBlock(true); }, Math.max(0, remaining));
  };

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const send = (code, payload) => {
      response.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(payload));
    };
    const readBody = async () => {
      try {
        const raw = await new Promise((resolve, reject) => {
          let text = '';
          request.on('data', (chunk) => { text += chunk; });
          request.on('end', () => resolve(text));
          request.on('error', reject);
        });
        return raw ? JSON.parse(raw) : {};
      } catch {
        return {};
      }
    };

    if (request.method === 'GET' && (url.pathname === '/dashboard' || url.pathname === '/')) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(clientEntry);
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/state') {
      const now = Date.now();
      const elapsedSeconds = state.startedAt ? Math.max(0, Math.round((now - state.startedAt) / 1000)) : 0;
      const remainingSeconds = state.status === 'running' && state.startedAt
        ? Math.max(0, Math.round((state.startedAt + state.durationMinutes * 60000 - now) / 1000))
        : 0;
      const today = dateOf(now);
      const todayMinutes = (state.history || [])
        .filter((entry) => entry.date === today)
        .reduce((total, entry) => total + entry.minutes, 0);
      send(200, {
        status: state.status,
        durationMinutes: state.durationMinutes,
        startedAt: state.startedAt,
        elapsedSeconds: elapsedSeconds,
        remainingSeconds: remainingSeconds,
        config: state.config,
        fire: state.fire,
        today: { date: today, minutes: todayMinutes, budgetMinutes: state.config.budgetMinutes, blocks: (state.history || []).filter((entry) => entry.date === today).length },
        log: state.log
      });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/config') {
      const payload = await readBody();
      const next = Object.assign({}, state.config);
      if (typeof payload.area === 'string') next.area = payload.area.slice(0, 120);
      if (typeof payload.project === 'string') next.project = payload.project.slice(0, 120);
      if (typeof payload.segment === 'string') next.segment = payload.segment.slice(0, 400);
      if (typeof payload.sheetUrl === 'string') next.sheetUrl = payload.sheetUrl.slice(0, 500);
      const budget = Number(payload.budgetMinutes);
      next.budgetMinutes = Number.isFinite(budget) && budget > 0 ? Math.min(1440, Math.round(budget)) : DEFAULT_BUDGET;
      next.closeOnEnd = payload.closeOnEnd === undefined ? state.config.closeOnEnd : !!payload.closeOnEnd;
      const minutes = Number(payload.durationMinutes);
      next.durationMinutes = ALLOWED_MINUTES.indexOf(minutes) !== -1 ? minutes : DEFAULT_MINUTES;
      state.config = next;
      state.durationMinutes = next.durationMinutes;
      await writeJson(configFile, state.config);
      logLine(state, 'Settings saved.');
      await writeJson(stateFile, state);
      send(200, { ok: true, config: state.config });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/start') {
      const minutes = Number(state.durationMinutes);
      state.durationMinutes = ALLOWED_MINUTES.indexOf(minutes) !== -1 ? minutes : DEFAULT_MINUTES;
      state.startedAt = Date.now();
      state.status = 'running';
      state.fire = null;
      logLine(state, 'Block started at ' + timeOf(state.startedAt) + ' for ' + state.durationMinutes + ' minutes.');
      await writeJson(stateFile, state);
      armTimer();
      send(200, { ok: true });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/stop') {
      if (state.status === 'running') await endBlock(false);
      send(200, { ok: true });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/retry') {
      if (state.fire && state.fire.sheetUrl) {
        state.fire.sheet = 'pending';
        await writeJson(stateFile, state);
        const brief = buildBrief(state.fire, { closeApp: !!state.fire.closeApp });
        void dispatch(context, state, brief).then(async (result) => {
          if (!state.fire) return;
          state.fire.dispatch = result;
          state.fire.sheet = result.status === 'finished' ? 'done' : result.status === 'failed' ? 'failed' : 'unknown';
          logLine(state, 'Retry: ' + result.status + (result.error ? ' (' + result.error + ')' : ''));
          await writeJson(stateFile, state);
        });
      }
      send(200, { ok: true });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/reset') {
      clearTimer();
      state.status = 'idle';
      state.startedAt = null;
      state.fire = null;
      logLine(state, 'Reset. The blocks already logged stay in the spreadsheet.');
      await writeJson(stateFile, state);
      send(200, { ok: true });
      return;
    }

    send(404, { error: 'not_found' });
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });

  armTimer();
  context.logger.info('focus-stopwatch.listening');

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    clearTimer();
    context.signal.removeEventListener('abort', onAbort);
    await writeJson(stateFile, state).catch(() => undefined);
    await new Promise((resolve) => server.close(() => resolve()));
  };
  const onAbort = () => { void dispose(); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
