// @ts-check

/**
 * 镜像层：把**主会话里正在发生的那份对话**搬进悬浮球。
 *
 * ⭐ **为什么是「镜像」而不是「另开一段对话」**：
 *   小球是同一条 Bunny 对话的另一个展现形式 —— 同一份上下文、消息双向同步。
 *   所以小球里的消息列表不是自己攒的，是主会话的**投影**：
 *   · 用户在主会话里提交一句话 → UserPromptSubmit 事件 → 小球多一条用户消息
 *   · Bunny 在主会话里回完一句   → Stop 事件（带 last_assistant_message）→ 小球多一条回复
 *
 * 数据流：
 *   宿主 Hook ──stdin(JSON)──> hooks/scripts/emit-event.mjs
 *        └─ 追加一行 JSON ──> <PLUGIN_DATA>/events.jsonl
 *                                  └─ EventBus 轮询 ──> Mirror.append() ──> SSE ──> 小球
 *
 * ⚠️ **Hook 的 PLUGIN_DATA 与 Mini App 的 dataDir 不是同一个目录**（实测）：
 *   · Hook 写的是   <插件数据根>/hooks/<pluginId>/events.jsonl
 *   · Mini App 的   <插件数据根>/liveboards/<pluginId>/
 *   所以 EventBus **同时盯好几个候选路径**，而不是只盯 dataDir。
 *
 * ⚠️ **只写本插件自己的数据目录**，不碰宿主任何状态数据。
 *
 * @module miniapp/node/mirror
 */

import { writeJsonAtomic, createWriteQueue } from './atomic-json.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { stripHostTags } from './strip-host-tags.mjs';
// ⚠️ 149：附件在**剥离之前**先读成结构化清单（剥离会把标记整块删掉）。
import { parseDeliverAssets } from './host-attachments.mjs';

/** 事件文件名（与 hooks/scripts/emit-event.mjs 同一个真源）。 */
export const EVENTS_FILE = 'events.jsonl';

/** 镜像里的角色：用户说的 / bunny 说的。 */
export const MIRROR_ROLES = ['user', 'bunny'];

/** 消息来源：主会话镜像过来的 / 用户在小球里自己打的。 */
export const MIRROR_ORIGINS = ['main', 'ball'];

/**
 * @typedef {{id: string, role: 'user'|'bunny', text: string, at: number,
 *   origin: 'main'|'ball', sessionId: string, turnId: string,
 *   bubble?: boolean,
 *   fromSession?: boolean,
 *   files?: Array<{name: string, ext: string, type: string, kind: string, label: string, noisy: boolean, caption: string}>,
 *   delivery?: {mode: string, sessionId: string, turnId: string}}} MirrorMessage
 */

/**
 * 一条消息的**附件清单签名**（判重时空正文靠它区分）。
 *
 * ⚠️ 149：纯附件回复的 `text` 是空串 ⇒ 只比正文的话，同一轮里两条**不同**的
 *   附件回复会被判成重复（第二条静默消失）。
 *
 * @param {any} item
 * @returns {string}
 */
function filesSignatureOf(item) {
  const files = (item && Array.isArray(item.files)) ? item.files : [];
  return files.map((f) => String((f && f.name) || '')).join('|');
}

/**
 * @param {unknown} value
 * @returns {value is MirrorMessage}
 */
function isMirrorMessage(value) {
  if (!value || typeof value !== 'object') return false;
  const item = /** @type {any} */ (value);
  return (
    typeof item.id === 'string' &&
    typeof item.text === 'string' &&
    typeof item.at === 'number' &&
    MIRROR_ROLES.includes(item.role) &&
    MIRROR_ORIGINS.includes(item.origin)
  );
}

/**
 * 算出**所有可能**的事件文件位置。
 *
 * ⚠️ **为什么是「一堆」而不是一个**：宿主给 Hook 的 PLUGIN_DATA 与 Mini App
 *   的 dataDir 在实测中是两个目录（hooks/<id> vs liveboards/<id>），
 *   命名规则又没有公开契约。宁可多盯几个（多盯一个目录的开销可以忽略），
 *   也不要因为猜错路径而**静默收不到任何事件**。
 *
 * @param {{dataDir: string, pluginId: string, pluginDataEnv?: string}} params
 * @returns {string[]}
 */
