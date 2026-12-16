// @ts-check

/**
 * 本地指令通道 —— 让小球**可以被人（或脚本）从外面指挥**。
 *
 * 为什么需要它：宿主给 Mini App 的回环端口装了鉴权守卫，
 * 插件代码拿不到那个凭据 ⇒ 任何第三方 HTTP 调用都是 401。
 * 于是给了一条**纯文件**的通道：
 *   · 往 <插件数据目录>/commands.jsonl 追加一行 JSON 就能下指令；
 *   · 执行结果追加到 <插件数据目录>/results.jsonl。
 *
 * ⚠️ 这个通道只读写**插件自己的数据目录**，不碰宿主任何状态数据。
 *   它是给本机自动化用的（用户自己写脚本、自己放文件）。
 *
 * 支持的指令：
 *   {"cmd":"probe"}                      —— 探一探宿主给了什么能力（含真打一发）
 *   {"cmd":"send","text":"..."}          —— 把话投递给目标会话并取回回复
 *   {"cmd":"say","text":"..."}           —— 在小窗里弹一句话
 *   {"cmd":"bind","sessionId":"..."}     —— 绑定被镜像的会话
 *   {"cmd":"target","sessionId":"..."}   —— 固定投递目标（空串 = 取消固定）
 *   {"cmd":"clear"}                      —— 清空时间线
 *
 * @module miniapp/node/commands
 */

import { appendFile } from 'node:fs/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** 偏移量文件名（记住「读到哪儿了」，免得重启后重放旧指令）。 */
export const OFFSET_FILE = 'commands.offset';

/** 指令文件名。 */
export const COMMANDS_FILE = 'commands.jsonl';

/** 结果文件名。 */
export const RESULTS_FILE = 'results.jsonl';

/**
 * 指令总线。
 */
export class CommandBus {
  /**
   * @param {{dataDir: string, onCommand: (cmd: any) => Promise<any>,
   *   logger?: {warn?: (code: string, fields?: Record<string, unknown>) => void},
   *   pollMs?: number}} deps
   */
  constructor({ dataDir, onCommand, logger = {}, pollMs = 400 }) {
    this.dataDir = dataDir;
    this.file = join(dataDir, COMMANDS_FILE);
    this.resultsFile = join(dataDir, RESULTS_FILE);
    this.onCommand = onCommand;
    this.logger = logger;
    this.pollMs = pollMs;
    /** @type {number} */
    this.offset = 0;
    this.offsetFile = join(dataDir, OFFSET_FILE);
    // ⚠️ **必须记住读到哪儿了**：否则 runtime 一重启就把整份历史重放一遍 ——
    //   实测那会让「发消息」在**启动瞬间**就打 Agent 通道，
    //   而宿主规定 Agent 通道只在 runtime 激活后才可用 ⇒ 直接把 runtime 打死
    //   （RUNTIME_FAILED / exit 1）。
    try {
      const saved = readFileSync(this.offsetFile, 'utf8');
      const parsed = Number(String(saved).trim());
      if (Number.isFinite(parsed) && parsed > 0) this.offset = parsed;
    } catch {
      this.offset = 0;
    }
    /** @type {NodeJS.Timeout | null} */
    this.timer = null;
    this.running = false;
    this.pending = Promise.resolve();
  }

  /**
   * 开始轮询。
   *
   * ⚠️ **延时一小会儿再开**：runtime 刚起来的瞬间，宿主的 Agent 通道还没就绪，
   *   那时候就打过去会被判成「outcome unknown」并把进程打死。
   *
   * @param {number} [delayMs]
   */
  start(delayMs = 900) {
    if (this.running) return;
    this.running = true;
    const timer = setTimeout(() => this.beginPolling(), delayMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  /**
   * 真正开始轮询。
   */
  beginPolling() {
    if (!this.running) return;
    const tick = () => {
      if (!this.running) return;
      this.pending = this.pending.then(() => this.drain()).catch(() => undefined);
      this.timer = setTimeout(tick, this.pollMs);
      if (typeof this.timer.unref === 'function') this.timer.unref();
    };
    tick();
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

  /**
   * 写一条结果。
   * @param {unknown} payload
   */
  async writeResult(payload) {
    try {
      await appendFile(this.resultsFile, JSON.stringify(payload) + '\n', 'utf8');
    } catch {
      /* 写不进去就算了 */
    }
  }

  /**
   * 读一遍新指令。
   * @returns {Promise<void>}
   */
  async drain() {
    let stat;
    try {
      const { stat: statFn } = await import('node:fs/promises');
      stat = await statFn(this.file);
    } catch {
      return;
    }
    if (stat.size < this.offset) this.offset = 0;
    if (stat.size === this.offset) return;

    let chunk = '';
    try {
      const { open } = await import('node:fs/promises');
      const handle = await open(this.file, 'r');
      try {
        const buffer = Buffer.alloc(stat.size - this.offset);
        await handle.read(buffer, 0, buffer.length, this.offset);
        chunk = buffer.toString('utf8');
      } finally {
        await handle.close();
      }
    } catch (error) {
      this.logger.warn?.('bunny_ball.commands.read_failed', {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      return;
    }

    const lastNewline = chunk.lastIndexOf('\n');
    if (lastNewline < 0) return;
    const complete = chunk.slice(0, lastNewline);
    const partial = chunk.slice(lastNewline + 1);
    this.offset = stat.size - Buffer.byteLength(partial, 'utf8');
    try {
      writeFileSync(this.offsetFile, String(this.offset), 'utf8');
    } catch {
      /* 记不住就下次重放一次，不致命 */
    }

    for (const line of complete.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let command;
      try {
        command = JSON.parse(trimmed);
      } catch {
        await this.writeResult({ ok: false, error: 'invalid_json', raw: trimmed.slice(0, 200) });
        continue;
      }
      try {
        const result = await this.onCommand(command);
        await this.writeResult({ ok: true, at: Date.now(), ...result });
      } catch (error) {
        await this.writeResult({
          ok: false,
          at: Date.now(),
          error: error instanceof Error ? error.message : 'unknown_error',
          command,
        });
      }
    }
  }
}
