// A5：把该账号的中控后台页开在 Mini App 自带的 playwright 浏览器里。
//
// 与宿主 FilePanel 浏览器是两套东西：这里用的是随包 vendor 的 playwright-core 驱动本机
// Chrome/Edge 的持久化上下文（launchPersistentContext），也就是扫码授权用的同一类浏览器。
// 登录态来源：账号扫码后 cookie 落在 dataDir/secrets/<account>.json（浏览器 profile 用完即删），
// 本模块把这些 cookie 注入到账号专属的持久化 profile，再打开后台页，登录态天然带上。
//
// 形态如实说明：headless=false，会弹出一个可见的浏览器窗口，用户在该窗口里自己操作。
// 实测（2026-12-03）：新 profile 无 cookie 时 CPS/ZS 都跳 login.kwaixiaodian.com；
// context.addCookies 注入的 cookie 会被浏览器带到目标域（探针回显验证）。
import path from 'node:path';
import { rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fail, ok, AppError } from './result.mjs';
// 复用同一份「关闭带超时」实现：本批不新增模块，以免动结构基线；它与 auth 同属浏览器上下文收尾。
import { withCloseTimeout } from './auth.mjs';

export const BACKEND_URLS = Object.freeze({
  cps: 'https://cps.kwaixiaodian.com/pc/promoter/selection-center/home',
  zs: 'https://zs.kwaixiaodian.com/page/helper',
});
export const BACKEND_LABELS = Object.freeze({ cps: '创作服务平台（CPS）', zs: '商家小店后台（ZS）' });

/** 账号专属、持久化 profile 目录：同一账号的后台窗口共享登录态与 cookie。 */
export function profileDirFor(baseDir, accountId) {
  const h = createHash('sha256').update(String(accountId)).digest('hex').slice(0, 16);
  return path.join(baseDir, 'backend-profiles', h);
}

/** secrets 里的 cookie -> playwright addCookies 入参。expires 毫秒转秒，session cookie 不传。 */
export function toPlaywrightCookies(cookies) {
  const out = [];
  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (!c || typeof c.name !== 'string' || !c.name) continue;
    const item = { name: c.name, value: String(c.value ?? '') };
    // 没有 domain 的 cookie 直接丢弃：若按目标页 URL 兜底，等于把来源不明的 cookie
    // 送到快手的域上。宁可不注入，也不扩大凭据暴露面。
    if (typeof c.domain !== 'string' || !c.domain) continue;
    item.domain = c.domain;
    if (typeof c.path === 'string' && c.path) item.path = c.path;
    else item.path = '/';
    if (typeof c.httpOnly === 'boolean') item.httpOnly = c.httpOnly;
    if (typeof c.secure === 'boolean') item.secure = c.secure;
    if (['Strict', 'Lax', 'None'].includes(c.sameSite)) item.sameSite = c.sameSite;
    const exp = Number(c.expires);
    if (Number.isFinite(exp) && exp > 0) item.expires = exp > 1e12 ? Math.floor(exp / 1000) : exp;
    out.push(item);
  }
  return out;
}

export class BackendOpener {
  constructor({ dataDir, launcherFactory, logger = null } = {}) {
    if (!dataDir || typeof launcherFactory !== 'function') {
      throw new Error('BackendOpener 需要 dataDir 与 launcherFactory');
    }
    this.dataDir = path.resolve(dataDir);
    this.launcherFactory = launcherFactory;
    this.logger = logger;
    this.contexts = new Map(); // accountId -> context（保持打开，用户自己操作）
    this.opening = new Map(); // accountId -> 在途 launch（并发 open 只起一次浏览器）
    this.disposed = false;
  }

