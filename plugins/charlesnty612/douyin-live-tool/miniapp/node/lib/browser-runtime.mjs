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

// ===== 登录态落盘自检 =====
// 取证（2026-12-03，真实 Chrome + launchPersistentContext，目录用 icacls 拒绝写）：
//   ① 目录不可写 → launch 阶段直接抛错，文案是
//      "Failed to create a ProcessSingleton for your profile directory. This usually means that
//       the profile is already in use by another instance of Chromium."
//      —— 权限问题被说成「目录已被另一个实例占用」，用户据此只会去关浏览器，永远修不好；
//      context 未创建，目录里只留下 3 个 Crashpad 空壳目录。
//   ② 启动成功后才失去写权限 → 浏览器已打开的句柄仍可写，cookie 重启后仍在（不构成静默丢失）。
//   ③ 目录带只读属性但实际可写 → 正常可写（属性位不是判据）。
// 所以启动前先做一次真实写入探针；连接后再做一次落盘回执，让「没存下来」可被发现。
export const PROFILE_NOT_WRITABLE = 'PROFILE_NOT_WRITABLE';
const PROBE_PREFIX = '.miniapp-write-probe-';
const PROBE_PAYLOAD = 'persist-probe';
// 浏览器启动后必然写下的自有文件：缺了说明 profile 没真正落到本机磁盘。
const PROFILE_MARKERS = ['Local State', 'Default'];
// 授权 cookie 的平台域：达人走 buyin.jinritemai.com、商家走 fxg.jinritemai.com（同属 jinritemai.com），
// SSO 凭证另有 .douyin.com。只认这些域，避免把无关站点的 cookie 当成「登录态已落盘」的证据。
const AUTH_COOKIE_DOMAIN_SUFFIXES = ['jinritemai.com', 'douyin.com'];

// 探针路径：带 PID + 时间 + 随机后缀，保证同目录并发调用绝不互相覆盖。
// 单独导出是为了让「并发不撞名」可被纯函数测试守住，而不是只测最终 ok（同毫秒旧实现也会 ok）。
export function probeFilePath(dir) {
  return path.join(dir, PROBE_PREFIX + process.pid + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2));
}

// 真实写入探针：建目录 → 写 → 读回比对 → 删。只认文件系统事实，不看属性位/权限位。
export async function probeProfileWritable(dir) {
  const fs = fsPromises();
  const file = probeFilePath(dir);
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(file, PROBE_PAYLOAD, 'utf8');
    const back = await fs.readFile(file, 'utf8');
    if (back !== PROBE_PAYLOAD) return { ok: false, dir, reason: '写入后读回内容不一致' };
    return { ok: true, dir };
  } catch (e) {
    return { ok: false, dir, reason: (e?.code ? e.code + ': ' : '') + (e?.message || String(e)) };
  } finally {
    try { await fs.rm(file, { force: true }); } catch {}
  }
}

// 可执行提示：路径 + 怎么改权限/换目录。绝不只说「连接失败」。
export function profileWriteErrorText(dir, reason) {
  return '登录态目录不可写，已停止启动浏览器：' + dir + '\n原因：' + reason +
    '\n处理：① 把该目录（及上级 browser-profiles）的写权限交还给当前用户；' +
    '② 关闭可能锁定该目录的杀毒/同步软件后重试；' +
    '③ 仍不行就在「授权登录」点「清除本机登录数据」，换一个新目录重新扫码授权。';
}

