// 数据目录解析与浏览器启动器守卫：不接受环境变量重定向数据根目录，且不关闭浏览器沙箱。
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDataDir } from '../miniapp/node/lib/paths.mjs';
import { createPlaywrightLauncher, DEFAULT_LAUNCH_ARGS } from '../miniapp/node/lib/browser-launcher.mjs';
import { test, testAsync, assert, equal, tempDir, summary } from './_harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

test('resolveDataDir：忽略 KUAISHOU_LIVE_TOOL_DATA_DIR，始终落到宿主 dataDir 或插件 .local-data', () => {
  const prev = process.env.KUAISHOU_LIVE_TOOL_DATA_DIR;
  process.env.KUAISHOU_LIVE_TOOL_DATA_DIR = path.join(ROOT, 'outside-override-dir');
  try {
    const hostTarget = path.join(ROOT, 'host-data');
    equal(resolveDataDir({ dataDir: hostTarget, pluginRoot: ROOT }), path.resolve(hostTarget));

    const fallbackRoot = path.join(ROOT, 'plugin-root');
    equal(resolveDataDir({ pluginRoot: fallbackRoot }), path.join(path.resolve(fallbackRoot), '.local-data'));
    equal(resolveDataDir({ dataDir: '   ', pluginRoot: fallbackRoot }), path.join(path.resolve(fallbackRoot), '.local-data'));
  } finally {
    if (prev === undefined) delete process.env.KUAISHOU_LIVE_TOOL_DATA_DIR;
    else process.env.KUAISHOU_LIVE_TOOL_DATA_DIR = prev;
  }
});

test('DEFAULT_LAUNCH_ARGS：不包含 --no-sandbox，保留自动化标志', () => {
  assert(!DEFAULT_LAUNCH_ARGS.includes('--no-sandbox'), '不应包含 --no-sandbox');
  assert(DEFAULT_LAUNCH_ARGS.includes('--disable-blink-features=AutomationControlled'), '应保留自动化标志');
});

await testAsync('createPlaywrightLauncher：win32 启动参数不含 --no-sandbox', async () => {
  const calls = [];
  const fakeRequire = () => ({
    chromium: {
      async launchPersistentContext(userDataDir, options) {
        calls.push({ userDataDir, options });
        return { pages: () => [{}], async close() {} };
      },
    },
  });
  const launcher = createPlaywrightLauncher({
    executablePath: 'C:/fake/chrome.exe',
    requireImpl: fakeRequire,
    platform: 'win32',
  });
  await launcher.launch({ userDataDir: '/tmp/u', headless: true });
  equal(calls.length, 1);
  equal(calls[0].options.chromiumSandbox, true, '必须显式开启 chromiumSandbox');
  equal(calls[0].options.args, ['--disable-blink-features=AutomationControlled']);
  assert(!calls[0].options.args.includes('--no-sandbox'), '启动参数不应包含 --no-sandbox');
});

await testAsync('createPlaywrightLauncher：非 Windows 平台拒绝启动（BROWSER_NOT_FOUND）', async () => {
  const launcher = createPlaywrightLauncher({
    executablePath: 'C:/fake/chrome.exe',
    requireImpl: () => ({ chromium: { async launchPersistentContext() { throw new Error('should not run'); } } }),
    platform: 'linux',
  });
  let err = null;
  try {
    await launcher.launch({ userDataDir: '/tmp/u', headless: true });
  } catch (e) {
    err = e;
  }
  assert(err !== null, '非 Windows 平台应抛错');
  equal(err.code, 'BROWSER_NOT_FOUND');
});

test('源码守卫：paths.mjs 不含 KUAISHOU_LIVE_TOOL_DATA_DIR，browser-launcher.mjs 不含 --no-sandbox', () => {
  const pathsSrc = readFileSync(path.join(ROOT, 'miniapp/node/lib/paths.mjs'), 'utf8');
  const launcherSrc = readFileSync(path.join(ROOT, 'miniapp/node/lib/browser-launcher.mjs'), 'utf8');
  assert(!pathsSrc.includes('KUAISHOU_LIVE_TOOL_DATA_DIR'), 'paths.mjs 不应再读取 KUAISHOU_LIVE_TOOL_DATA_DIR');
  assert(!launcherSrc.includes('--no-sandbox'), 'browser-launcher.mjs 不应再包含 --no-sandbox');
  assert(launcherSrc.includes('chromiumSandbox: true'), 'browser-launcher.mjs 必须显式传入 chromiumSandbox: true');
});

