import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { json, readJson, sendFile, TYPES, tail } from './http.mjs';
import { runPython } from './python.mjs';
import { loadState, publicEntry, saveState } from './store.mjs';

const SURFACE = '/cursor-session-migration';
const BATCH_SIZE = 10;
// Every selected path is passed on the command line, so the limit that matters
// is how long that command line may be: Windows caps it at 32767 characters,
// macOS and Linux at about a megabyte. Selecting everything on a busy machine
// is a normal request, so the count limit only stops absurd input.
const MAX_PATHS = 2000;
const MAX_ARG_BYTES = process.platform === 'win32' ? 30000 : 700000;
const TIMEOUTS = {
  dirs: 120000,
  scan: 180000,
  plan: 180000,
  apply: 3600000,
  undo: 600000,
  repair: 600000,
  regroup: 600000,
  relocate: 600000,
};

/** The importer prints one JSON error line on stderr; show its message, not the raw text. */
function reason(stderr) {
  const lines = String(stderr || '').trim().split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      const parsed = JSON.parse(lines[index]);
      if (parsed && typeof parsed.error === 'string' && parsed.error) return parsed.error;
    } catch {
      // Not a JSON line; keep looking.
    }
  }
  return tail(stderr);
}

export async function start(context) {
  const clientRoot = join(context.pluginRoot, 'miniapp/client');
  const pythonRoot = join(context.pluginRoot, 'miniapp/python');
  const script = join(pythonRoot, 'import_cursor.py');
  const reportsDir = join(context.dataDir, 'reports');
  await mkdir(reportsDir, { recursive: true });
  const statePath = join(context.dataDir, 'state.json');
  const state = await loadState(statePath);
  const children = new Set();

  let workspace = null;
  try {
    workspace = await realpath(join(homedir(), '.cursor', 'cursor-history-index'));
  } catch {
    workspace = null;
  }

  const persist = () => saveState(statePath, state).catch(() => undefined);
  const python = (args, options = {}) =>
    runPython(script, args, { cwd: pythonRoot, children, ...options });
  // The directory transcripts are read from; '' means the importer's default.
  const scanArgs = (scanDir) => (scanDir ? ['--scan-dir', scanDir] : []);
  // A saved directory can be gone (an unmounted volume, a home that moved).
  // The automatic steps then do nothing instead of running against another
  // directory and moving sessions the user never asked to move.
  const scanDirMissing = () => Boolean(state.scanDir) && !existsSync(state.scanDir);
  const SKIPPED = { skipped: true, reason: 'scan-dir-missing' };
  // The rollback journal is only a file this app wrote: repoint it the way
  // the rows are repointed, so undoing the last grouping still works.
  const repoint = (paths) => {
    if (!paths || typeof paths !== 'object') return;
    if (state.regroup && state.regroup.rollback && paths[state.regroup.rollback]) {
      state.regroup = { ...state.regroup, rollback: paths[state.regroup.rollback] };
    }
  };

  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://miniapp.local');
    const path = url.pathname;

    if (request.method === 'GET' && (path === SURFACE || path === SURFACE + '/')) {
      return sendFile(response, join(clientRoot, 'index.html'), TYPES['.html']);
    }
    if (request.method === 'GET' && path.startsWith('/assets/')) {
      const target = resolve(clientRoot, normalize(path.slice('/assets/'.length)));
      if (!target.startsWith(clientRoot + sep) || !TYPES[extname(target)]) {
        return json(response, 404, { error: 'not_found' });
      }
      return sendFile(response, target);
    }
    if (request.method === 'GET' && path === '/api/dirs') {
      const { code, result, stderr } = await python(['dirs', ...scanArgs(state.scanDir)], {
        timeout: TIMEOUTS.dirs,
      });
      if (code !== 0 || !result) {
        return json(response, 400, { error: '查找目录失败', detail: reason(stderr) });
      }
      return json(response, 200, { ...result, scanDirMissing: scanDirMissing() });
    }
    if (request.method === 'GET' && path === '/api/state') {
      return json(response, 200, {
        workspace,
        scanDir: state.scanDir || '',
        scanDirMissing: scanDirMissing(),
        scan: state.scan,
        regroup: state.regroup ?? null,
        relocate: state.relocate ?? null,
        plans: Object.values(state.plans).map((plan) => ({
          planId: plan.planId,
          status: plan.status,
          createdAt: plan.createdAt,
        })),
      });
    }
    if (request.method === 'POST' && path === '/api/scan') {
      const body = await readJson(request);
      const requested = typeof body.scanDir === 'string' ? body.scanDir.trim() : '';
      const { code, result, stderr } = await python(
        ['scan', ...scanArgs(requested || state.scanDir)],
        { timeout: TIMEOUTS.scan },
      );
      // Exit code 2 means the scan finished, but a transcript could not be read
      // or cannot be imported; the result still lists what it found.
      if ((code !== 0 && code !== 2) || !result) {
        // The directory is only switched once the importer accepted it.
        return json(response, 400, { error: '扫描失败', detail: reason(stderr) });
      }
      state.scan = result;
      state.scanDir = result.scanDir || requested || state.scanDir || '';
      await persist();
      return json(response, 200, result);
    }
    if (request.method === 'POST' && path === '/api/plan') {
      const body = await readJson(request);
      const paths = Array.isArray(body.paths) ? body.paths : [];
      // Each reason gets its own message: a full select used to be refused
      // with "tick something first", which sends the reader the wrong way.
      if (!paths.length) {
        return json(response, 400, { error: '请先勾选要迁入的会话' });
      }
      if (paths.some((item) => typeof item !== 'string' || !item)) {
        return json(response, 400, {
          error: '预览失败',
          detail: '勾选的内容里有无效的会话路径，请重新扫描后再试。',
        });
      }
      if (paths.length > MAX_PATHS) {
        return json(response, 400, {
          error: '预览失败',
          detail: `一次最多迁入 ${MAX_PATHS} 条，当前选了 ${paths.length} 条；请先取消部分勾选，或分批迁入。`,
        });
      }
      // " --path " plus the path itself, for every path.
      const argBytes = paths.reduce(
        (total, item) => total + Buffer.byteLength(item, 'utf8') + 8,
        0,
      );
      if (argBytes > MAX_ARG_BYTES) {
        return json(response, 400, {
          error: '预览失败',
          detail: `当前选的 ${paths.length} 条路径加起来有 ${argBytes} 字节，超过这台电脑一次能传的上限（${MAX_ARG_BYTES} 字节）；请先取消部分勾选，或分批迁入。`,
        });
      }
      const planId = 'plan-' + Date.now() + '-' + randomBytes(4).toString('hex');
      const reportPath = join(reportsDir, planId + '.json');
      const args = [
        'plan',
        ...scanArgs(state.scanDir),
        '--report',
        reportPath,
        '--batch-size',
        String(BATCH_SIZE),
      ];
      for (const item of paths) args.push('--path', item);
      const { code, result, stderr } = await python(args, { timeout: TIMEOUTS.plan });
      // Exit code 2 means the preview finished, but one of the chosen
      // transcripts cannot be imported; the report still holds the rest.
      if ((code !== 0 && code !== 2) || !result) {
        return json(response, 400, { error: '预览失败', detail: reason(stderr) });
      }
      const report = JSON.parse(await readFile(reportPath, 'utf8'));
      state.plans[planId] = {
        planId,
        reportPath,
        status: 'planned',
        createdAt: Date.now(),
        paths,
        scanDir: state.scanDir || '',
      };
      await persist();
      return json(response, 200, {
        planId,
        workspace: report.workspace,
        sessions: report.sessions.map(publicEntry),
      });
    }
    if (request.method === 'POST' && path === '/api/apply') {
      const body = await readJson(request);
      const plan = state.plans[body.planId];
      if (!plan) return json(response, 404, { error: '找不到这份预览' });
      if (plan.status !== 'planned') {
        return json(response, 409, { error: '这份预览已执行或正在执行' });
      }
      plan.status = 'running';
      plan.done = 0;
      plan.total = 0;
      await persist();
      // The preview was made against one directory; apply must use the same one.
      void python(
        [
          'apply',
          ...scanArgs(plan.scanDir),
          '--report',
          plan.reportPath,
          '--batch-size',
          String(BATCH_SIZE),
        ],
        {
          timeout: TIMEOUTS.apply,
          onEvent: (event) => {
            if (!event || typeof event !== 'object') return;
            if (event.event === 'start') plan.total = Number(event.total) || 0;
            if (event.event === 'progress') {
              plan.done = Number(event.done) || 0;
              plan.total = Number(event.total) || plan.total;
            }
          },
        },
      ).then(
        async ({ code, result, stderr }) => {
          plan.status = code === 0 ? 'completed' : code === 2 ? 'completed-with-errors' : 'failed';
          plan.result = result ?? null;
          plan.error = code === 0 || code === 2 ? null : tail(stderr);
          await persist();
        },
        async (error) => {
          plan.status = 'failed';
          plan.error = String((error && error.message) || error);
          await persist();
        },
      );
      return json(response, 200, { planId: plan.planId, status: plan.status });
    }
    if (request.method === 'GET' && path === '/api/progress') {
      const plan = state.plans[url.searchParams.get('planId') || ''];
      if (!plan) return json(response, 404, { error: 'not_found' });
      let sessions = [];
      try {
        const report = JSON.parse(await readFile(plan.reportPath, 'utf8'));
        sessions = report.sessions.map(publicEntry);
      } catch {
        sessions = [];
      }
      return json(response, 200, {
        planId: plan.planId,
        status: plan.status,
        done: plan.done ?? 0,
        total: plan.total ?? 0,
        sessions,
        result: plan.result ?? null,
        error: plan.error ?? null,
      });
    }
    if (request.method === 'POST' && path === '/api/undo') {
      const body = await readJson(request);
      const plan = state.plans[body.planId];
      if (!plan) return json(response, 404, { error: '找不到这次导入' });
      const args = ['undo', '--report', plan.reportPath];
      if (body.force === true) args.push('--force');
      const { code, result, stderr } = await python(args, { timeout: TIMEOUTS.undo });
      if (code === 3) {
        return json(response, 409, {
          error: '这些会话在导入后被使用过，没有撤销',
          refused: true,
          detail: reason(stderr),
        });
      }
      if (code !== 0 || !result) {
        return json(response, 400, { error: '撤销失败', detail: reason(stderr) });
      }
      plan.status = 'undone';
      plan.result = result;
      await persist();
      return json(response, 200, { planId: plan.planId, status: 'undone', result });
    }
    if (request.method === 'POST' && path === '/api/repair') {
      const body = await readJson(request);
      if (scanDirMissing()) return json(response, 200, SKIPPED);
      const apply = body.apply === true;
      const args = ['repair', ...scanArgs(state.scanDir)];
      if (apply) args.push('--apply');
      const { code, result, stderr } = await python(args, { timeout: TIMEOUTS.repair });
      if (code !== 0 || !result) {
        return json(response, 400, { error: apply ? '修复失败' : '检查失败', detail: reason(stderr) });
      }
      return json(response, 200, result);
    }
    if (request.method === 'POST' && path === '/api/regroup') {
      const body = await readJson(request);
      if (scanDirMissing()) return json(response, 200, SKIPPED);
      const apply = body.apply === true;
      const restore = body.restore === true;
      if (apply && restore) {
        return json(response, 400, { error: '参数冲突' });
      }
      const args = ['regroup', ...scanArgs(state.scanDir)];
      if (apply) {
        const rollback =
          join(reportsDir, 'regroup-' + Date.now() + '-' + randomBytes(4).toString('hex') + '.json');
        args.push('--apply', '--rollback', rollback);
      } else if (restore) {
        if (!state.regroup || !state.regroup.rollback) {
          return json(response, 409, { error: '没有可撤销的分组' });
        }
        args.push('--restore', '--rollback', state.regroup.rollback);
      }
      const { code, result, stderr } = await python(args, { timeout: TIMEOUTS.regroup });
      if (code !== 0 || !result) {
        return json(response, 400, {
          error: apply ? '分组失败' : restore ? '撤销分组失败' : '预览分组失败',
          detail: reason(stderr),
        });
      }
      if (apply) {
        // Only a run that actually moved rows replaces the rollback journal; an
        // automatic no-op must not throw away the last real one.
        if (result.applied && result.applied.moved > 0 && result.rollback) {
          state.regroup = { rollback: result.rollback, at: Date.now() };
          await persist();
        }
      } else if (restore) {
        state.regroup = null;
        await persist();
      }
      return json(response, 200, result);
    }
    if (request.method === 'POST' && path === '/api/relocate') {
      const body = await readJson(request);
      const apply = body.apply === true;
      const restore = body.restore === true;
      if (apply && restore) {
        return json(response, 400, { error: '参数冲突' });
      }
      const args = ['relocate'];
      // The saved paths are only resolved and reported, never written.
      for (const item of [state.regroup && state.regroup.rollback]) {
        if (typeof item === 'string' && item) args.push('--extra', item);
      }
      if (apply) {
        const rollback =
          join(reportsDir, 'relocate-' + Date.now() + '-' + randomBytes(4).toString('hex') + '.json');
        args.push('--apply', '--rollback', rollback);
      } else if (restore) {
        if (!state.relocate || !state.relocate.rollback) {
          return json(response, 409, { error: '没有可撤销的路径修复' });
        }
        args.push('--restore', '--rollback', state.relocate.rollback);
      }
      const { code, result, stderr } = await python(args, { timeout: TIMEOUTS.relocate });
      // The page only shows a one-line summary; the whole answer of the last
      // run stays on disk, including why a run failed.
      await writeFile(
        join(reportsDir, 'relocate-last.json'),
        JSON.stringify({
          at: Date.now(),
          mode: apply ? 'apply' : restore ? 'restore' : 'preview',
          code,
          error: code === 0 && result ? null : reason(stderr),
          result: result ?? null,
        }),
        { encoding: 'utf8', mode: 0o600 },
      ).catch(() => undefined);
      if (code !== 0 || !result) {
        return json(response, 400, {
          error: apply ? '路径修复失败' : restore ? '撤销路径修复失败' : '检查路径失败',
          detail: reason(stderr),
        });
      }
      if (apply) {
        const applied = result.applied || {};
        const moved =
          (applied.sessions || 0) +
          (applied.projects || 0) +
          (applied.removedProjects || 0) +
          (applied.hiddenProjects || 0);
        // Only a run that actually changed rows replaces the rollback journal.
        if (moved > 0 && result.rollback) {
          state.relocate = { rollback: result.rollback, at: Date.now() };
        }
        repoint(result.paths);
        await persist();
      } else if (restore) {
        state.relocate = null;
        await persist();
      }
      return json(response, 200, { ...result, scanDir: state.scanDir });
    }
    return json(response, 404, { error: 'not_found' });
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      json(response, 500, { error: String((error && error.message) || error) });
    });
  });

  await new Promise((resolvePromise, rejectPromise) => {
    const onError = (error) => rejectPromise(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolvePromise();
    });
  });
  context.logger.info('cursor-session-migration.listening');

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    context.signal.removeEventListener('abort', onAbort);
    for (const child of children) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Already gone.
      }
    }
    server.closeAllConnections?.();
    disposal = new Promise((resolvePromise, rejectPromise) => {
      server.close((error) => (error ? rejectPromise(error) : resolvePromise()));
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  return { dispose };
}
