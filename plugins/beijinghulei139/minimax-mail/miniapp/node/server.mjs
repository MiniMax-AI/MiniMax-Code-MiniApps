import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MAX_BODY_BYTES = 40 * 1024 * 1024;
const BACKEND_READY_TIMEOUT_MS = 15000;
let lastBackendStderrTail = '';

function resolveBackendBinary(context) {
  const exeName = process.platform === 'win32' ? 'minimax-mail.exe' : 'minimax-mail';
  const candidates = [];
  if (process.env.MINIMAX_MAIL_BACKEND_BIN) candidates.push(process.env.MINIMAX_MAIL_BACKEND_BIN);
  candidates.push(join(context.pluginRoot, 'miniapp', 'node', 'bin', exeName));
  candidates.push(join(homedir(), '.minimax', 'bin', exeName));
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) return candidate;
    } catch {
      /* ignore */
    }
  }
  return null;
}

function resolveAppVersion(pluginRoot) {
  for (const candidate of ['.minimax-plugin/plugin.json', 'package.json']) {
    try {
      const manifest = JSON.parse(readFileSync(join(pluginRoot, candidate), 'utf8'));
      const version = typeof manifest.version === 'string' ? manifest.version.trim() : '';
      if (version && /^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(version)) return version;
    } catch {
      /* 尝试下一个来源 */
    }
  }
  return '';
}

function spawnBackend(bin, env, logger) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let settled = false;
    let stdoutBuffer = '';
    let stderrTail = '';
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      reject(new Error('本地邮件后端启动超时'));
    }, BACKEND_READY_TIMEOUT_MS);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    child.stdout.on('data', (chunk) => {
      if (settled) return;
      stdoutBuffer += chunk;
      let idx;
      while ((idx = stdoutBuffer.indexOf('\n')) >= 0) {
        const line = stdoutBuffer.slice(0, idx).trim();
        stdoutBuffer = stdoutBuffer.slice(idx + 1);
        if (!line.startsWith('MINIMAX_MAIL_READY')) continue;
        const jsonPart = line.slice('MINIMAX_MAIL_READY'.length).trim();
        let port = 0;
        try {
          const payload = JSON.parse(jsonPart);
          port = Number(payload.port) || 0;
        } catch {
          port = 0;
        }
        if (!port) continue;
        settled = true;
        clearTimeout(timer);
        // 后续 stdout 只做丢弃，避免管道写满阻塞子进程。
        child.stdout.resume();
        resolve({ child, port });
        return;
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk).slice(-4000);
      lastBackendStderrTail = stderrTail;
      if (!settled) return;
      for (const raw of chunk.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        logger?.info?.('backend-log', { line: line.slice(0, 400) });
      }
    });

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`无法启动本地邮件后端：${error.message}`));
    });

    child.on('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const detail = stderrTail.trim().split(/\r?\n/).slice(-3).join(' | ');
      reject(new Error(`本地邮件后端提前退出（code=${code}, signal=${signal}）${detail ? `：${detail}` : ''}`));
    });
  });
}

function agentErrorMessage(error) {
  const code = String(error?.code || '').toUpperCase();
  if (code === 'PERMISSION_DENIED') {
    return '宿主 AI 权限已被拒绝：请重新触发操作，并在宿主的授权提示中点击“允许本次”或“始终允许”';
  }
  if (code === 'APPROVAL_REQUIRED') {
    return '需要先打开 MiniMax Mail 页面并允许宿主 AI 权限';
  }
  if (code === 'NOT_PERMITTED') {
    return '插件未声明宿主 AI 权限（agent: run），请在插件设置中检查权限';
  }
  if (code === 'BUSY') {
    return '宿主 AI 当前繁忙，请稍后再试';
  }
  return String(error?.message || error || '宿主 AI 调用失败');
}

/**
 * 本地回环桥接：Rust 后端通过带共享密钥的 TCP 请求调用 MiniMax Code 宿主提供的 Agent 模型。
 * 每个请求执行一次 context.agent.run，响应只返回最终文本与模型标识，不记录邮件内容。
 */
