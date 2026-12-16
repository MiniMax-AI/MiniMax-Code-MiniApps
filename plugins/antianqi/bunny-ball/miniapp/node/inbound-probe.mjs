// @ts-check

/**
 * 入向兜底探针：**不等 Hook，直接盯目标会话的 transcript**。
 *
 * ## 它解决什么
 *
 * 入向链路原本 100% 靠 Hook 事件。宿主一旦不再给这个会话派发事件，
 * 小球就静默停在原地 —— 服务端健康、事件文件也在被消费，但**没有新事件可处理**。
 *
 * 这个探针是第二条腿：自己按固定间隔读一遍 transcript，
 * 看见新内容就按「内容 + 真实时间戳」补进镜像。
 *
 * ## 为什么不整段重放
 *
 * ① 游标（cursor）记在 state.json 里，**跨进程重启**；
 * ② 首次启动的游标用**镜像里最新那条的时刻**兜底 —— 从小球停下的地方接着走，
 *    而不是把整个会话历史倒一遍；
 * ③ 补进去之前先跟镜像比一遍：正文一样 + 真实时刻挨得近 ⇒ 已经有过，跳过。
 *
 * @module miniapp/node/inbound-probe
 */

import { readFile, stat } from 'node:fs/promises';

import {
  extractInboundItems,
  fileExists,
  findTranscriptPath,
  isSameMessage,
} from './inbound.mjs';

/** 探针默认轮询间隔（毫秒）。 */
export const DEFAULT_POLL_MS = 1500;

/** 新鲜安装、镜像还是空的时候，只看最近这么多（毫秒）。 */
export const DEFAULT_RECENT_MS = 5 * 60 * 1000;

/** 游标往回挪一点，避免边界上的那条被漏掉（毫秒）。 */
export const DEFAULT_OVERLAP_MS = 2000;

export class InboundProbe {
  /**
   * @param {{
   *   getSessionId: () => string,
   *   getPath?: () => string | Promise<string>,
   *   mirror: {list: () => any[], append: (role: string, text: string, options?: any) => Promise<any>},
   *   logger?: {warn?: (code: string, fields?: Record<string, unknown>) => void},
   *   onItems?: (added: Array<{item: any, message: any}>) => void | Promise<void>,
   *   onTick?: (info: any) => void | Promise<void>,
   *   pollMs?: number, cursor?: number, overlapMs?: number, recentMs?: number,
   * }} options
   */
  constructor(options) {
    this.getSessionId = options.getSessionId;
    this.getPath = options.getPath;
    this.mirror = options.mirror;
    this.logger = options.logger || {};
    this.onItems = typeof options.onItems === 'function' ? options.onItems : async () => {};
    this.onTick = typeof options.onTick === 'function' ? options.onTick : async () => {};
    this.pollMs = Number(options.pollMs) > 0 ? Number(options.pollMs) : DEFAULT_POLL_MS;
    this.overlapMs = Number.isFinite(Number(options.overlapMs))
      ? Number(options.overlapMs)
      : DEFAULT_OVERLAP_MS;
    this.recentMs = Number.isFinite(Number(options.recentMs))
      ? Number(options.recentMs)
      : DEFAULT_RECENT_MS;
    /** @type {number} 游标：已经处理到的真实时刻 */
    this.cursor = Number.isFinite(Number(options.cursor)) ? Number(options.cursor) : 0;
    /** @type {string} */
    this.sessionId = String(this.getSessionId ? this.getSessionId() : '');
    /** @type {string} */
    this.path = '';
    /** @type {'boot'|'ok'|'idle'|'no-transcript'|'read-failed'} */
    this.status = 'boot';
    /** @type {string} */
    this.lastError = '';
    /** @type {number} */
    this.lastSize = -1;
    /** @type {number} */
    this.lastMtimeMs = -1;
    /** @type {NodeJS.Timeout | null} */
    this.timer = null;
    this.running = false;
    this.pending = Promise.resolve();
    /** @type {number} 累计补进小球的条数 */
    this.backfilled = 0;
  }

  /**
   * 换目标会话时重置（会话 id 变了，transcript 也换了一份）。
   * @param {string} sessionId
   */
  setSession(sessionId) {
    const id = String(sessionId ?? '');
    if (id === this.sessionId) return;
    this.sessionId = id;
    this.path = '';
    this.lastSize = -1;
    this.lastMtimeMs = -1;
  }

  /**
   * 记下 transcript 路径（Hook 事件里带来的，最准）。
   * @param {string} path
   */
  setPath(path) {
    const value = String(path ?? '').trim();
    if (!value || value === this.path) return;
    this.path = value;
    this.lastSize = -1;
    this.lastMtimeMs = -1;
  }

  /**
   * 游标只进不退。
   * @param {number} at
   */
  advance(at) {
    const value = Number(at);
    if (Number.isFinite(value) && value > this.cursor) this.cursor = value;
  }

