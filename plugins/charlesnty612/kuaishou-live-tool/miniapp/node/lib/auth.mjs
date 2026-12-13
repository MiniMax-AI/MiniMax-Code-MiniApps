// 扫码授权：每个账号一个独立的浏览器上下文，扫码后读 cookie 并落本地。
//
// 与"起一个带调试端口的浏览器再手写协议读 cookie"相比，直接用 Playwright 的
// 持久化上下文有两个实际好处：不需要自己维护调试协议与端口分配，也不存在
// "端口复用导致新账号继承旧 cookie"的串号窗口。
//
// 三条硬规则：
//   1) 一次授权一个全新的 userDataDir —— 绝不复用上一次的目录，杜绝串号；
//   2) 无论成功、失败、超时还是取消，都必须关闭上下文并删除该目录；
//   3) 成功的判据是"关键 cookie 命中数 >= 3"，不是"页面跳转成功"。页面可能在
//      未完成登录时就跳转，只看跳转会存进一份没用的登录态。
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { ok, fail, AppError } from './result.mjs';
import { COOKIE_ID_KEYS } from './accounts.mjs';

export const LOGIN_URL = 'https://login.kwaixiaodian.com/?biz=merchantLivePc'
  + '&redirect_url=https%3A%2F%2Fcps.kwaixiaodian.com%2Fpc%2Fpromoter%2Fselection-center%2Fhome';

/** 登录态判定字段 = 身份字段 + 登录 token 系。命中合计 >= 3 才算已登录。 */
export const LOGIN_COOKIE_KEYS = Object.freeze([
  ...COOKIE_ID_KEYS,
  'passToken', 'merchantSessionKey', 'kuaishou.shop.b_st', 'sid',
]);

export const MIN_LOGIN_COOKIE_HITS = 3;
export const DEFAULT_AUTH_TIMEOUT_MS = 180000;
export const DEFAULT_POLL_MS = 1500;

/** 统计关键 cookie 命中情况（同名只算一次，值必须非空）。 */
export function loginCookieHits(cookies) {
  const seen = new Map();
  for (const c of Array.isArray(cookies) ? cookies : []) {
    if (!c || typeof c.name !== 'string') continue;
    const name = c.name;
    if (!LOGIN_COOKIE_KEYS.includes(name)) continue;
    const value = String(c.value ?? '');
    if (!value) continue;
    const prev = seen.get(name);
    // 同名 cookie 可能出现在多个域；任意一个非空即算命中。
    if (!prev) seen.set(name, value);
  }
  const keys = [...seen.keys()];
  return {
    hits: keys.length,
    keys,
    required: MIN_LOGIN_COOKIE_HITS,
    satisfied: keys.length >= MIN_LOGIN_COOKIE_HITS,
    missing: LOGIN_COOKIE_KEYS.filter((k) => !seen.has(k)),
  };
}

// 轮询间隔不能 unref：它是"下一次读取登录态"的唯一触发器。
const sleepDefault = (ms) => new Promise((r) => { setTimeout(r, ms); });

/**
 * 等 context 关闭，但最多等 ms。超时守卫必须 clear + unref：
 * - 不 clear：close 立刻返回后仍留一个存活的 Timeout 句柄（进程被无谓拖住）；
 * - 不 unref：收尾阶段它会成为唯一让事件循环存活的句柄，dispose 永远等不到退出。
 * setTimer / clearTimer 可注入，用于断言"定时器确实被清掉"，不靠探测进程句柄。
 */
export async function withCloseTimeout(close, ms, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let timer = null;
  try {
    return await Promise.race([close(), new Promise((r) => { timer = setTimer(r, ms); timer?.unref?.(); })]);
  } finally {
    if (timer !== null) clearTimer(timer);
  }
}

export class Authorizer {
  constructor({
    dataDir, launcherFactory, sessionFactory = null, now = () => Date.now(), sleep = sleepDefault,
    timeoutMs = DEFAULT_AUTH_TIMEOUT_MS, pollMs = DEFAULT_POLL_MS, emit = () => {}, logger = null,
  } = {}) {
    if (!dataDir) throw new Error('Authorizer 需要 dataDir');
    this.dataDir = path.resolve(dataDir);
    this.launcherFactory = launcherFactory;
    this.sessionFactory = sessionFactory;
    this.now = now;
    this.sleep = sleep;
    this.timeoutMs = Math.max(1000, Number(timeoutMs) || DEFAULT_AUTH_TIMEOUT_MS);
    this.pollMs = Math.max(100, Number(pollMs) || DEFAULT_POLL_MS);
    this.emit = emit;
    this.logger = logger;
    this.running = null; // { attemptDir, cancelled, startedAt }
  }

  isRunning() { return Boolean(this.running); }

  status() {
    if (!this.running) return { running: false };
    return {
      running: true,
      startedAt: this.running.startedAt,
      elapsedSec: Math.max(0, Math.round((this.now() - this.running.startedAt) / 1000)),
      phase: this.running.phase || 'waiting_scan',
      hits: this.running.hits || 0,
      required: MIN_LOGIN_COOKIE_HITS,
    };
  }

  cancel() {
    if (!this.running) return false;
    this.running.cancelled = true;
    if (typeof this.running.wake === 'function') { try { this.running.wake(); } catch {} }
    return true;
  }

