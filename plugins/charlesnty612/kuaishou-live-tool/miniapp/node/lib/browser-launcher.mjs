// 本机浏览器启动器：只用 Playwright 的持久化上下文，不自己管调试端口。
//
// 只声明支持 Windows：候选路径只有 Windows 的 Chrome/Edge，其他平台未验证，
// 未验证的能力不宣称支持。找不到浏览器时抛带 code 的错误，由上层转成用户可读提示。
import path from 'node:path';
import { createRequire } from 'node:module';

export const SUPPORTED_PLATFORMS = ['win32'];

export function platformSupportError(platform = process.platform) {
  if (SUPPORTED_PLATFORMS.includes(platform)) return null;
  return '当前平台（' + platform + '）未验证，本工具只支持 Windows。';
}

const localBrowser = (envName, rest) => {
  const base = process.env[envName];
  return base ? path.join(base, rest).split(path.sep).join('/') : null;
};

export const CHROME_CANDIDATES = Object.freeze([
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  localBrowser('LOCALAPPDATA', 'Google/Chrome/Application/chrome.exe'),
  localBrowser('LOCALAPPDATA', 'Microsoft/Edge/Application/msedge.exe'),
].filter(Boolean));

export function resolveBrowserExecutable({ existsSync = null, candidates = CHROME_CANDIDATES } = {}) {
  const fs = createRequire(import.meta.url)('node:fs');
  const exists = existsSync || ((p) => { try { return fs.existsSync(p); } catch { return false; } });
  for (const c of candidates) if (exists(c)) return c;
  return null;
}

export const DEFAULT_LAUNCH_ARGS = Object.freeze(['--disable-blink-features=AutomationControlled']);

/**
 * 启动器：launch({ userDataDir, headless, url }) -> 持久化上下文（含 cookies()/close()/newPage()）。
 * playwright-core 从随包 vendor 目录加载，不依赖全局安装。
 */
export function createPlaywrightLauncher({
  executablePath = null, viewport = { width: 1280, height: 800 }, requireImpl = null, platform = process.platform,
} = {}) {
  const req = requireImpl || createRequire(import.meta.url);
  let chromium = null;
  return {
    executablePath,
    async launch({ userDataDir, headless = false, url = '' } = {}) {
      const platformError = platformSupportError(platform);
      if (platformError) {
        const err = new Error(platformError);
        err.code = 'BROWSER_NOT_FOUND';
        throw err;
      }
      if (!chromium) chromium = req('../vendor/playwright-core').chromium;
      const exe = executablePath || resolveBrowserExecutable();
      if (!exe) {
        const err = new Error('未找到本机 Chrome/Edge，请先安装浏览器');
        err.code = 'BROWSER_NOT_FOUND';
        throw err;
      }
      const context = await chromium.launchPersistentContext(userDataDir, {
        executablePath: exe,
        headless: Boolean(headless),
        chromiumSandbox: true,
        args: [...DEFAULT_LAUNCH_ARGS],
        viewport,
      });
      if (url) {
        try {
          const page = context.pages()[0] || await context.newPage();
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
        } catch (e) {
          try { await context.close(); } catch {}
          throw new Error('打开登录页失败：' + (e?.message || String(e)));
        }
      }
      return context;
    },
  };
}