function startHostAgentBridge(context) {
  const agent = context.agent;
  if (!agent || typeof agent.run !== 'function') return Promise.resolve(null);
  if (typeof context.capabilities?.has === 'function' && context.capabilities.has('agent.run') === false) {
    return Promise.resolve(null);
  }
  const secret = randomBytes(24).toString('hex');
  const sockets = new Set();

  async function runAgent(req) {
    const text = [req.system, req.user]
      .filter((s) => typeof s === 'string' && s.length > 0)
      .join('\n\n');
    if (!text.trim()) throw new Error('缺少提示内容');
    let result;
    try {
      result = await agent.run({ text });
    } catch (error) {
      throw new Error(agentErrorMessage(error));
    }
    if (result && result.status === 'finished' && !result.pendingQuestion) {
      const out = String(result.text || '').trim();
      if (!out) throw new Error('宿主 AI 返回了空内容');
      const model =
        result.model && typeof result.model === 'object'
          ? String(result.model.modelId || result.model.model || '').trim()
          : '';
      return { text: out, model };
    }
    if (result && result.status === 'aborted') throw new Error('宿主 AI 请求已取消');
    if (result && result.pendingQuestion) throw new Error('宿主 AI 需要交互确认，无法用于本次自动分析');
    const detail = result?.error?.message || (typeof result?.error === 'string' ? result.error : '');
    throw new Error(detail || `宿主 AI 未完成（${result?.status || 'unknown'}）`);
  }

  return new Promise((resolve) => {
    const server = createNetServer((socket) => {
      sockets.add(socket);
      socket.setEncoding('utf8');
      let buffer = '';
      let chain = Promise.resolve();
      const cleanup = () => sockets.delete(socket);
      socket.on('close', cleanup);
      socket.on('error', cleanup);
      async function handleLine(line) {
        let response;
        try {
          const req = JSON.parse(line);
          if (!req || req.secret !== secret) {
            response = { ok: false, error: 'unauthorized' };
          } else {
            const out = await runAgent(req);
            response = { ok: true, text: out.text, model: out.model };
          }
        } catch (error) {
          response = { ok: false, error: String(error?.message || '宿主 AI 调用失败') };
        }
        try {
          socket.write(`${JSON.stringify(response)}\n`);
        } catch {
          /* ignore */
        }
      }
      socket.on('data', (chunk) => {
        buffer += chunk;
        let idx;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 1);
          if (!line.trim()) continue;
          chain = chain.then(() => handleLine(line)).catch(() => undefined);
        }
      });
    });
    server.once('error', () => resolve(null));
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      if (!port) {
        try {
          server.close();
        } catch {
          /* ignore */
        }
        resolve(null);
        return;
      }
      resolve({
        port,
        secret,
        close: () => {
          for (const s of sockets) {
            try {
              s.destroy();
            } catch {
              /* ignore */
            }
          }
          sockets.clear();
          try {
            server.close();
          } catch {
            /* ignore */
          }
        },
      });
    });
  });
}

function sendJson(response, status, payload) {
  if (response.headersSent) {
    try {
      response.end();
    } catch {
      /* ignore */
    }
    return;
  }
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  response.end(body);
}