export function candidateEventPaths({ dataDir, pluginId, pluginDataEnv }) {
  const candidates = [];
  // ⚠️ **同一个文件只能盯一次**：宿主布局里 dataDir 就是 <根>/liveboards/<id>，
  //   而下面又会拼出 <根>/liveboards/<id>/events.jsonl —— 两个字符串只差分隔符，
  //   不归一化就会被盯两遍 ⇒ **每条事件处理两次**（未读 +2、消息重复）。
  const seen = new Set();
  const push = (dir) => {
    if (!dir) return;
    const file = `${dir}/${EVENTS_FILE}`;
    const key = file.replace(/\\/g, '/').toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(file);
  };

  // ① 宿主给本进程注入的 PLUGIN_DATA（如果有，最准）。
  push(String(pluginDataEnv ?? '').trim());

  // ② Mini App 自己的数据目录（有些宿主两处是同一个）。
  push(dataDir);

  // ③ 插件数据根下的 hooks/<pluginId>/（实测 Hook 写在这里）。
  //    dataDir = <根>/liveboards/<pluginId> ⇒ 根 = dirname(dirname(dirname(dataDir))) 的上一级
  //    即：先去掉 <pluginId>，再去掉 liveboards。
  const withoutPlugin = dataDir.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]+$/, '');
  const root = withoutPlugin.replace(/[\\/][^\\/]+$/, '');
  push(`${root}/hooks/${pluginId}`);
  push(`${root}/hooks`);
  push(`${root}/liveboards/${pluginId}`);

  return candidates;
}

/**
 * 按真实时刻排好序（稳定排序：同一时刻保持原来的先后）。
 *
 * ⚠️ **为什么必须排**：探针补进来的是「早就发生、刚刚才读到」的消息 ——
 *   到达顺序 ≠ 发生顺序。不排的话，时间线上会出现
 *   「18:29 的消息排在 19:43 后面」这种乱序。
 *
 * @template {{at?: number}} T
 * @param {T[]} items
 * @returns {T[]}
 */
export function sortByAt(items) {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const ta = Number(a.item.at) || 0;
      const tb = Number(b.item.at) || 0;
      return ta === tb ? a.index - b.index : ta - tb;
    })
    .map((entry) => entry.item);
}

/**
 * 找到「按真实时刻」该插入的位置（插在第一个比它晚的消息前面）。
 *
 * @param {Array<{at?: number}>} items 已经按时刻排好序的数组
 * @param {number} at 真实时刻（毫秒）
 * @returns {number} 下标（= items.length 表示追加到最后）
 */
export function insertIndexByAt(items, at) {
  const stamp = Number(at) || 0;
  for (let i = 0; i < items.length; i += 1) {
    if ((Number(items[i] && items[i].at) || 0) > stamp) return i;
  }
  return items.length;
}

/**
 * 镜像时间线（持久化）。
 */
export class Mirror {
  /**
   * @param {string} dataDir
   * @param {{warn?: (code: string, fields?: Record<string, unknown>) => void}} [logger]
   */
  constructor(dataDir, logger = {}) {
    this.dataDir = dataDir;
    this.file = `${dataDir}/mirror.json`;
    this.logger = logger;
    /** @type {MirrorMessage[]} */
    this.messages = [];
    /** @type {string} 当前被镜像的会话 id（'' = 还没绑定） */
    this.boundSessionId = '';
    /** @type {string} 会话 id 是怎么来的：pin=用户固定 / hook=事件里学的 / auto=自动发现 */
    this.boundSource = '';
    /** @type {number} */
    this.seq = 0;
    // 压缩痕迹：折叠掉多少条旧消息（「+」菜单里的「压缩」用）
    this.compacted = { at: 0, folded: 0 };
    this.queue = createWriteQueue();
  }