  /**
   * 取该账号的 context。并发的第二次调用共享同一个在途 Promise，不会重复 launch：
   * 否则后写的 entry 覆盖先起的 context，先起的那个浏览器窗口再也不会被关闭。
   */
  #contextFor(accountId) {
    if (this.disposed) return Promise.resolve({ error: new AppError('BACKEND_DISPOSED', '服务正在关闭，已取消打开后台') });
    const cur = this.contexts.get(accountId);
    if (cur && !cur.closed) return Promise.resolve({ entry: cur, reused: true });
    const inflight = this.opening.get(accountId);
    if (inflight) return inflight.then((r) => ({ ...r, reused: true }));
    const launcher = this.launcherFactory();
    if (!launcher) return Promise.resolve({ error: new AppError('BROWSER_NOT_FOUND', '未找到可用的本机浏览器（Chrome/Edge）') });
    const job = (async () => {
      try {
        // 先让出一拍再 launch：保证下面的 opening.set 先于 finally 里的清除执行。
        const context = await Promise.resolve()
          .then(() => launcher.launch({ userDataDir: profileDirFor(this.dataDir, accountId), headless: false }));
        if (this.disposed) {
          try { await withCloseTimeout(() => context.close(), 1500); } catch {}
          return { error: new AppError('BACKEND_DISPOSED', '服务已关闭，后台窗口已自动回收') };
        }
        const entry = { context, closed: false };
        context.on?.('close', () => {
          const c = this.contexts.get(accountId);
          if (c && c.context === context) c.closed = true;
        });
        this.contexts.set(accountId, entry);
        return { entry, reused: false };
      } catch (e) {
        return { error: new AppError('BROWSER_LAUNCH_FAILED', '浏览器启动失败：' + (e?.message || String(e))) };
      } finally {
        this.opening.delete(accountId);
      }
    })();
    this.opening.set(accountId, job);
    return job;
  }

  /** 打开后台页。返回 { url, title, reused, cookieCount }，均为可回显的非敏感字段。 */
  async open({ accountId, which, cookies }) {
    if (!BACKEND_URLS[which]) return fail(new AppError('BAD_BACKEND', '未知后台类型：' + which));
    if (!Array.isArray(cookies) || !cookies.length) {
      return fail(new AppError('NO_COOKIES', '该账号本机没有登录态，请先扫码授权'));
    }
    const url = BACKEND_URLS[which];
    const pwCookies = toPlaywrightCookies(cookies);
    if (!pwCookies.length) return fail(new AppError('NO_COOKIES', '登录态里没有可用 cookie'));

    const opened = await this.#contextFor(accountId);
    if (opened.error) return fail(opened.error);
    const { entry, reused } = opened;

    try {
      await entry.context.addCookies(pwCookies);
      const page = entry.context.pages()[0] || await entry.context.newPage();
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      // 等一小段时间让登录态相关的异步跳转发生，回报的是用户实际会看到的落点。
      await page.waitForTimeout(1500);
      const finalUrl = page.url();
      const title = await page.title().catch(() => '');
      return ok({
        url: finalUrl, title, reused, cookieCount: pwCookies.length,
        atLogin: /login\.kwaixiaodian\.com/.test(finalUrl),
      });
    } catch (e) {
      return fail(new AppError('BACKEND_OPEN_FAILED', '打开后台页失败：' + (e?.message || String(e))));
    }
  }

  /**
   * 删号：关掉该账号的后台窗口，并删掉 backend-profiles/<hash> 持久化目录。
   *
   * 只关窗口不删盘，等于把登录态留在本机磁盘上——"删号"必须连登录目录一起清。
   * 在途 launch 要先等它落定，否则刚起的 context 会成为关不掉的孤儿窗口。
   */
  async removeAccount(accountId) {
    const id = String(accountId);
    const inflight = this.opening.get(id);
    if (inflight) { try { await inflight; } catch { /* 启动失败也要继续删目录 */ } }
    const entry = this.contexts.get(id);
    this.contexts.delete(id);
    if (entry) { try { await withCloseTimeout(() => entry.context.close(), 1500); } catch { /* 关不掉也要删目录 */ } }
    try { await rm(profileDirFor(this.dataDir, id), { recursive: true, force: true }); } catch { /* 目录不存在即已清理 */ }
  }

  /** 关闭所有由本模块打开的浏览器窗口。dispose 要求 2 秒内完成，故并发关闭。 */
  async dispose() {
    this.disposed = true;
    if (this.opening.size) {
      let timer = null;
      try {
        await Promise.race([
          Promise.allSettled([...this.opening.values()]),
          new Promise((r) => { timer = setTimeout(r, 1500); timer?.unref?.(); }),
        ]);
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    }
    const entries = [...this.contexts.values()];
    this.contexts.clear();
    await Promise.all(entries.map(async (entry) => {
      try { await withCloseTimeout(() => entry.context.close(), 1500); } catch {}
    }));
  }
}