export async function start(context) {
  const logger = context.logger;
  const bin = resolveBackendBinary(context);
  if (!bin) {
    throw new Error('未找到 Rust 邮件后端可执行文件（miniapp/node/bin/minimax-mail.exe）');
  }

  const dataDir = join(context.dataDir, 'mail-backend');
  mkdirSync(dataDir, { recursive: true });
  const token = randomBytes(32).toString('hex');

  // 轻量生命周期日志（不含凭据）：便于排查宿主停止/清理过程。
  const lifecycleLogPath = join(context.dataDir, 'runtime-lifecycle.log');
  const lifecycleLog = (event, fields) => {
    try {
      if (existsSync(lifecycleLogPath) && statSync(lifecycleLogPath).size > 256 * 1024) {
        writeFileSync(lifecycleLogPath, '', 'utf8');
      }
      const detail = fields ? ` ${JSON.stringify(fields)}` : '';
      appendFileSync(lifecycleLogPath, `${new Date().toISOString()} ${event}${detail}\n`, 'utf8');
    } catch {
      /* 诊断日志写入失败不影响主流程 */
    }
  };
  lifecycleLog('start.begin', { pid: process.pid });

  const hostAgent = await startHostAgentBridge(context);
  const backendEnv = {
    MINIMAX_MAIL_DATA_DIR: dataDir,
    MINIMAX_MAIL_HOST: '127.0.0.1',
    MINIMAX_MAIL_PORT: '0',
    MINIMAX_MAIL_TOKEN: token,
    RUST_BACKTRACE: '1',
    ...(hostAgent
      ? {
          MINIMAX_MAIL_HOST_AGENT_ADDR: `127.0.0.1:${hostAgent.port}`,
          MINIMAX_MAIL_HOST_AGENT_SECRET: hostAgent.secret,
        }
      : {}),
  };

  let { child, port: backendPort } = await spawnBackend(bin, backendEnv, logger);
  let disposed = false;

  // 静态资源在启动时读入内存，避免运行期文件路径差异。
  const clientRoot = join(context.pluginRoot, 'miniapp', 'client');
  const appVersion = resolveAppVersion(context.pluginRoot);
  const versionLabel = appVersion ? `v${appVersion}` : '';
  const [indexTemplate, appCss, appJs] = await Promise.all([
    readFile(join(clientRoot, 'index.html'), 'utf8'),
    readFile(join(clientRoot, 'app.css')),
    readFile(join(clientRoot, 'app.js')),
  ]);
  const indexHtml = Buffer.from(
    indexTemplate.replace(/\{\{APP_VERSION_LABEL\}\}/g, versionLabel),
    'utf8',
  );
  const staticFiles = new Map([
    ['/', { body: indexHtml, type: 'text/html; charset=utf-8' }],
    ['/index.html', { body: indexHtml, type: 'text/html; charset=utf-8' }],
    ['/dashboard', { body: indexHtml, type: 'text/html; charset=utf-8' }],
    ['/app.css', { body: appCss, type: 'text/css; charset=utf-8' }],
    ['/app.js', { body: appJs, type: 'application/javascript; charset=utf-8' }],
  ]);

  function isProxiedPath(pathname) {
    return pathname.startsWith('/api/') || pathname === '/api' || pathname === '/health' || pathname === '/mcp/mail';
  }

  function proxyRequest(clientReq, clientRes) {
    if (disposed) {
      sendJson(clientRes, 503, { error: { message: '本地邮件服务正在关闭' } });
      return;
    }
    const headers = {};
    for (const [key, value] of Object.entries(clientReq.headers)) {
      if (!value) continue;
      const lower = key.toLowerCase();
      if (lower === 'host' || lower === 'connection' || lower === 'authorization' || lower === 'x-mail-token') continue;
      headers[lower] = value;
    }
    headers['x-mail-token'] = token;
    if (!headers['content-type'] && (clientReq.method === 'POST' || clientReq.method === 'PUT')) {
      headers['content-type'] = 'application/json';
    }

    let received = 0;
    const proxyReq = httpRequest(
      {
        host: '127.0.0.1',
        port: backendPort,
        method: clientReq.method,
        path: clientReq.url || '/',
        headers,
        // 不复用连接池，避免关闭时残留 keep-alive 套接字。
        agent: false,
      },
      (proxyRes) => {
        clientRes.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(clientRes);
      },
    );

    proxyReq.on('error', (error) => {
      logger?.info?.('proxy-error', { message: error.message });
      if (!clientRes.headersSent) {
        sendJson(clientRes, 502, { error: { message: `本地邮件服务暂时不可用：${error.message}` } });
      } else {
        clientRes.end();
      }
    });

    clientReq.on('data', (chunk) => {
      received += chunk.length;
      if (received > MAX_BODY_BYTES) {
        proxyReq.destroy();
        if (!clientRes.headersSent) {
          sendJson(clientRes, 413, { error: { message: '请求体过大（上限 40MB）' } });
        }
        clientReq.destroy();
      }
    });
    clientReq.on('aborted', () => proxyReq.destroy());
    clientReq.pipe(proxyReq);
  }

  const server = createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://miniapp.local');
    } catch {
      sendJson(res, 400, { error: { message: '无效的请求路径' } });
      return;
    }

    if (url.pathname.startsWith('/__mavis/')) {
      sendJson(res, 404, { error: { message: 'not_found' } });
      return;
    }

    if (isProxiedPath(url.pathname)) {
      proxyRequest(req, res);
      return;
    }

    const isRead = req.method === 'GET' || req.method === 'HEAD';
    if (isRead) {
      const asset = staticFiles.get(url.pathname);
      if (asset) {
        res.writeHead(200, {
          'content-type': asset.type,
          'content-length': asset.body.length,
          'cache-control': 'no-store',
        });
        res.end(req.method === 'HEAD' ? undefined : asset.body);
        return;
      }
      // SPA 路由回退：无扩展名的 GET 请求返回 index.html。
      if (!/\.[a-z0-9]+$/i.test(url.pathname)) {
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-length': indexHtml.length,
          'cache-control': 'no-store',
        });
        res.end(req.method === 'HEAD' ? undefined : indexHtml);
        return;
      }
    }
    sendJson(res, 404, { error: { message: 'not_found' } });
  });

  // 长连接（MCP 流或长时间 AI 请求）不主动超时。
  server.requestTimeout = 0;
  server.headersTimeout = 65000;
  server.keepAliveTimeout = 65000;

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });

  // 后端进程意外退出时，尝试在同一数据目录上重新拉起，保持页面可用。
  let restarting = false;
  attachExitHandler();

  function attachExitHandler() {
    child.on('exit', (code, signal) => {
      if (disposed || restarting) return;
      logger?.info?.('backend-exit', { code, signal });
      if (!disposed) {
        lifecycleLog('backend.exit_unexpected', {
          code,
          signal,
          stderr: lastBackendStderrTail.slice(-1500),
        });
      }
      restarting = true;
      spawnBackend(bin, backendEnv, logger)
        .then((next) => {
          if (disposed) {
            try {
              next.child.kill();
            } catch {
              /* ignore */
            }
            return;
          }
          child = next.child;
          backendPort = next.port;
          restarting = false;
          logger?.info?.('backend-restarted', { port: backendPort });
          attachExitHandler();
        })
        .catch((error) => {
          restarting = false;
          logger?.info?.('backend-restart-failed', { message: error.message });
        });
    });
  }

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    disposed = true;
    lifecycleLog('dispose.begin', { pid: process.pid });
    try {
      hostAgent?.close();
    } catch {
      /* ignore */
    }
    context.signal.removeEventListener('abort', onAbort);
    disposal = new Promise((resolve) => {
      let finished = false;
      let failSafeTimer;
      let childExited = false;
      let serverClosed = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        if (failSafeTimer) clearTimeout(failSafeTimer);
        lifecycleLog('dispose.done', { childExited, serverClosed });
        // 仅当运行在宿主 runner（存在 IPC 通道或入口为 host-runner.js）时启用：
        // dispose 完成后直接结束本进程，确保宿主稳定拿到 Node 根进程已退出的证明，
        // 不再依赖事件循环排空（keep-alive 套接字、未关闭的流等都可能让它迟迟不退出）。
        const inHostRunner =
          typeof process.send === 'function' ||
          process.argv.some((arg) => /host-runner\.js$/i.test(arg));
        if (inHostRunner) {
          lifecycleLog('dispose.force_exit', { pid: process.pid });
          try {
            process.exit(0);
          } catch {
            /* ignore */
          }
        }
        resolve();
      };
      const maybeFinish = () => {
        if (childExited && serverClosed) finish();
      };
      const currentNode = child;
      if (currentNode.exitCode !== null || currentNode.signalCode !== null) {
        childExited = true;
      } else {
        currentNode.once('exit', (code, signal) => {
          lifecycleLog('backend.exit', { code, signal });
          childExited = true;
          maybeFinish();
        });
      }
      try {
        currentNode.kill();
      } catch {
        /* ignore */
      }
      try {
        server.closeAllConnections?.();
      } catch {
        /* ignore */
      }
      try {
        server.close(() => {
          serverClosed = true;
          maybeFinish();
        });
      } catch {
        serverClosed = true;
      }
      failSafeTimer = setTimeout(finish, 800);
      failSafeTimer.unref?.();
    });
    return disposal;
  };

  const onAbort = () => {
    lifecycleLog('signal.abort', { pid: process.pid });
    void dispose().catch(() => undefined);
  };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) await dispose();

  lifecycleLog('start.ready', { pid: process.pid, backendPort, version: versionLabel || 'unknown' });
  logger?.info?.('backend-ready', { port: backendPort, binary: basenameSafe(bin) });
  return { dispose };
}

function basenameSafe(p) {
  const parts = String(p).split(/[\\/]/);
  return parts[parts.length - 1] || p;
}