async function captureVendorLaunchArgv({ headless }) {
  const td = tempDir('ks-pw-argv-');
  const userDataDir = path.join(td.dir, 'profile');
  const argvFile = path.join(td.dir, 'argv.json');
  const cp = createRequire(import.meta.url)('node:child_process');
  const origSpawn = cp.spawn;
  let spawned = null;
  let stubExe = process.execPath;

  if (process.platform !== 'win32') {
    const shQuote = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
    const recorderScript = path.join(td.dir, 'record-argv.mjs');
    writeFileSync(
      recorderScript,
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)));\n`,
      'utf8',
    );
    stubExe = path.join(td.dir, 'browser-stub.sh');
    writeFileSync(
      stubExe,
      `#!/bin/sh\nexec ${shQuote(process.execPath)} ${shQuote(recorderScript)} "$@"\n`,
      'utf8',
    );
    chmodSync(stubExe, 0o755);
  }

  cp.spawn = function (cmd, args, opts) {
    if (cmd === stubExe) {
      spawned = { cmd, args: [...(args || [])], shell: opts?.shell };
    }
    return origSpawn.apply(this, arguments);
  };

  let errMessage = '';
  try {
    const launcher = createPlaywrightLauncher({ executablePath: stubExe, platform: 'win32' });
    let ctx = null;
    try {
      ctx = await launcher.launch({ userDataDir, headless });
    } catch (e) {
      errMessage = String(e?.message || e);
    }
    if (ctx) {
      try { await ctx.close(); } catch {}
      throw new Error('stub 不应启动为真实浏览器上下文');
    }

    const launchLogLine = errMessage.split(/\r?\n/).find((l) => l.startsWith('<launching>')) || '';
    const stubArgv = process.platform !== 'win32'
      ? JSON.parse(readFileSync(argvFile, 'utf8'))
      : null;

    return { spawned, errMessage, launchLogLine, stubArgv };
  } finally {
    cp.spawn = origSpawn;
    td.cleanup();
  }
}

await testAsync('vendored playwright-core（默认有头）：真实进程 argv 开启沙箱且不含 --no-sandbox', async () => {
  const { spawned, errMessage, launchLogLine, stubArgv } = await captureVendorLaunchArgv({ headless: false });
  assert(spawned !== null, '应捕获到 vendored playwright-core 的 spawn 调用');
  assert(spawned.shell !== true, '不应通过 shell 启动浏览器');
  assert(spawned.args.includes('--disable-blink-features=AutomationControlled'), '应包含自动化标志');
  assert(spawned.args.some((a) => a.startsWith('--user-data-dir=')), '应包含 --user-data-dir');
  assert(!spawned.args.includes('--no-sandbox'), '真实进程 argv 不应包含 --no-sandbox');
  assert(!spawned.args.some((a) => a.includes('no-sandbox')), '真实进程 argv 不应包含任何 no-sandbox 参数');
  assert(launchLogLine.includes('--disable-blink-features=AutomationControlled'), '<launching> 日志应含自动化标志');
  assert(!launchLogLine.includes('--no-sandbox'), '<launching> 日志不应含 --no-sandbox');
  if (process.platform !== 'win32') {
    assert(Array.isArray(stubArgv), '非 Windows stub 应记录真实 argv');
    assert(stubArgv.includes('--disable-blink-features=AutomationControlled'), 'stub argv 应包含自动化标志');
    assert(!stubArgv.includes('--no-sandbox'), 'stub argv 不应包含 --no-sandbox');
  } else {
    assert(errMessage.includes('bad option: --disable-blink-features=AutomationControlled'), 'Windows stub stderr 应收到真实参数');
    assert(!errMessage.includes('--no-sandbox'), 'Windows stub stderr 不应出现 --no-sandbox');
  }
});

await testAsync('vendored playwright-core（无头模式）：真实进程 argv 含 --headless 且不含 --no-sandbox', async () => {
  const { spawned, errMessage, launchLogLine, stubArgv } = await captureVendorLaunchArgv({ headless: true });
  assert(spawned !== null, '应捕获到 vendored playwright-core 的 spawn 调用');
  assert(spawned.shell !== true, '不应通过 shell 启动浏览器');
  assert(spawned.args.includes('--headless'), '无头模式应包含 --headless');
  assert(spawned.args.includes('--disable-blink-features=AutomationControlled'), '应包含自动化标志');
  assert(spawned.args.some((a) => a.startsWith('--user-data-dir=')), '应包含 --user-data-dir');
  assert(!spawned.args.includes('--no-sandbox'), '真实进程 argv 不应包含 --no-sandbox');
  assert(!spawned.args.some((a) => a.includes('no-sandbox')), '真实进程 argv 不应包含任何 no-sandbox 参数');
  assert(launchLogLine.includes('--headless'), '<launching> 日志应含 --headless');
  assert(!launchLogLine.includes('--no-sandbox'), '<launching> 日志不应含 --no-sandbox');
  if (process.platform !== 'win32') {
    assert(Array.isArray(stubArgv), '非 Windows stub 应记录真实 argv');
    assert(stubArgv.includes('--headless'), 'stub argv 应包含 --headless');
    assert(!stubArgv.includes('--no-sandbox'), 'stub argv 不应包含 --no-sandbox');
  } else {
    assert(errMessage.includes('bad option: --disable-blink-features=AutomationControlled'), 'Windows stub stderr 应收到真实参数');
    assert(!errMessage.includes('--no-sandbox'), 'Windows stub stderr 不应出现 --no-sandbox');
  }
});

summary();