  /**
   * 找到要盯的 transcript。
   * @returns {Promise<string>}
   */
  async resolvePath() {
    // ① 已经锁定的路径还在 ⇒ 就用它
    if (this.path) {
      if (await fileExists(this.path)) return this.path;
      // ⚠️ **路径没了要重新找**：宿主可能把 transcript 轮转/改名，
      //   死抱着一个不存在的文件 ⇒ 探针从此什么都收不到，还不报错。
      this.path = '';
      this.lastSize = -1;
      this.lastMtimeMs = -1;
    }
    // ② 外部给的（Hook 事件里学到的 / 按会话 id 推导的）
    if (typeof this.getPath === 'function') {
      const given = String((await this.getPath()) ?? '').trim();
      if (given && await fileExists(given)) {
        this.path = given;
        return given;
      }
    }
    // ③ 按会话 id 推导 + 扫目录兜底
    const derived = await findTranscriptPath(this.sessionId);
    if (derived) {
      this.path = derived;
      return derived;
    }
    return '';
  }

  /**
   * 跑一轮。
   * @returns {Promise<{added: Array<{item: any, message: any}>, cursor: number, status: string}>}
   */
  async tick() {
    const sessionId = String(this.getSessionId ? this.getSessionId() : '');
    if (sessionId && sessionId !== this.sessionId) this.setSession(sessionId);

    const path = await this.resolvePath();
    if (!path) {
      this.status = 'no-transcript';
      await this.onTick({ status: this.status, cursor: this.cursor, path: '' });
      return { added: [], cursor: this.cursor, status: this.status };
    }

    /** @type {import('node:fs').Stats} */
    let st;
    try {
      st = await stat(path);
    } catch (error) {
      this.status = 'no-transcript';
      this.lastError = error instanceof Error ? error.message : 'unknown';
      await this.onTick({ status: this.status, cursor: this.cursor, path });
      return { added: [], cursor: this.cursor, status: this.status };
    }

    // 文件没动 ⇒ 没有新东西，连正文都不用读。
    if (st.size === this.lastSize && st.mtimeMs === this.lastMtimeMs) {
      this.status = 'idle';
      await this.onTick({ status: this.status, cursor: this.cursor, path, size: st.size });
      return { added: [], cursor: this.cursor, status: this.status };
    }
    this.lastSize = st.size;
    this.lastMtimeMs = st.mtimeMs;

    let raw = '';
    try {
      raw = await readFile(path, 'utf8');
    } catch (error) {
      this.status = 'read-failed';
      this.lastError = error instanceof Error ? error.message : 'unknown';
      await this.onTick({ status: this.status, cursor: this.cursor, path });
      return { added: [], cursor: this.cursor, status: this.status };
    }

    // ⚠️ **窗口起点不能只看游标**：Hook 恢复之后可能直接跳到很晚的消息，
    //   镜像里于是留下一个「洞」（中间那段从没进过小球）——
    //   只看游标的话，洞会被永久跳过。
    //   所以窗口起点取「游标」与「**镜像里最老的一条**」里更早的那个：
    //   · 镜像里最老的一条 = 小球现在能看到的这段对话的开头 ⇒ 洞一定被扫到；
    //   · 游标 = 探针自己处理到哪儿了 ⇒ 老的条目滚出镜像后不会被反复捡回来。
    //   镜像还是空的（全新安装）⇒ 只看最近这一小段，不倒整段历史。
    const rows = this.mirror.list();
    const oldest = rows.reduce(
      (min, item) => Math.min(min, Number(item.at ?? Number.POSITIVE_INFINITY)),
      Number.POSITIVE_INFINITY
    );
    let from = this.cursor > 0 ? this.cursor - this.overlapMs : Date.now() - this.recentMs;
    if (Number.isFinite(oldest)) from = Math.min(from, oldest);
    const items = extractInboundItems(raw, { from });

    const existing = rows;
    const known = new Set(existing.map((item) => item.id));
    /** @type {Array<{item: any, message: any}>} */
    const added = [];
    for (const item of items) {
      // ⚠️ **先跟镜像比一遍**：正文一样 + 真实时刻挨得近 ⇒ 已经显示过了。
      if (existing.some((row) => isSameMessage(row, item.role, item.text, item.at))) continue;
      const message = await this.mirror.append(item.role, item.text, {
        origin: 'main',
        sessionId: this.sessionId,
        fromSession: true,
        at: item.at,
      });
      if (!message) continue;
      if (known.has(message.id)) continue; // mirror 自己去重命中 ⇒ 没有新条目
      known.add(message.id);
      added.push({ item, message });
    }

    // 游标要越过**所有**看过的条目（包括被判重跳过的），
    // 否则每轮都会把同一批条目重新过一遍。
    for (const item of items) this.advance(item.at);

    this.status = 'ok';
    this.lastError = '';
    if (added.length) {
      this.backfilled += added.length;
      await this.onItems(added);
    }
    await this.onTick({ status: this.status, cursor: this.cursor, path, size: st.size });
    return { added, cursor: this.cursor, status: this.status };
  }

  /**
   * 开始轮询。
   */
  start() {
    if (this.running) return;
    this.running = true;
    const loop = () => {
      if (!this.running) return;
      this.pending = this.pending
        .then(() => this.tick())
        .catch((error) => {
          this.status = 'read-failed';
          this.lastError = error instanceof Error ? error.message : 'unknown';
          this.logger.warn?.('bunny_ball.inbound.failed', { reason: this.lastError });
        });
      this.timer = setTimeout(loop, this.pollMs);
      if (typeof this.timer.unref === 'function') this.timer.unref();
    };
    loop();
  }

  /**
   * 停掉轮询。
   */
  stop() {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
