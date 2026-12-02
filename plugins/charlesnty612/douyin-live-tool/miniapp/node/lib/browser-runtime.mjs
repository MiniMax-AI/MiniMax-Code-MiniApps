// BrowserRuntime：为每个账号建立独立的持久浏览器上下文。
// 每个账号一个独立 userDataDir，登录态不共用，杜绝跨账号串号。
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { ok, fail, isOk } from './result.mjs';

const fsSync = () => require('node:fs');
const fsPromises = () => require('node:fs/promises');

// 账号目录名：可读前缀 + accountId 的稳定 hash。
// 旧实现只做字符替换，a/b 与 a_b、达人A 与 达人B 会落到同一目录，
// 清除其中一条就等于删掉另一条的登录态。hash 后缀保证不同 accountId 永不碰撞。
const PROFILE_PREFIX_MAX = 24;
export function profileDirName(accountId) {
  const raw = String(accountId ?? '');
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, PROFILE_PREFIX_MAX);
  // 全是替换出来的下划线（例如纯中文账号）对排查没帮助，统一用 acct 作可读前缀
  const prefix = /[a-zA-Z0-9]/.test(cleaned) ? cleaned : 'acct';
  const digest = createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 12);
  return `${prefix}__${digest}`;
}
// 历史目录名（纯字符替换）：仅用于迁移/清除旧数据，绝不用于新会话
export function legacyProfileDirName(accountId) {
  return String(accountId ?? '').replace(/[^a-zA-Z0-9_-]/g, '_');
}

const require = createRequire(import.meta.url);
const { chromium } = require('../vendor/playwright-core');

// 平台支持范围：候选路径只有 Windows 的 Chrome/Edge，且未在 macOS/Linux 上验证过，
// 所以只声明支持 Windows，不做兼容性承诺（未验证的平台不许宣称支持）。
export const SUPPORTED_PLATFORMS = ['win32'];
export function platformSupportError(platform = process.platform) {
  if (SUPPORTED_PLATFORMS.includes(platform)) return null;
  return `当前平台（${platform}）不受支持：本工具目前只支持 Windows。` +
    '未在 macOS/Linux 上验证过浏览器路径，因此不承诺可用；请在 Windows 上运行 Mini App。';
}

// 候选 Chromium 可执行文件：系统级安装 + 用户级安装（%LOCALAPPDATA%），交由调用方注入覆盖。
// 用户级安装很常见（Chrome 默认装到用户目录），只查 Program Files 会误报「未找到浏览器」。
const LOCAL_BROWSERS = [
  ['LOCALAPPDATA', 'Google/Chrome/Application/chrome.exe'],
  ['LOCALAPPDATA', 'Microsoft/Edge/Application/msedge.exe'],
];
export const CHROME_CANDIDATES = Object.freeze([
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ...LOCAL_BROWSERS.map(([env, rest]) => {
    const base = process.env[env];
    return base ? path.join(base, rest).replace(/\\/g, '/') : null;
  }).filter(Boolean),
]);

// 有界等待：单个浏览器上下文关闭卡住时，不能拖死整个退出流程
const withTimeout = (promise, ms) => new Promise((resolve) => {
  let timer = null;
  const done = (v) => { if (timer) { clearTimeout(timer); timer = null; } resolve(v); };
  timer = setTimeout(() => done(false), ms);
  timer.unref?.();
  Promise.resolve(promise).then(() => done(true), () => done(false));
});

// 会话能否复用：上下文、页面、headless 三者任一不满足都必须重建。
// 抽成纯函数，回归可直接核对判定（不需要真的拉起浏览器进程）。
export function sessionNeedsRebuild(existing, headless) {
  if (!existing) return { rebuild: false, reason: 'none' };
  if (existing.context?.isClosed?.() === true) return { rebuild: true, reason: 'context-closed' };
  if (!existing.page || existing.page.isClosed?.() === true) return { rebuild: true, reason: 'page-closed' };
  if (existing.headless !== headless) return { rebuild: true, reason: 'headless-changed' };
  return { rebuild: false, reason: 'reuse' };
}

