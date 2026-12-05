// 数据目录解析与浏览器启动器守卫：不接受环境变量重定向数据根目录，且不关闭浏览器沙箱。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDataDir } from '../miniapp/node/lib/paths.mjs';
import { createPlaywrightLauncher, DEFAULT_LAUNCH_ARGS } from '../miniapp/node/lib/browser-launcher.mjs';
import { test, testAsync, assert, equal, summary } from './_harness.mjs';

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
});

summary();