  /**
   * 读回上次的时间线。
   * @returns {Promise<void>}
   */
  async load() {
    try {
      const { readFile } = await import('node:fs/promises');
      const raw = await readFile(this.file, 'utf8');
      const saved = JSON.parse(raw);
      if (saved && typeof saved === 'object') {
        if (Array.isArray(saved.messages)) {
          // ⚠️ **读回来就要按真实时刻排好序**：存档里是「到达顺序」，
          //   而时间线要的是「发生顺序」—— 不排的话，探针补进来的旧消息
          //   会留在末尾，看起来像「18:29 的消息排在 19:43 后面」。
          //   排完再截 200 条 ⇒ 留下的是**最新的** 200 条（不是最后到达的 200 条）。
          //
          // ⚠️⚠️ **读档时也要剥宿主专用标记**：
          //   旧存档是在过滤上线前写的，里面存着裸标签；
          //   只在 append() 里过滤，**读档这条路会漏** ——
          //   服务端会把旧存档原样读进内存，界面上还是能看见那些标签，
          //   而且它一旦写盘就把干净的磁盘文件覆盖回脏的。
          //   整条只有附件/卡片的 ⇒ 直接丢掉（不留空白消息块）。
          const loaded = saved.messages.filter(isMirrorMessage).map((item) => {
            // ⚠️⚠️ **149**：读档这条路同样要先把附件读出来 ——
            //   只在写盘处解析，老存档里的附件就永远进不了浮窗。
            const files = parseDeliverAssets(item.text);
            const text = stripHostTags(item.text);
            /** @type {any} */
            const next = { ...item, text };
            if (files.length) next.files = files;
            return next;
          }).filter((item) => item.text.trim()
            // ⚠️ 149：只有附件、没有一句话的回复**要留着**（下面渲染成附件行）。
            || (Array.isArray(item.files) && item.files.length > 0));
          this.messages = sortByAt(loaded).slice(-200);
        } else if (Array.isArray(saved)) {
          // ⚠️ **存档格式不对**（有人把 messages 直接写成数组）——
          //   这时**不能静默清空**：历史消息无声消失，用户只看到「小球里空了」。
          //   宁可留着旧的空列表 + 记一条告警，也别假装读到了。
          this.logger.warn?.('bunny_ball.mirror.bad_shape', {
            reason: 'messages 不是数组（存档格式不对）',
          });
        } else {
          this.logger.warn?.('bunny_ball.mirror.bad_shape', {
            reason: '存档顶层既不是对象也不是 {messages:[...]}',
          });
        }
        if (saved.compacted && typeof saved.compacted === 'object') {
          this.compacted = {
            at: Number(saved.compacted.at) || 0,
            folded: Number(saved.compacted.folded) || 0,
          };
        }
        if (typeof saved.boundSessionId === 'string') this.boundSessionId = saved.boundSessionId;
        if (typeof saved.boundSource === 'string') this.boundSource = saved.boundSource;
        this.seq = this.messages.reduce((max, item) => Math.max(max, idSeq(item.id)), 0);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown';
      if (reason !== 'ENOENT') this.logger.warn?.('bunny_ball.mirror.load_failed', { reason });
    }
  }

  /**
   * 原子写盘（**排队**）—— 给不在队列里的调用方用。
   * @returns {Promise<void>}
   */
  async persist() {
    await this.queue(() => this.writeNow());
  }

  /**
   * 原子写盘（**不排队**）—— 只给**已经在队列里跑着**的任务用。
   *
   * ⚠️ **为什么必须分开**：队列任务是串行的，任务里再调 persist()（它会
   *   排到队尾）就是**自己等自己** —— 死锁，append 永远不返回。
   * @returns {Promise<void>}
   */
  async writeNow() {
    await writeJsonAtomic(this.file, {
      messages: this.messages,
      boundSessionId: this.boundSessionId,
      boundSource: this.boundSource,
      compacted: { ...this.compacted },
    });
  }

  /**
   * 全量时间线（副本）。
   * @returns {MirrorMessage[]}
   */
  list() {
    return this.messages.slice();
  }

  /**
   * 追加一条。
   * @param {'user'|'bunny'} role
   * @param {string} text
   * @param {{origin?: 'main'|'ball', sessionId?: string, turnId?: string,
   *   bubble?: boolean, fromSession?: boolean, at?: number,
   *   delivery?: MirrorMessage['delivery']}} [options]
   * @returns {Promise<MirrorMessage>}
   */
  append(role, text, options = {}) {
    // ⚠️ createWriteQueue() 返回的是**执行器函数**，不是 Promise ——
    //   要 this.queue(task)，不能 this.queue.then(task)。
    const next = this.queue(async () => {
      // ⚠️⚠️ **先剥掉宿主专用标记块，再判空**。
      //
      // 主会话里助手发回复时，附件是用宿主专用标记声明的（deliver-assets / media…），
      // 宿主把它渲染成**文件卡片**；但正文是**原样**进同步链路的 ⇒
      // 不剥的话，小球面板里会直接显示出一坨尖括号标签。
      //
      // ⚠️ **过滤放在这一层（写入镜像之前）**，不是放在前端用 CSS 藏 ——
      //   线上镜像文件里就不该存这些标记，界面上也不该看见。
      //
      // ⚠️ **过滤后为空 ⇒ 拒收**（EMPTY_TEXT）：整条只有附件、没有一句话时，
      //   小球里不该出现一个空白消息块。
      // ⚠️⚠️ **149**：**先读附件，再剥正文** —— stripHostTags 会把 <deliver-assets>
      //   整块删掉（含里面的 <media>）⇒ 剥完就再也拿不到文件名了。
      const files = parseDeliverAssets(text);
      const stripped = stripHostTags(text);
      const clean = stripped.trim();
      // ⚠️ **149**：正文空但**有附件** ⇒ 收下（附件本身就是那条回复的内容；
      //   老板 19:42 现场：只有附件的回复在小球里整条不见了）。
      //   正文和附件**都没有** ⇒ 仍然拒收，不留空白消息块。
      if (!clean && !files.length) throw new Error('EMPTY_TEXT');
      // ⚠️ **去重**：同一条回复有两条来路 ——
      //   ① Hook 的 Stop 事件（主会话那一轮结束时推过来的）
      //   ② 投递接口自己拿到的返回值 / Agent 手动 bunny_ball_reply
      //   两条都记 ⇒ 小窗里同一句话出现两次。
      //
      // ⚠️⚠️ **判重依据是「同角色 + 同正文」，绝不是「同 turn」**。
      //   旧版按「同 turn id + 同角色」直接返回旧条目 —— 同一轮里 Bunny 发**多条不同的**
      //   消息时（多次 send_to_user），第二条会被静默丢弃，
      //   而且「先到的那条」永远赢：哪怕后面来的是用户真正看到的那条，也进不来。
      //   实测因此漏掉主会话两轮的用户可见回复。
      //
      //   现在的判据：**同角色 + 同正文**，且（同 turn 或 15 秒内）——
      //   · 同一句话从两条来路到齐 ⇒ 正文相同 ⇒ 只显示一遍（不回归）
      //   · 同一轮里的**不同**正文 ⇒ 不同的话 ⇒ 都进小球（修好）
      const turnId = String(options.turnId ?? '');
      // ⚠️ **at 可以指定**：重建/回放时用**事件发生的那一刻**当时间戳，
      //   而不是「跑重建脚本的那一秒」—— 否则一整段历史会被压进同一个瞬间，
      //   时间线上看起来像「几十条消息挤在 153ms 内写完」的噪声簇。
      //   线上正常写入不传 at ⇒ 就是 Date.now()。
      const stamp = Number.isFinite(Number(options.at)) ? Number(options.at) : Date.now();
      const sameText = this.messages.find((item) => {
        if (item.role !== role || item.text !== clean) return false;
        // ⚠️ 149：正文为空的消息按**附件清单**区分 —— 同一轮里两条不同的纯附件回复
        //   不该被当成重复（那样第二条会静默消失）。
        if (!clean && filesSignatureOf(item) !== filesSignatureOf({ files })) return false;
        // 同一轮里的同一句话 ⇒ 重复（不同来路送的是同一条）
        if (turnId && item.turnId === turnId) return true;
        // 拿不到 turn id 时退回时间窗（以本条自己的时刻为基准）
        return Math.abs(stamp - item.at) < 15000;
      });
      if (sameText) return sameText;
      this.seq += 1;
      /** @type {MirrorMessage} */
      const message = {
        id: `m-${this.seq}`,
        role,
        text: clean,
        at: stamp,
        origin: options.origin || 'main',
        sessionId: String(options.sessionId ?? this.boundSessionId),
        turnId: String(options.turnId ?? ''),
      };
      if (files.length) message.files = files;
      if (options.delivery) message.delivery = options.delivery;
      if (options.bubble) message.bubble = true;
      if (options.fromSession) message.fromSession = true;
      // ⚠️ **按真实时刻插入，不能一律追加到末尾**：
      //   探针补进来的是「早就发生、刚刚才读到」的消息 —— 追加到末尾的话，
      //   时间线就乱了（旧消息排在新消息后面）。
      //   数组保持按 at 升序 ⇒ 上限裁剪用 slice(-200) 就是「丢掉最旧的 200 条以外」。
      this.messages.splice(insertIndexByAt(this.messages, message.at), 0, message);
      if (this.messages.length > 200) this.messages = this.messages.slice(-200);
      await this.writeNow();
      return message;
    });
    return next;
  }

  /**
   * 把一条已有消息标记成「来自目标会话」。
   *
   * ⚠️ **为什么需要**：小球发出去时会先乐观回显一条（origin=ball），
   *   随后目标会话的 UserPromptSubmit 又报来**同一条**消息。
   *   两份都留着，用户就会看到「两份互相矛盾的内容」⇒ 合并成一条。
   *
   * @param {string} id
   * @param {{sessionId?: string, turnId?: string}} [info]
   * @returns {Promise<MirrorMessage | null>}
   */
  markAsSession(id, info = {}) {
    const next = this.queue(async () => {
      const message = this.messages.find((item) => item.id === id);
      if (!message) return null;
      message.fromSession = true;
      if (info.sessionId) message.sessionId = String(info.sessionId);
      if (info.turnId) message.turnId = String(info.turnId);
      await this.writeNow();
      return message;
    });
    return next;
  }

  /**
   * 绑定被镜像的会话。
   * @param {string} sessionId
   * @param {string} source
   * @returns {Promise<void>}
   */
  async bind(sessionId, source) {
    const id = String(sessionId ?? '').trim();
    if (!id || id === this.boundSessionId) return;
    this.boundSessionId = id;
    this.boundSource = String(source ?? 'hook');
    await this.persist();
  }

  /**
   * 压缩时间线：只留最近 keep 条，旧的折起来（**不删数据**，只是不显示）。
   *
   * ⭐ 这是小球**自己的**语义：对话窗里的旧消息太多时收一收，
   *   免得整条时间线越长越难读。被折掉多少条记在 compacted 里，界面上如实显示。
   *
   * @param {number} [keep] 保留最近多少条
   * @returns {Promise<{folded: number, kept: number, total: number}>}
   */
  compact(keep = 40) {
    const limit = Math.max(1, Number(keep) || 40);
    const next = this.queue(async () => {
      const before = this.messages.length;
      if (before <= limit) {
        return { folded: 0, kept: before, total: this.compacted.folded };
      }
      const folded = before - limit;
      this.messages = this.messages.slice(-limit);
      this.compacted = {
        at: Date.now(),
        folded: this.compacted.folded + folded,
      };
      await this.writeNow();
      return { folded, kept: this.messages.length, total: this.compacted.folded };
    });
    return next;
  }

  /**
   * 清空时间线。
   * @returns {Promise<void>}
   */
  clear() {
    const next = this.queue(async () => {
      this.messages = [];
      await this.writeNow();
    });
    return next;
  }
}

/**
 * 从消息 id 里取序号（m-12 → 12）。
 * @param {string} id
 * @returns {number}
 */
function idSeq(id) {
  const matched = /-(\d+)$/.exec(String(id ?? ''));
  return matched ? Number(matched[1]) : 0;
}

/**
 * 事件总线：轮询若干个 events.jsonl，把新行交给回调。
 *
 * ⚠️ **为什么是轮询而不是 fs.watch**：文件会被多个进程追加（每个会话的 hook
 *   都可能写），watch 在 Windows 上对「别的进程追加」不可靠；轮询 400ms
 *   足够快，而且实现简单、没有丢事件的风险。
 *
 * @module miniapp/node/mirror
 */
export class EventBus {
  /**
   * @param {{paths: string[], onEvent: (event: any) => void | Promise<void>,
   *   logger?: {warn?: (code: string, fields?: Record<string, unknown>) => void},
   *   pollMs?: number, offsetFile?: string}} deps
   */
  constructor({ paths, onEvent, logger = {}, pollMs = 400, offsetFile = '' }) {
    this.paths = [...paths];
    this.onEvent = onEvent;
    this.logger = logger;
    this.pollMs = pollMs;
    /** @type {Map<string, number>} 每个文件读到哪儿了 */
    this.offsets = new Map();
    this.offsetFile = offsetFile;
    // ⚠️ **必须记住读到哪儿了**：否则 runtime 一重启就把整份事件历史重放一遍 ——
    //   实测那会让旧会话的 Stop 事件再次触发「回收」，小球里冒出来一条
    //   八竿子打不着的旧回复。
    if (this.offsetFile) {
      try {
        const saved = JSON.parse(readFileSync(this.offsetFile, 'utf8'));
        if (saved && typeof saved === 'object') {
          for (const [file, offset] of Object.entries(saved)) {
            if (Number.isFinite(offset) && offset > 0) this.offsets.set(file, offset);
          }
        }
      } catch {
        /* 没有存档就从头读 */
      }
    }
    /** @type {NodeJS.Timeout | null} */
    this.timer = null;
    this.running = false;
    this.pending = Promise.resolve();
  }

