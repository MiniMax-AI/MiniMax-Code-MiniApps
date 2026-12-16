// @ts-check

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { factRootPaths, assertInsideRealpath } from './paths.mjs';
import { appendJsonl, readJsonl, dayKey, monthKey } from './store.mjs';
import { listInstalledPods } from './pods.mjs';

/**
 * 活动落盘：把宿主会话里的最终回复抓成草稿，等用户确认后再变成事实。
 * 为什么先落草稿：会话回复不是事实，确认权在人，App 不替他下判断。
 */

const DRAFT_ID_RE = /^D-(\d{8})-(\d{4})$/;

/** 串行化写：宿主事件可能连着来，并发追加会算出同一个序号。 */
let writeChain = Promise.resolve();

/** 把一段写操作排进串行队列，保证同一时刻只有一条在写草稿箱。 */
function serialize(task) {
  const next = writeChain.then(task, task);
  writeChain = next.then(() => {}, () => {});
  return next;
}

/** 当日草稿序号：草稿 id 是 D-YYYYMMDD-NNNN，序号按当天算。 */
function nextDraftSeq(rows, date) {
  const prefix = 'D-' + dayKey(date);
  let max = 0;
  for (const row of rows) {
    if (!row || typeof row.id !== 'string') continue;
    if (!row.id.startsWith(prefix + '-')) continue;
    const match = DRAFT_ID_RE.exec(row.id);
    if (!match) continue;
    const seq = Number(match[2]);
    if (Number.isFinite(seq) && seq > max) max = seq;
  }
  return max + 1;
}

/** 对账冷却：按需触发，最多每 60 秒回捞一次，避免频繁扫会话列表。 */
const RECONCILE_COOLDOWN_MS = 60 * 1000;

function draftFile(factRoot, date) {
  return path.join(factRootPaths(factRoot).draftsDir, 'D-' + monthKey(date) + '.jsonl');
}

/**
 * 从事件里取正文。宿主事件字段名以实测为准，这里按多种取法依次尝试，取不到就 null。
 * 为什么不抛错：宿主升级改字段名不该让整个 App 崩。
 */
export function extractEventText(event) {
  if (!event || typeof event !== 'object') return null;
  const candidates = [
    event.text,
    event.message && typeof event.message === 'object' ? event.message.text : null,
    typeof event.message === 'string' ? event.message : null,
    event.content,
    event.reply,
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
  }
  return null;
}

/** 回合 id：同样按多种取法依次尝试，取不到记 null。 */
export function extractTurnId(event) {
  if (!event || typeof event !== 'object') return null;
  const candidates = [event.turnId, event.turn_id, event.id];
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue;
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
    if (typeof candidate === 'number') return String(candidate);
  }
  return null;
}

/** 会话 id 与标题：同样兼容多种字段名。 */
export function extractSessionInfo(event) {
  if (!event || typeof event !== 'object') return { sessionId: null, title: null };
  const sessionId = event.sessionId ?? event.session_id
    ?? (event.session && typeof event.session === 'object' ? event.session.id ?? event.session.sessionId : null)
    ?? null;
  const title = event.title ?? event.sessionTitle ?? event.session_title
    ?? (event.session && typeof event.session === 'object' ? event.session.title : null)
    ?? null;
  return {
    sessionId: sessionId === null || sessionId === undefined ? null : String(sessionId),
    title: title === null || title === undefined ? null : String(title),
  };
}

/** 事件类型：同样兼容多种字段名，取不到当普通事件处理。 */
export function extractEventType(event) {
  if (!event || typeof event !== 'object') return null;
  const candidates = [event.type, event.kind, event.name, event.event, event.eventType];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
  }
  return null;
}

/** 去重指纹：会话 id + 正文 SHA256。同一条回复只落一条。 */
export function fingerprintOf(sessionId, text) {
  const hash = crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
  return hash;
}