export class BrowserRuntime {
  constructor({ dataDir, logger, executablePath } = {}) {
    if (!dataDir) throw new Error('dataDir 缺失');
    this.dataDir = dataDir;
    this.logger = logger || { info(){}, warn(){}, error(){} };
    this.executablePath = executablePath || null;
    this.contexts = new Map(); // accountId -> { context, page, userDataDir, headless, sessionId }
    this.launchFlights = new Map(); // accountId -> 启动中的 Promise（单飞，防并发双窗口）
    this.sessionSeq = 0;
    this.disposed = false;
  }
  resolveExecutable() {
    const fs = require('node:fs');
    if (this.executablePath && fs.existsSync(this.executablePath)) return this.executablePath;
    for (const c of CHROME_CANDIDATES) if (fs.existsSync(c)) return c;
    return null;
  }
  // 会话隔离：每个「身份:账号」一个独立 userDataDir，达人/商家绝不共用 cookie 目录
  userDataDir(accountId) {
    const raw = String(accountId ?? '').trim();
    if (!raw) throw new Error('accountId 不能为空：拒绝把账号目录指向 profiles 根目录');
    return path.join(this.profilesRoot(), profileDirName(raw));
  }
  legacyUserDataDir(accountId) {
    const raw = String(accountId ?? '').trim();
    if (!raw) throw new Error('accountId 不能为空：拒绝把历史账号目录指向 profiles 根目录');
    return path.join(this.profilesRoot(), legacyProfileDirName(raw));
  }
  profilesRoot() { return path.join(this.dataDir, 'browser-profiles'); }
  // 磁盘上实际存在的 profile 目录名（不依赖「是否打开过会话」）
  async listProfileDirs() {
    const fs = fsPromises();
    try {
      const entries = await fs.readdir(this.profilesRoot(), { withFileTypes: true });
      return entries.filter((e) => e.isDirectory()).map((e) => e.name);
    } catch (e) {
      if (e && e.code === 'ENOENT') return [];
      throw e;
    }
  }
  // 历史目录迁移：新目录不存在而旧目录存在时改名过去，避免旧登录态丢失。
  // 迁移失败不阻断启动（仍可用新目录重新登录），但要留下 warn 便于排查。
  async migrateLegacyDir(accountId) {
    const fs = fsPromises();
    const next = this.userDataDir(accountId);
    const legacy = this.legacyUserDataDir(accountId);
    if (path.resolve(next) === path.resolve(legacy)) return false;
    try {
      await fs.access(next);
      return false; // 新目录已存在：不动旧目录（可能是另一账号的历史残留，绝不合并）
    } catch {}
    try {
      await fs.access(legacy);
    } catch { return false; }
    try {
      await fs.rename(legacy, next);
      this.logger.info('已迁移历史登录目录：' + accountId);
      return true;
    } catch (e) {
      this.logger.warn('迁移历史登录目录失败（继续使用新目录）：' + (e?.message || String(e)));
      return false;
    }
  }
  // 删除一个目录并回读校验：只有确认目录已不存在才算删掉（绝不先报告成功）
  async #removeDirVerified(dir) {
    // 不可逆删除的硬边界：目标必须严格位于 profilesRoot 的子目录内。
    // 空 accountId 曾让 legacyUserDataDir('') 指向 profilesRoot 本身，
    // 一步删掉全部账号的登录态——这里在删除前再兜一层，纵深防御。
    const root = path.resolve(this.profilesRoot());
    const resolved = path.resolve(dir);
    if (resolved === root || !resolved.startsWith(root + path.sep)) {
      return { ok: false, message: '拒绝删除 profiles 根目录或越界路径' };
    }
    const fs = fsPromises();
    try {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch (e) {
      if (e && e.code === 'ENOENT') return { ok: true };
      return { ok: false, message: '删除目录失败：' + (e?.message || String(e)) };
    }
    try {
      await fs.access(dir);
      return { ok: false, message: '删除后目录仍存在（可能被占用）' };
    } catch (e) {
      // 只有 ENOENT 才能证明「目录真的没了」；EACCES/EPERM 等权限异常
      // 不是删除成功的证据，必须如实报失败，绝不误判为已删除。
      if (e && e.code === 'ENOENT') return { ok: true };
      return { ok: false, message: '删除后回读失败，无法确认已删除：' + (e?.message || String(e)) };
    }
  }
  async getSession(accountId, { headless = false } = {}) {
    if (this.disposed) return fail(new Error('运行时已释放'));
    // 单飞：同一 accountId 的并发启动共享同一个 Promise，绝不拉起双窗口/双进程。
    const inflight = this.launchFlights.get(accountId);
    if (inflight) return inflight;
    const flight = this.#getSessionOnce(accountId, headless);
    this.launchFlights.set(accountId, flight);
    try { return await flight; }
    finally { if (this.launchFlights.get(accountId) === flight) this.launchFlights.delete(accountId); }
  }
  async #getSessionOnce(accountId, headless) {
    const existing = this.contexts.get(accountId);
    if (existing) {
      const verdict = sessionNeedsRebuild(existing, headless);
      if (!verdict.rebuild) return ok(existing);
      this.logger.info('重建浏览器会话：' + accountId + '（' + verdict.reason + '）');
      await this.closeSession(accountId);
    }
    const exe = this.resolveExecutable();
    if (!exe) return fail(new Error('未找到本机 Chromium/Chrome/Edge，请先安装浏览器'));
    await this.migrateLegacyDir(accountId);
    const dir = this.userDataDir(accountId);
    let context = null;
    try {
      context = await chromium.launchPersistentContext(dir, {
        executablePath: exe,
        headless,
        args: ['--no-sandbox', '--disable-blink-features=AutomationControlled'],
        viewport: { width: 1280, height: 800 },
      });
      // dispose() 可能在 await launch 期间发生：绝不能把新拉起的进程留在池外变孤儿。
      if (this.disposed) {
        try { await context.close(); } catch {}
        return fail(new Error('运行时已释放'));
      }
      const page = context.pages()[0] || await context.newPage();
      const session = { context, page, userDataDir: dir, accountId, headless, sessionId: ++this.sessionSeq };
      context.on('close', () => {
        const cur = this.contexts.get(accountId);
        if (cur && cur.sessionId === session.sessionId) this.contexts.delete(accountId);
      });
      this.contexts.set(accountId, session);
      this.logger.info(`浏览器会话已建立：${accountId}`);
      return ok(session);
    } catch (e) {
      // 启动链路任一步失败（含 newPage）都要关掉刚拉起的上下文，不留孤儿进程。
      if (context) { try { await context.close(); } catch {} }
      return fail(new Error(`浏览器启动失败：${e.message}`));
    }
  }
  // 账号作用域新页：等价于 BrowserSession.newTab，杜绝共享 context 串号
  async newTab(accountId, url) {
    const s = this.contexts.get(accountId);
    if (!s) return fail(new Error('账号尚未连接'));
    let page = null;
    try {
      page = await s.context.newPage();
      if (url && url !== 'about:blank') await page.goto(url, { waitUntil: 'domcontentloaded' });
      return ok(page);
    } catch (e) {
      // goto 失败时关掉刚新建的标签，绝不把空页/半加载页留在上下文里泄漏。
      if (page) { try { await page.close(); } catch {} }
      return fail(new Error(`新开标签失败：${e.message}`));
    }
  }
  // 当前持有浏览器上下文的账号列表（供失败路径与断开时全量回收）
  listSessions() { return [...this.contexts.keys()]; }
  // 断开：关闭该账号浏览器上下文（登录态保留在 userDataDir 磁盘）
  async closeSession(accountId) {
    const s = this.contexts.get(accountId);
    if (!s) return;
    this.contexts.delete(accountId);
    try { await s.context.close(); } catch (e) { this.logger.warn(`关闭浏览器失败：${e.message}`); }
  }
  // 删除账号：先关会话，再清磁盘登录态，最后回读确认
  // 新目录与历史目录都要删；删完逐个回读，只有都不存在才返回成功。
  async purgeAccount(accountId, { keepLegacy = false } = {}) {
    await this.closeSession(accountId);
    const dirs = [this.userDataDir(accountId)];
    // 历史目录名是纯字符替换，可能与其他账号碰撞；调用方判定有碰撞时
    // 要求保留 legacy 目录，宁可留下残留也不误删另一个账号的登录态。
    if (!keepLegacy) dirs.push(this.legacyUserDataDir(accountId));
    const targets = [...new Set(dirs.map((p) => path.resolve(p)))];
    for (const dir of targets) {
      const r = await this.#removeDirVerified(dir);
      if (!r.ok) return fail(new Error(`清除登录数据失败：${r.message}`));
    }
    return ok(true);
  }
  // 全量清除：不依赖「当前打开过哪些会话」，直接扫描 browser-profiles 下全部目录逐个删除并回读。
  // 失败项如实返回（目录名 + 原因），由 domain 决定保留哪些账号记录。
  async purgeAllProfiles() {
    for (const id of this.listSessions()) await this.closeSession(id);
    let dirs;
    try { dirs = await this.listProfileDirs(); }
    catch (e) { return fail(new Error('读取账号登录目录失败：' + (e?.message || String(e)))); }
    const failed = [];
    for (const name of dirs) {
      const r = await this.#removeDirVerified(path.join(this.profilesRoot(), name));
      if (!r.ok) failed.push({ dir: name, message: r.message });
    }
    if (failed.length) {
      return fail(Object.assign(new Error(`有 ${failed.length} 个账号目录清除失败，可重试`), { code: 'PURGE_FAILED', failed }));
    }
    return ok({ removed: dirs.length });
  }
  // dispose：关闭全部自启浏览器进程（2 秒内完成）
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const entries = [...this.contexts.values()];
    this.contexts.clear();
    // 每个关闭都有界：单个僵尸浏览器进程不能拖死整个退出流程
    await Promise.all(entries.map(s => withTimeout(s.context.close().catch(() => {}), 1500)));
    this.logger.info('浏览器运行时已释放');
  }
}
