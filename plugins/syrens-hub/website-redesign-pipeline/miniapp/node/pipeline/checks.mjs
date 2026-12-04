// 自检编排：跑仓库里现成的检查脚本，解析 RESULT 行
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

export function runScript(cmd, args, { cwd, env = {}, timeout = 240000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env } });
    let stdout = '';
    let stderr = '';
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill('SIGKILL');
    }, timeout);
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}${error.message}`, killed });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: killed ? -1 : code, stdout, stderr, killed });
    });
  });
}

function parseResult(stdout) {
  const line = stdout.split('\n').reverse().find((l) => l.startsWith('RESULT '));
  if (!line) return null;
  try {
    return JSON.parse(line.slice(7).trim());
  } catch {
    return null;
  }
}

export async function checkContrast({ node, tools, siteRoot, build }) {
  const script = path.join(tools, 'check-contrast.mjs');
  const res = await runScript(node, [script], { cwd: siteRoot, env: { SITE_DIR: build } });
  const result = parseResult(res.stdout);
  return {
    name: '对比度断言',
    ok: res.code === 0 && !!result && result.failed === 0,
    detail: result
      ? `${result.total} 项断言，${result.total - result.failed} 通过，${result.failed} 不达标`
      : `脚本没有输出结果（退出码 ${res.code}）`,
    output: res.stdout.split('\n').filter((l) => l.startsWith('FAIL')).slice(0, 20),
    raw: result,
    exit: res.code,
  };
}

export async function checkLayout({ node, tools, siteRoot, build }) {
  const script = path.join(tools, 'capture.mjs');
  const port = await freePort();
  const cdpPort = await freePort();
  const res = await runScript(node, [script, 'layout'], {
    cwd: siteRoot,
    env: { SITE_ROOT: build, PAGE: 'index.html', PORT: String(port), CDP_PORT: String(cdpPort) },
    timeout: 300000,
  });
  const result = parseResult(res.stdout);
  return {
    name: '横向溢出 · 图片比例',
    ok: res.code === 0 && !!result && result.failed === 0,
    detail: result
      ? `三档视口 ${result.viewports} 档，图片 ${result.images ?? 0} 张次检查，${result.failed} 项不达标`
      : `脚本没有输出结果（退出码 ${res.code}）`,
    output: (result?.findings ?? []).map((f) => `[${f.viewport}] ${f.detail}`).slice(0, 20),
    raw: result,
    exit: res.code,
  };
}

export async function checkPublish({ node, tools, siteRoot, build, activeCss }) {
  const script = path.join(tools, 'check-publish.mjs');
  const res = await runScript(node, [script], { cwd: siteRoot, env: { SITE_DIR: build, ACTIVE_CSS: activeCss } });
  const result = parseResult(res.stdout);
  return {
    name: '上线前静态检查',
    ok: res.code === 0 && !!result && result.failed === 0,
    detail: result
      ? result.checks.map((c) => `${c.name}${c.ok ? '✓' : '✗'}`).join('　')
      : `脚本没有输出结果（退出码 ${res.code}）`,
    output: (result?.checks ?? []).filter((c) => !c.ok).map((c) => `${c.name}：${c.detail}`),
    raw: result,
    exit: res.code,
  };
}
