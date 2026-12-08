// 双模式引擎管理器：sidecar 子进程拉起 + remote 外部实例桥接。
// 拉起采用能力探测：Phase 0 新版二进制用 --no-fleet/--shutdown-on-stdin-eof；
// master 旧版二进制降级用 --relay-listen 127.0.0.1:0（避免占用 19160 / 弹防火墙）。
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBinary(dataDir, configured, log) {
  const exe = process.platform === 'win32' ? 'biliup.exe' : 'biliup';
  const candidates = [];
  if (configured) candidates.push(configured);
  candidates.push(join(dataDir, 'bin', exe));
  candidates.push(join(dataDir, 'bin', 'biliup'));
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  // PATH 探测
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const r = spawnSync(cmd, ['biliup'], { encoding: 'utf8', windowsHide: true });
    if (r.status === 0) {
      const first = r.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first && existsSync(first)) return first;
    }
  } catch { /* ignore */ }
  log('warn', 'biliup binary not found (candidates: ' + candidates.join(', ') + ')');
  return '';
}

function detectCapabilities(binary, log) {
  let help = '';
  try {
    const r = spawnSync(binary, ['server', '--help'], { encoding: 'utf8', windowsHide: true, timeout: 8000 });
    help = (r.stdout || '') + (r.stderr || '');
  } catch { /* ignore */ }
  const cap = {
    noFleet: help.includes('--no-fleet') || help.includes('AMOEBA_NO_FLEET'),
    stdinEof: help.includes('--shutdown-on-stdin-eof') || help.includes('AMOEBA_SHUTDOWN_ON_STDIN_EOF'),
    healthz: true, // /v1/healthz 只能运行时探测，先假设有，探活时降级
  };
  log('info', 'binary capabilities: ' + JSON.stringify(cap));
  return cap;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

export function createEngineManager({ context, configStore, log, fetchImpl }) {
  const dataDir = context.dataDir;
  let child = null;
  let childPid = null;
  let closing = false;
  let mode = 'sidecar';
  let token = '';
  let baseUrl = '';
  let port = 0;
  let status = { mode: 'sidecar', ready: false, pid: null, lastError: '', capabilities: null };
  let pollTimer = null;
  let remoteHeaders = {};
  let cap = null;

  // BUG-12：start/restart/dispose 串行化，避免重叠拉起泄漏旧子进程。
  let transitionLock = Promise.resolve();
  function serializeTask(fn) {
    const next = transitionLock.then(fn, fn);
    transitionLock = next.catch(() => {});
    return next;
  }

  // BUG-13：mode/remote 每次切换都从 configStore 重读，修复「初始化快照一次导致切换无效」。
  function refreshConfig() {
    const raw = configStore.raw() || {};
    mode = raw.mode === 'remote' ? 'remote' : 'sidecar';
    remoteHeaders = {};
    if (mode === 'remote') {
      const r = raw.remote || {};
      if (r.authMode === 'token' && r.token) {
        remoteHeaders.authorization = 'Bearer ' + r.token;
      }
      // auth 模式的账号登录由前端在远端页面完成，Node 透传 Cookie；不在此处存明文口令。
    }
    return raw;
  }
  refreshConfig();

  function update(patch) {
    status = { ...status, ...patch };
    return status;
  }

  function getStatus() { return { ...status }; }

  function getConnection() {
    if (mode === 'remote') {
      if (!baseUrl) return null;
      return { baseUrl, mode: 'remote', remoteHeaders, status: getStatus() };
    }
    if (!baseUrl || !child) return null;
    return { baseUrl, mode: 'sidecar', token, status: getStatus() };
  }

  async function probeReady() {
    const healthCandidates = cap?.healthz === false ? [] : ['/v1/healthz', '/v1/overview', '/v1/system-stats'];
    for (const p of healthCandidates) {
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 1500);
        const r = await fetchImpl(new URL(p, baseUrl), {
          headers: { 'x-desktop-token': token },
          signal: ctl.signal,
        });
        clearTimeout(t);
        // 200 正常；401/404 也证明 HTTP 层已就绪（不同二进制版本路由/鉴权不同）。
        if ([200, 401, 404].includes(r.status)) return true;
      } catch { /* try next */ }
    }
    // 最终降级：TCP 可连即视为进程监听就绪。
    return new Promise((resolve) => {
      const u = new URL(baseUrl);
      const s = net.connect(Number(u.port) || 80, u.hostname);
      const done = (v) => { try { s.destroy(); } catch { /* ignore */ } resolve(v); };
      s.setTimeout(1200, () => done(false));
      s.once('connect', () => done(true));
      s.once('error', () => done(false));
    });
  }

  function stopPolling() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
  }

  // BUG-38：setTimeout 尾递归替代 setInterval，避免 probeReady（最长约 4.7s）
  // 在 400ms 间隔下叠出十余个在途探测；await 后复查 closing 防止关闭窗口更新状态。
  function startPolling() {
    if (pollTimer) return;
    const tick = async () => {
      if (closing || !baseUrl) { stopPolling(); return; }
      if (status.ready) { stopPolling(); return; }
      const ok = await probeReady();
      if (closing) return;
      if (ok) {
        update({ ready: true, lastError: '' });
        log('info', 'engine ready at ' + baseUrl);
        stopPolling();
        return;
      }
      pollTimer = setTimeout(tick, 400);
    };
    pollTimer = setTimeout(tick, 0);
  }

  // 优雅停旧进程 → 等退出 → 超时强杀进程树。restart 与 dispose 共用。
  async function stopCurrentChild() {
    if (!child || !childPid) return;
    const proc = child;
    const pid = childPid;
    try { proc.stdin?.end(); } catch { /* ignore */ }
    try { proc.stdin?.destroy(); } catch { /* ignore */ }
    await Promise.race([
      new Promise((resolve) => proc.once('exit', resolve)),
      sleep(1150),
    ]);
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    try {
      if (process.platform === 'win32') {
        const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, encoding: 'utf8' });
        log('info', 'taskkill result: ' + (r.stdout || r.stderr || '').trim().slice(0, 160));
      } else {
        try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
      }
    } catch (e) {
      log('warn', 'force kill failed: ' + (e?.message || e));
    }
    await sleep(150);
  }

  async function startSidecar() {
    if (closing) return; // BUG-12：入口检查 closing
    const cfg = refreshConfig();
    const binary = findBinary(dataDir, cfg.binaryPath, log);
    if (!binary) { update({ lastError: 'biliup binary not found' }); return; }
    cap = detectCapabilities(binary, log);
    port = await freePort();
    if (closing) return; // BUG-12：await freePort 后复查 closing，避免关闭后拉起孤儿进程
    token = randomBytes(32).toString('hex');
    baseUrl = 'http://127.0.0.1:' + port;
    mkdirSync(dataDir, { recursive: true });

    const args = ['server', '-b', '127.0.0.1', '-p', String(port)];
    if (cap.noFleet) args.push('--no-fleet');
    else args.push('--relay-listen', '127.0.0.1:0'); // master 降级路径
    if (cap.stdinEof) args.push('--shutdown-on-stdin-eof');

    const env = { ...process.env };
    env.AMOEBA_DATA_DIR = dataDir;
    env.AMOEBA_DESKTOP_TOKEN = token;
    if (cfg.ffmpegPath) env.AMOEBA_FFMPEG_PATH = cfg.ffmpegPath;
    if (cfg.renderToolsDir) env.AMOEBA_RENDER_TOOLS_DIR = cfg.renderToolsDir;
    // 令牌只经 env.AMOEBA_DESKTOP_TOKEN 注入，biliup server 无 --desktop-token 参数。

    const isWin = process.platform === 'win32';
    let proc;
    try {
      proc = spawn(binary, args, {
        env,
        windowsHide: true,
        detached: !isWin, // Unix 下成为进程组 leader，便于 kill(-pid)
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      update({ lastError: 'spawn failed: ' + (e?.message || e) });
      return;
    }
    child = proc;
    childPid = proc.pid;
    update({ pid: childPid, mode: 'sidecar', capabilities: cap });
    let stderr = '';
    proc.stderr?.on('data', (buf) => {
      const s = buf.toString('utf8');
      stderr = (stderr + s).slice(-4000);
      log('warn', 'engine stderr: ' + s.trim().slice(0, 300));
    });
    proc.stdout?.on('data', () => { /* drain */ });
    proc.on('error', (e) => update({ lastError: 'child error: ' + (e?.message || e) }));
    proc.on('exit', (code, sig) => {
      // BUG-12：旧进程 exit 回调不得误伤新拉起的进程。
      if (child !== proc) return;
      if (!closing) update({ ready: false, pid: null, lastError: 'engine exited code=' + code + ' sig=' + (sig || '') });
      child = null; childPid = null;
    });
    log('info', 'spawned engine pid=' + childPid + ' port=' + port + ' mode=sidecar');
    startPolling();
  }

  function startRemote() {
    const r = (configStore.raw() || {}).remote || {};
    if (!r.baseUrl) { update({ lastError: 'remote baseUrl not configured' }); return; }
    try {
      const u = new URL(r.baseUrl);
      if (!['http:', 'https:'].includes(u.protocol)) throw new Error('unsupported protocol');
      baseUrl = u.toString().replace(/\/$/, '');
      refreshConfig();
      update({ mode: 'remote', ready: true, lastError: '' });
      log('info', 'remote mode configured: ' + baseUrl + ' auth=' + (r.authMode || 'none'));
    } catch (e) {
      update({ lastError: 'invalid remote baseUrl: ' + (e?.message || e) });
    }
  }

  // 让出一次 macrotask（check 阶段），使 poll 阶段已排队的连接先被处理；
  // startSidecar 内 detectCapabilities 的 spawnSync 最多同步阻塞 8s，不能抢在就绪探测前。
  const yieldMacrotask = () => new Promise((r) => setImmediate(r));

  // start 不阻塞 10s 门禁：仅登记状态，实际拉起/探活在串行状态机中进行。
  function start() {
    return serializeTask(async () => {
      if (closing) return;
      if (mode === 'remote') startRemote();
      else {
        update({ mode: 'sidecar', ready: false });
        await yieldMacrotask();
        if (closing) return;
        await startSidecar();
      }
    }).catch((e) => update({ lastError: String(e) }));
  }

  // BUG-12/13：restart 先停旧进程并等退出，再重读 config（使 mode 切换与 remote.token 更新生效）。
  function restart() {
    return serializeTask(async () => {
      if (closing) return;
      await stopCurrentChild();
      stopPolling();
      baseUrl = '';
      update({ ready: false, lastError: '' });
      const raw = refreshConfig();
      if (mode === 'remote') startRemote();
      else { await yieldMacrotask(); if (closing) return raw; await startSidecar(); }
      return raw;
    }).catch((e) => update({ lastError: String(e) }));
  }

  // dispose 精准回收：先标记 closing → 关 stdin 优雅退出 1.1–1.2s → 超时进程树强杀。
  function dispose() {
    // 必须在进入串行队列前置位 closing，才能立刻打断在途的 start()/restart()（如 freePort 等待）。
    closing = true;
    stopPolling();
    return serializeTask(async () => {
      await stopCurrentChild();
    });
  }

  return { start, restart, dispose, getStatus, getConnection };
}