// 连接后的落盘校验：目录此刻可写 + 浏览器确实把自己的 profile 写到了磁盘。
// 刻意不导出 storageState 明文：profile 里浏览器自己的 Cookies 库受 DPAPI 保护，
// 再写一份可复制的明文登录态等于把保护降级；这里只验证「写得进去」这一事实。
export async function verifyProfilePersisted(dir) {
  const probe = await probeProfileWritable(dir);
  if (!probe.ok) return { persisted: false, dir, reason: '目录不可写（' + probe.reason + '）' };
  const fs = fsPromises();
  const missing = [];
  for (const m of PROFILE_MARKERS) {
    try { await fs.access(path.join(dir, m)); } catch { missing.push(m); }
  }
  if (missing.length) {
    return { persisted: false, dir, reason: '浏览器未把 profile 写到本机（缺少 ' + missing.join('、') + '）' };
  }
  return { persisted: true, dir, reason: null };
}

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
  // browser 只是依赖缝：生产恒为真实 playwright-core，回归可注入替身验证「探针失败时根本不启动浏览器」。
  constructor({ dataDir, logger, executablePath, browser } = {}) {
    if (!dataDir) throw new Error('dataDir 缺失');
    this.dataDir = dataDir;
    this.logger = logger || { info(){}, warn(){}, error(){} };
    this.executablePath = executablePath || null;
    this.browser = browser || chromium;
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
    // 启动前写探针：目录不可写时 Playwright 会把权限问题报成「profile 已被另一个实例占用」，
    // 这里先在真实写入上失败，直接给出目录路径与可执行处置，绝不拉起浏览器。
    const probe = await probeProfileWritable(dir);
    if (!probe.ok) {
      this.logger.error('登录态目录不可写：' + accountId + '（' + probe.reason + '）');
      return fail(Object.assign(new Error(profileWriteErrorText(dir, probe.reason)), { code: PROFILE_NOT_WRITABLE, dir }));
    }
    let context = null;
    try {
      context = await this.browser.launchPersistentContext(dir, {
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
      // 落盘回执：目录此刻可写 + 浏览器确实把自己的 profile 写到了磁盘（取证：启动瞬间即存在）。
      session.persistence = await verifyProfilePersisted(dir);
      if (!session.persistence.persisted) {
        this.logger.warn('登录态未能确认落盘：' + accountId + '（' + session.persistence.reason + '）');
      }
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
      // 探针放行但 launch 仍失败：实测（提权环境下 deny ACE 会被 node 绕过）会在这里拿到
      // ProcessSingleton「profile 已被另一个实例占用」——用户据此只会去关浏览器，修不好。
      // 保留原始错误，同时补上目录与「按占用/权限排查」的处置。
      const bootErr = new Error(
        `浏览器启动失败：${e.message}` +
        '\n登录态目录：' + dir +
        '\n处理：① 关闭仍占用该目录的浏览器窗口、同步盘或杀毒软件后重试；' +
        '② 确认该目录及上级 browser-profiles 的写权限属于当前用户；' +
        '③ 仍不行在「授权登录」点「清除本机登录数据」，换新目录重新授权。',
      );
      bootErr.cause = e;
      return fail(bootErr);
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
  // 该会话的落盘回执（connect/authorize 把它透传给客户端）；会话不在或未经校验返回 null
  persistenceOf(accountId) {
    const s = this.contexts.get(accountId);
    return s && s.persistence ? s.persistence : null;
  }
  // 授权完成后的落盘复检：启动瞬间的「目录可写 + profile 已创建」不能代表
  // 这次登录的 cookie 已写进磁盘——磁盘写满、Cookies 库被杀软/同步盘锁住、进程在 flush 前被结束，
  // 这三种都会让启动时的回执说谎。唯一不依赖浏览器内部格式的硬验证是：关闭会话（Chrome 只在关闭时
  // 把 Cookies 库落盘）→ 用同一 userDataDir 重开 → 读回 cookie。
  // 读得回来 = 重启后可复用登录态；读不回来 = 重启后必然要求重扫，必须如实报 persisted:false。
  // 代价：授权成功后窗口会关闭再打开一次（约 1–3 秒）。
  async verifyAuthorizationPersisted(accountId, { headless = false } = {}) {
    const before = this.contexts.get(accountId);
    if (!before) {
      return { persisted: false, dir: null, cookies: 0, reason: '没有可复检的会话（可能在扫码过程中被关闭）' };
    }
    const dir = before.userDataDir;
    // 1) 关闭：这是 Chrome 把 Cookies 库写盘的时刻
    try { await before.context.close(); }
    catch (e) { this.logger.warn('复检前关闭会话失败：' + (e && e.message ? e.message : String(e))); }
    this.contexts.delete(accountId);
    // 2) 用同一目录重开：读到的 cookie 只能来自磁盘
    const re = await this.getSession(accountId, { headless });
    if (!isOk(re)) {
      return { persisted: false, dir, cookies: 0, reason: '复检时无法重新打开登录态目录：' + re.error.message };
    }
    // dispose 可能在 await 重开期间发生：即使会话已建好也属于池外，必须立即关闭，绝不留下孤儿浏览器
    if (this.disposed) {
      try { await re.value.context.close(); } catch {}
      return { persisted: false, dir, cookies: 0, reason: '运行时已释放' };
    }
    // 3) 读回：只认平台域（buyin/fxg 同属 jinritemai.com，SSO 另有 douyin.com）
    let all = [];
    let readErr = null;
    try { all = await re.value.context.cookies(); }
    catch (e) { readErr = e && e.message ? e.message : String(e); }
    const matched = (Array.isArray(all) ? all : []).filter((c) => {
      const host = String(c && c.domain ? c.domain : '').replace(/^\./, '').toLowerCase();
      return AUTH_COOKIE_DOMAIN_SUFFIXES.some((s) => host === s || host.endsWith('.' + s));
    });
    const result = matched.length
      ? { persisted: true, dir, cookies: matched.length, reason: null }
      : {
        persisted: false, dir, cookies: 0,
        reason: readErr
          ? '复检读回 cookie 失败：' + readErr
          : '关闭并重开登录态目录后没有读回授权 cookie（登录态可能没写入磁盘）',
      };
    // 覆盖启动瞬间算出的旧回执：persistenceOf 之后只反映这次复检的事实
    re.value.persistence = result;
    return result;
  }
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