  /**
   * 加一个候选路径（发现新路径时用）。
   * @param {string} file
   */
  addPath(file) {
    if (file && !this.paths.includes(file)) this.paths.push(file);
  }

  /**
   * 开始轮询。
   */
  start() {
    if (this.running) return;
    this.running = true;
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
   * 把偏移量落盘（下次启动从这儿接着读）。
   */
  saveOffsets() {
    if (!this.offsetFile) return;
    try {
      writeFileSync(this.offsetFile, JSON.stringify(Object.fromEntries(this.offsets)), 'utf8');
    } catch {
      /* 记不住就下次重放一次，不致命 */
    }
  }

  /**
   * 读一遍所有候选文件里新增的行。
   * @returns {Promise<void>}
   */
  async drain() {
    for (const file of this.paths) {
      await this.drainOne(file);
    }
  }

  /**
   * @param {string} file
   * @returns {Promise<void>}
   */
  async drainOne(file) {
    let stat;
    try {
      const { stat: statFn } = await import('node:fs/promises');
      stat = await statFn(file);
    } catch {
      return; // 文件还不存在（还没有 hook 写过）。
    }
    const offset = this.offsets.get(file) ?? 0;
    if (stat.size < offset) {
      // 文件被截断/重建了 —— 从头再读。
      this.offsets.set(file, 0);
      return this.drainOne(file);
    }
    if (stat.size === offset) return;

    let chunk = '';
    try {
      const { open } = await import('node:fs/promises');
      const handle = await open(file, 'r');
      try {
        const buffer = Buffer.alloc(stat.size - offset);
        await handle.read(buffer, 0, buffer.length, offset);
        chunk = buffer.toString('utf8');
      } finally {
        await handle.close();
      }
    } catch (error) {
      this.logger.warn?.('bunny_ball.mirror.read_failed', {
        path: file,
        reason: error instanceof Error ? error.message : 'unknown',
      });
      return;
    }

    // 只有整行才处理；半行留着等下一轮（把不完整的尾巴退回去）。
    const lastNewline = chunk.lastIndexOf('\n');
    if (lastNewline < 0) return;
    const complete = chunk.slice(0, lastNewline);
    const partial = chunk.slice(lastNewline + 1);
    this.offsets.set(file, stat.size - Buffer.byteLength(partial, 'utf8'));
    this.saveOffsets();

    for (const line of complete.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const event = JSON.parse(trimmed);
        await this.onEvent(event);
      } catch (error) {
        this.logger.warn?.('bunny_ball.mirror.event_failed', {
          reason: error instanceof Error ? error.message : 'unknown',
        });
      }
    }
  }
}