  #newAttemptDir() {
    const name = 'attempt-' + this.now() + '-' + randomBytes(4).toString('hex');
    return path.join(this.dataDir, name);
  }

  async #cleanup(attemptDir, context) {
    if (context) {
      try { await withCloseTimeout(() => context.close(), 5000); } catch { /* 关闭失败不影响清理目录 */ }
    }
    try { await fs.rm(attemptDir, { recursive: true, force: true, maxRetries: 3 }); } catch { /* 目录可能仍被占用，下次启动会再清 */ }
  }

  async #sweepStaleDirs() {
    // 上次异常退出可能留下 attempt-* 目录；它们含登录态，必须清掉。
    try {
      const entries = await fs.readdir(this.dataDir, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory() || !e.name.startsWith('attempt-')) continue;
        try { await fs.rm(path.join(this.dataDir, e.name), { recursive: true, force: true, maxRetries: 2 }); } catch { /* 被占用则留给下次 */ }
      }
    } catch { /* 目录不存在属于正常首跑 */ }
  }

  /**
   * 开始一次扫码授权。返回 Result：成功时 value 是 { cookies, hits, keys }。
   * 调用方负责把 cookie 落到本机并对账号记录去重。
   */
  async start({ label = '' } = {}) {
    if (this.running) {
      return fail(new AppError('AUTH_RUNNING', '已有扫码授权正在进行，请先完成扫码或点取消'));
    }
    // 先同步占位再 await：否则两次并发调用都会走到"清理残留目录"的 await 之后
    // 才设置 running，防重入形同虚设，最终会同时开两个浏览器窗口抢同一个账号。
    const sessionToken = { attemptDir: null, cancelled: false, startedAt: this.now(), phase: 'launching', hits: 0 };
    this.running = sessionToken;
    let context = null;
    try {
      await this.#sweepStaleDirs();
      if (sessionToken.cancelled) return fail(new AppError('AUTH_CANCELLED', '扫码授权已取消'));
      const attemptDir = this.#newAttemptDir();
      sessionToken.attemptDir = attemptDir;
      const launcher = typeof this.launcherFactory === 'function' ? this.launcherFactory() : null;
      if (!launcher) {
        return fail(new AppError('BROWSER_NOT_FOUND',
          '未找到可用的本机浏览器。请先安装 Chrome 或 Edge，然后重试扫码授权。'));
      }
      this.logger?.info?.('auth.launch', { label });
      try {
        context = await launcher.launch({ userDataDir: attemptDir, headless: false, url: LOGIN_URL });
      } catch (e) {
        return fail(new AppError('BROWSER_LAUNCH_FAILED',
          '浏览器启动失败：' + (e?.message || String(e)) + '。请关闭占用中的浏览器窗口后重试。'));
      }
      if (sessionToken.cancelled) return fail(new AppError('AUTH_CANCELLED', '扫码授权已取消'));
      this.emit('auth', { phase: 'waiting_scan', required: MIN_LOGIN_COOKIE_HITS, hits: 0 });

      const deadline = sessionToken.startedAt + this.timeoutMs;
      let last = null;
      for (;;) {
        if (sessionToken.cancelled) {
          return fail(new AppError('AUTH_CANCELLED', '扫码授权已取消'));
        }
        let cookies = [];
        try {
          cookies = await context.cookies();
        } catch (e) {
          return fail(new AppError('BROWSER_LAUNCH_FAILED', '读取浏览器登录态失败：' + (e?.message || String(e))));
        }
        if (sessionToken.cancelled) return fail(new AppError('AUTH_CANCELLED', '扫码授权已取消'));
        last = loginCookieHits(cookies);
        sessionToken.hits = last.hits;
        sessionToken.phase = 'waiting_scan';
        this.emit('auth', { phase: 'waiting_scan', hits: last.hits, required: MIN_LOGIN_COOKIE_HITS });
        if (last.satisfied) {
          sessionToken.phase = 'authorized';
          this.emit('auth', { phase: 'authorized', hits: last.hits, required: MIN_LOGIN_COOKIE_HITS });
          return ok({ cookies, hits: last.hits, keys: last.keys, missing: last.missing });
        }
        if (this.now() >= deadline) {
          return fail(new AppError('AUTH_TIMEOUT',
            '等待扫码超时：' + Math.round(this.timeoutMs / 1000) + ' 秒内没有读到登录态'
            + '（当前命中 ' + last.hits + '/' + MIN_LOGIN_COOKIE_HITS + ' 个关键 cookie）。'
            + '请在弹出的浏览器窗口完成扫码登录后重试。'));
        }
        await new Promise((resolve) => {
          let settled = false;
          let timer = null;
          const done = () => {
            if (settled) return;
            settled = true;
            if (timer !== null) clearTimeout(timer);
            sessionToken.wake = null;
            resolve();
          };
          sessionToken.wake = done;
          if (this.sleep === sleepDefault) {
            timer = setTimeout(done, this.pollMs);
          } else {
            Promise.resolve(this.sleep(this.pollMs)).then(done, done);
          }
        });
      }
    } finally {
      if (sessionToken.attemptDir) await this.#cleanup(sessionToken.attemptDir, context);
      if (this.running === sessionToken) this.running = null;
      this.emit('auth', { phase: 'idle' });
    }
  }
}