/**
 * 从正文里抽路径：带扩展名的路径串算产物落位。
 * 先剔掉 URL：链接不是产物落位，混进去会污染证据清单。
 * 逐词扫描而不是整段正则：这样相对路径 artifacts/out.md 能整条拿到，不会只截到后半截。
 */
export function extractArtifacts(text) {
  const out = [];
  const seen = new Set();
  const raw = String(text || '');
  const withoutUrl = raw.replace(/https?:\/\/[^\s，。；、"'（）)]+/g, ' ');
  const tokens = withoutUrl.split(/[\s，。；、"'（）()\[\]]+/);
  for (const token of tokens) {
    const cleaned = token.replace(/[.,;:]+$/, '');
    if (!cleaned || cleaned.length < 4) continue;
    if (!cleaned.includes('/') && !cleaned.includes('\\')) continue;
    if (!/\.[A-Za-z0-9]{1,8}$/.test(cleaned)) continue;
    if (seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push({ kind: 'process', path: cleaned, note: null });
  }
  return out;
}

/** 从正文里抽来源：URL 记 web，带库名关键词的行记 db。 */
export function extractSource(text, artifacts) {
  const raw = String(text || '');
  const url = raw.match(/https?:\/\/[^\s，。；、"'（）)]+/);
  if (url) {
    return { kind: 'web', locator: url[0], retrieved_at: new Date().toISOString(), note: null };
  }
  const dbLine = raw.split(/\r?\n/).find((line) => /库名|数据库|\bDB\b|database/i.test(line));
  if (dbLine) {
    const locator = dbLine.replace(/^[^：:\n]*[：:]/, '').trim();
    if (locator) {
      return { kind: 'db', locator: locator.slice(0, 200), retrieved_at: new Date().toISOString(), note: null };
    }
  }
  if (artifacts && artifacts.length) {
    return { kind: 'file', locator: artifacts[0].path, retrieved_at: new Date().toISOString(), note: null };
  }
  return null;
}

/**
 * 猜舱：正文里出现已装舱的标签或编号就算命中，标 inferred=true。
 * 为什么标 inferred：这是猜的，不是用户指定的，事实里要能看出来。
 */
export async function inferPod(text, pods) {
  const raw = String(text || '');
  for (const pod of pods) {
    const label = pod.label || pod.id;
    if (label && raw.includes(label)) {
      return { pod: pod.id, pod_label: label, pod_inferred: true };
    }
    if (pod.id && new RegExp('(^|[^a-zA-Z0-9])' + pod.id.replace(/[.*+?^\${}()|[\]\\]/g, '\\$&') + '([^a-zA-Z0-9]|$)').test(raw)) {
      return { pod: pod.id, pod_label: label, pod_inferred: true };
    }
  }
  return { pod: null, pod_label: null, pod_inferred: false };
}

/** 读草稿箱全部行。 */
export async function readDraftRows(factRoot) {
  const { draftsDir } = factRootPaths(factRoot);
  let names = [];
  try {
    names = await fs.readdir(draftsDir);
  } catch {
    return [];
  }
  const rows = [];
  for (const name of names.sort()) {
    if (!name.startsWith('D-') || !name.endsWith('.jsonl')) continue;
    const result = await readJsonl(path.join(draftsDir, name));
    rows.push(...result.rows);
  }
  return rows;
}

/**
 * 待确认草稿：type=draft 且没有被 accept / void 指向。
 */
export function pendingDrafts(rows) {
  const settled = settledMap(rows);
  return rows.filter((row) => row && row.type === 'draft' && row.id
    && !settled.voided.has(row.id) && !settled.accepted.has(row.id));
}

/**
 * 结算情况：哪条草稿被确认了、哪条被作废了。
 * 为什么分开算：作废的草稿不该再出现；确认过的要留着让用户看到「已成事实」。
 */
export function settledMap(rows) {
  const accepted = new Map();
  const voided = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    if (row.type === 'accept' && row.draft_id) {
      accepted.set(row.draft_id, { fact_id: row.fact_id || null, accepted_at: row.created_at || null });
    }
    if (row.type === 'void' && row.draft_id) voided.add(row.draft_id);
  }
  return { accepted, voided };
}

/**
 * 落一条草稿。指纹已存在则跳过（去重）。
 */
export async function appendDraft(factRoot, draft) {
  return serialize(async () => {
  const date = new Date().toISOString();
  const file = draftFile(factRoot, date);
  const existing = await readJsonl(file);
  const allRows = await readDraftRows(factRoot);
  if (draft.fingerprint && allRows.some((row) => row && row.fingerprint === draft.fingerprint)) {
    return { written: false, draft: null, reason: '这条回复已经落过草稿了' };
  }
  const seq = nextDraftSeq(existing.rows, date);
  // 边界复核：草稿文件必须落在事实根内，符号链接逃逸一律拒绝。
  await assertInsideRealpath(factRoot, file);
  const row = {
    v: 1,
    type: 'draft',
    id: 'D-' + dayKey(date) + '-' + String(seq).padStart(4, '0'),
    created_at: date,
    session_id: draft.session_id || null,
    turn_id: draft.turn_id || null,
    title: draft.title || null,
    text: draft.text || '',
    pod: draft.pod || null,
    pod_label: draft.pod_label || null,
    pod_inferred: Boolean(draft.pod_inferred),
    artifacts: Array.isArray(draft.artifacts) ? draft.artifacts : [],
    source: draft.source || null,
    kind: draft.kind || 'turn',
    fingerprint: draft.fingerprint || null,
  };
  await appendJsonl(file, row);
  return { written: true, draft: row, reason: '已落草稿' };
  });
}

/** 往草稿文件追加一条结算行（accept / void）。 */
export async function appendDraftEvent(factRoot, type, payload) {
  return serialize(async () => {
  const date = new Date().toISOString();
  const file = draftFile(factRoot, date);
  const existing = await readJsonl(file);
  const seq = nextDraftSeq(existing.rows, date);
  // 边界复核：结算行同样必须落在事实根内。
  await assertInsideRealpath(factRoot, file);
  const row = {
    v: 1,
    type,
    id: 'D-' + dayKey(date) + '-' + String(seq).padStart(4, '0'),
    created_at: date,
    draft_id: payload.draft_id,
  };
  if (type === 'accept') row.fact_id = payload.fact_id;
  if (type === 'void') row.void_of = payload.void_of || payload.draft_id;
  await appendJsonl(file, row);
  return row;
  });
}

/**
 * 落盘观察器。
 * 启动方式：observe({all:true},{onEvent,signal})；宿主不可用时降级为「不可用」，如实上报。
 */
export function createActivity(deps) {
  const { getFactRoot, audit, broadcast } = deps;
  const state = {
    // 取值：observe（在听）/ unavailable（宿主没给会话能力）/ error（观察器出错）
    mode: 'unavailable',
    last_event_at: null,
    reconciled_at: null,
    observed_sessions: 0,
    last_error: null,
    reconcile_running: false,
    last_reconcile_ms: 0,
  };

  /** 把一条正文组装成草稿并落盘。 */
  async function capture(options) {
    const root = getFactRoot();
    if (!root) return { written: false, reason: '事实根还没绑定，先去站务页绑定' };
    const text = options.text;
    if (!text || !String(text).trim()) return { written: false, reason: '正文为空' };
    const pods = await listInstalledPods(root);
    const podInfo = await inferPod(text, pods);
    const artifacts = extractArtifacts(text);
    const source = extractSource(text, artifacts);
    const fingerprint = fingerprintOf(options.session_id || '', text);
    const result = await appendDraft(root, {
      session_id: options.session_id || null,
      turn_id: options.turn_id || null,
      title: options.title || null,
      text: String(text),
      pod: podInfo.pod,
      pod_label: podInfo.pod_label,
      pod_inferred: podInfo.pod_inferred,
      artifacts,
      source,
      kind: 'turn',
      fingerprint,
    });
    if (result.written) {
      state.last_event_at = new Date().toISOString();
      await audit('activity.draft', 'L0', '90_草稿箱', { draft_id: result.draft.id, session_id: options.session_id || null }, 'ok');
      broadcast('draft', { id: result.draft.id });
    }
    return result;
  }

  /** 启动观察器。宿主没给 session 能力就如实标不可用，绝不假装成功。 */
  async function start(context) {
    const session = context && context.session;
    if (!session || typeof session.observe !== 'function') {
      state.mode = 'unavailable';
      state.last_error = '宿主未提供会话观察能力';
      return state;
    }
    try {
      const onEvent = async (event) => {
        try {
          const type = extractEventType(event);
          if (type === 'turn.finished' || type === 'turnFinished') {
            state.last_event_at = new Date().toISOString();
            return;
          }
          if (type !== 'message.committed' && type !== 'messageCommitted') return;
          const text = extractEventText(event);
          if (!text) return;
          const { sessionId, title } = extractSessionInfo(event);
          await capture({ text, session_id: sessionId, turn_id: extractTurnId(event), title });
        } catch {
          // 单条事件出错不应拖垮整个观察器。
          state.last_error = '处理一条宿主事件时出错，已跳过';
        }
      };
      const result = session.observe({ all: true }, { onEvent, signal: context.signal });
      // 不 await：宿主的 observe 可能返回一个长期挂起的 promise，await 会把启动卡住。
      if (result && typeof result.then === 'function') {
        result.then(() => {}, (error) => {
          state.mode = 'error';
          state.last_error = error && error.message ? String(error.message) : '观察器启动失败';
        });
      }
      state.mode = 'observe';
    } catch (error) {
      state.mode = 'unavailable';
      state.last_error = error && error.message ? String(error.message) : '观察器启动失败';
    }
    await reconcile(context, true);
    return state;
  }

  /**
   * 回捞：宿主 session.list() 只给每个会话的最新一条回复。
   * 能力边界：更早的漏轮次没有接口可取，所以这里只能补最新一条。
   */
  async function reconcile(context, force) {
    const now = Date.now();
    if (!force && now - state.last_reconcile_ms < RECONCILE_COOLDOWN_MS) {
      return { skipped: true, reason: '刚对过账' };
    }
    if (state.reconcile_running) return { skipped: true, reason: '正在对账' };
    const session = context && context.session;
    if (!session || typeof session.list !== 'function') {
      state.mode = 'unavailable';
      state.last_error = '宿主未提供会话列表能力';
      return { skipped: true, reason: '宿主无会话列表能力' };
    }
    state.reconcile_running = true;
    state.last_reconcile_ms = now;
    let captured = 0;
    try {
      const listed = await session.list();
      const sessions = listed && Array.isArray(listed.sessions) ? listed.sessions : [];
      state.observed_sessions = sessions.length;
      for (const item of sessions) {
        if (!item || typeof item !== 'object') continue;
        const text = typeof item.lastAssistantText === 'string' ? item.lastAssistantText : null;
        if (!text || !text.trim()) continue;
        const result = await capture({
          text,
          session_id: item.sessionId ? String(item.sessionId) : null,
          turn_id: null,
          title: item.title ? String(item.title) : null,
        });
        if (result.written) captured += 1;
      }
      state.reconciled_at = new Date().toISOString();
    } catch (error) {
      state.last_error = error && error.message ? String(error.message) : '对账失败';
    } finally {
      state.reconcile_running = false;
    }
    return { skipped: false, captured };
  }

  /** 捕获状态快照，给「落盘」页显示。 */
  function captureStatus() {
    return {
      mode: state.mode,
      last_event_at: state.last_event_at,
      reconciled_at: state.reconciled_at,
      observed_sessions: state.observed_sessions,
      last_error: state.last_error,
    };
  }

  return { start, capture, reconcile, captureStatus, state };
}
