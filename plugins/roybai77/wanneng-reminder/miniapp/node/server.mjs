// server.mjs — 万能提醒 Mini App Node 入口：静态页面 + JSON API + SSE + 领域服务
import { createServer } from 'node:http';
import { cp as fspCp, mkdir, readFile, rm as fspRm, stat } from 'node:fs/promises';
import { accessSync, constants as fsConstants, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  Store,
  defaultSettings,
  appDataDir,
  normalizeDeploymentSettings,
  // 批次 C24：周末日（0=周日 … 6=周六）设置归一化
  normalizeWeekendDays,
  atomicWriteFile,
  // 批次 C14：数据存储位置（设置页可改）
  clearDataRootConfig,
  defaultDataRootDir,
  normalizeDataDirPath,
  readDataRootConfig,
  writeDataRootConfig,
} from './store.mjs';
import * as engine from './engine.mjs';
import * as health from './health.mjs';
import { encryptBuffer, decryptBuffer, encryptString, decryptString } from './crypto.mjs';
import { exportPhotoToFile } from './photo.mjs';
import { postWebhook, buildTestCard } from './feishu.mjs';
import * as sched from './scheduler.mjs';
import * as table from './table.mjs';
import { translateServerErrorToEn } from './error-en.mjs';

const MAX_JSON = 1024 * 1024;
const MAX_UPLOAD_JSON = 24 * 1024 * 1024;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp'];
const PHOTO_LABELS = ['正面', '背面', '其他'];
// 批次 C15：filePath 上传照片时按扩展名推断 MIME（mime 可省略）
const PHOTO_EXT_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
};

// 批次 C15：从文件路径的扩展名推断图片 MIME；不支持的扩展名返回空串
function photoMimeFromPath(filePath) {
  const base = basename(String(filePath || '')).toLowerCase();
  const dot = base.lastIndexOf('.');
  if (dot < 0) return '';
  return PHOTO_EXT_MIME[base.slice(dot)] || '';
}

// 批次 C16：filePath 上传且未传 name 时的默认照片名（取干净的附件名或截短）
const PHOTO_NAME_MAX = 40;
const PHOTO_NAME_HARD_MAX = 80;

// 从本机路径推导照片显示名：
// ① 剥离本机附件路径前缀 <time>-asset_<YYYYMMDD>-<HHMMSS>-<ddd>_<hash>_<hash>-<原附件名> → 取「原附件名」
//    （前缀可缺省 <time>-；兼容中文/带空格的文件名）
// ② 普通长文件名（> 40 字符）截短：保留扩展名，主体截断后加「…」，总长 ≤ 40（扩展名过长时上限放宽到 80）
// ③ 最后 .slice(0, 80) 兜底，空则「照片」
function photoDisplayNameFromPath(filePath) {
  const normalized = String(filePath || '').replace(/\\/g, '/');
  let name = basename(normalized).trim();
  const attach = name.match(/asset_\d{8}-\d{6}-\d{3}_[0-9a-f]+(?:_[0-9a-f]+)*-(.+)$/i);
  if (attach && attach[1].trim()) name = attach[1].trim();
  if (name.length > PHOTO_NAME_MAX) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 ? name.slice(dot) : '';
    const limit = ext && ext.length > 12 ? PHOTO_NAME_HARD_MAX : PHOTO_NAME_MAX;
    if (ext && ext.length < limit - 4) {
      name = `${name.slice(0, limit - ext.length - 1)}…${ext}`;
    } else {
      name = `${name.slice(0, limit - 1)}…`;
    }
  }
  return name.slice(0, PHOTO_NAME_HARD_MAX) || '照片';
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

class McpRpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
}

function json(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function jsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        reject(new HttpError(413, '请求内容过大'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(text);
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(new HttpError(400, '请求体不是有效的 JSON'));
      }
    });
    req.on('error', (err) => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

function has(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

// 托管 MCP 工具必填字符串参数：缺失/非字符串/空串抛中文错误
function mcpStringArg(args, key) {
  const v = args[key];
  if (typeof v !== 'string' || !v.trim()) throw new HttpError(400, `缺少参数：${key}`);
  return v.trim();
}

// 数值参数归一：缺省/非数字用默认值，再截到 [lo, hi] 的整数（0 是合法值，不能被当成缺省）
function numOr(value, fallback, lo, hi) {
  const n = Number(value);
  const base = value !== null && value !== undefined && value !== '' && Number.isFinite(n) ? n : fallback;
  return Math.max(lo, Math.min(hi, Math.trunc(base)));
}

// 批次 C18：节假日年份的国家/地区判定 —— 空/未指定视为中国大陆（旧数据兼容）；忽略大小写与空格
const CHINA_COUNTRY_ALIASES = new Set(['中国', '中国大陆', '中华人民共和国', '中国内地', 'cn', 'chn', 'china', 'prc']);
function isChinaCountry(value) {
  const v = typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, '') : '';
  if (!v) return true;
  return CHINA_COUNTRY_ALIASES.has(v);
}

// 批次 C25：节假日配置库（内置国家/地区预设，随插件发布，只读；社区可通过 PR 往 presets 里追加更多国家/地区）
// 文件与本文件同目录：miniapp/node/holiday-presets.json；解析失败时兜底成空列表，不影响服务启动
const HOLIDAY_PRESETS_PATH = fileURLToPath(new URL('./holiday-presets.json', import.meta.url));
let holidayPresetsCache = null;
function loadHolidayPresets() {
  if (holidayPresetsCache) return holidayPresetsCache;
  const fallback = { version: 1, updatedAt: '', presets: [] };
  try {
    const raw = JSON.parse(readFileSync(HOLIDAY_PRESETS_PATH, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.presets)) {
      holidayPresetsCache = fallback;
    } else {
      holidayPresetsCache = {
        version: Number.isInteger(raw.version) ? raw.version : 1,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
        presets: raw.presets,
      };
    }
  } catch {
    holidayPresetsCache = fallback;
  }
  return holidayPresetsCache;
}

// 分类列表校验（PUT /api/settings）：必须是字符串数组，每项 trim 后 1–30 字，最多 50 项；去重保序
function normalizeCategoryListInput(value) {
  const err = () => new HttpError(400, '分类列表无效：每项 1–30 字，最多 50 个');
  if (!Array.isArray(value) || value.length > 50) throw err();
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') throw err();
    const s = item.trim();
    if (!s || s.length > 30) throw err();
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

// 批次 C24：周末日校验（PUT /api/settings）—— 必须是整数数组，取值 0–6（0=周日 … 6=周六）；去重升序；
// 不能选满 7 天（否则没有工作日）；空数组合法（表示没有固定周末）
function normalizeWeekendDaysInput(value) {
  const bad = () => new HttpError(400, '周末设置无效：星期取值需为 0–6 的整数（0=周日…6=周六）');
  if (!Array.isArray(value)) throw bad();
  const out = [];
  for (const item of value) {
    if (item === null || item === undefined || item === '' || typeof item === 'boolean') throw bad();
    const n = Number(item);
    if (!Number.isInteger(n) || n < 0 || n > 6) throw bad();
    if (!out.includes(n)) out.push(n);
  }
  out.sort((a, b) => a - b);
  if (out.length >= 7) throw new HttpError(400, '周末不能选满 7 天，至少保留 1 个工作日');
  return out;
}

// 批次 C26：界面语言校验（PUT /api/settings）—— 只接受 en / zh，其它值 400
function normalizeUiLangInput(value) {
  if (value === 'zh' || value === 'en') return value;
  throw new HttpError(400, '界面语言无效（仅支持 en / zh）');
}

// 记录 #16：部署模式与端口校验（PUT /api/remote 与 PUT /api/settings 共用）
const DEPLOY_MODES = ['cloud', 'local'];
function parseDeployPort(value, label) {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new HttpError(400, `${label}需为 1–65535 的整数`);
  return n;
}
function cleanRemoteText(value, label, maxLen) {
  if (typeof value !== 'string') throw new HttpError(400, `${label}需为文本`);
  const s = value.trim();
  if (s.length > maxLen) throw new HttpError(400, `${label}最多 ${maxLen} 个字符`);
  return s;
}

// 批次 C14：判断两个目录是否指向同一位置（规范化后比较；Windows 下大小写不敏感）
function sameDataDir(a, b) {
  const norm = (p) => {
    try {
      return normalizeDataDirPath(p);
    } catch {
      return String(p ?? '').trim();
    }
  };
  let x = norm(a);
  let y = norm(b);
  if (process.platform === 'win32') {
    x = x.toLowerCase();
    y = y.toLowerCase();
  }
  return x === y;
}

function normalizeDueCycleInput(cycle) {
  const unit = cycle.unit;
  if (cycle.mode === 'day') {
    return {
      mode: 'day',
      unit,
      monthInPeriod: null,
      nth: null,
      weekday: null,
      fallback: null,
      day: Number(cycle.day),
    };
  }
  return {
    mode: 'weekday',
    unit,
    monthInPeriod: ['quarter', 'halfYear', 'year'].includes(unit) ? Number(cycle.monthInPeriod) : null,
    nth: unit === 'week' ? null : Number(cycle.nth),
    weekday: Number(cycle.weekday),
    fallback: cycle.fallback === 'nextFirst' ? 'nextFirst' : 'prev',
  };
}

// 周期规则校验失败的提示：day 模式尽量给出可读范围，保持以「周期规则设置无效」开头
function dueCycleInvalidMessage(cycle) {
  if (cycle && typeof cycle === 'object' && cycle.mode === 'day') {
    const cap = engine.dueCycleDayCap(cycle.unit);
    const rawDay = cycle.day;
    const day = Number(rawDay);
    if (cap && rawDay !== null && rawDay !== undefined && rawDay !== '' && Number.isFinite(day)) {
      return `周期规则设置无效：第 ${rawDay} 天需在 1–${cap} 之间`;
    }
  }
  return '周期规则设置无效';
}

function normalizeReminderInput(body, existing, key, defaultTime = '09:00') {
  const src = body && typeof body === 'object' ? body : {};
  let type;
  if (existing) type = existing.type;
  else if (['general', 'document', 'health', 'countdown'].includes(src.type)) type = src.type;
  else throw new HttpError(400, '缺少有效的提醒类型');

  const name = String(src.name ?? '').trim();
  if (!name) throw new HttpError(400, '请填写名称');
  if (name.length > 80) throw new HttpError(400, '名称不能超过 80 个字');
  const category = String(src.category ?? '').trim().slice(0, 30) || '未分类';
  const note = String(src.note ?? '').trim().slice(0, 1000);

  let longTerm = !!src.longTerm;
  let expiryDate = longTerm ? '' : String(src.expiryDate ?? '').trim();
  let repeatYearly = false;
  let dueMode = 'fixed';
  let dueCycle = null;
  let weekendPolicy = 'inherit';
  let holidayPolicy = 'inherit';
  let pointPolicy = 'none';
  let dataStartRow = 1;
  let dataSource = null;

  if (type === 'general' || type === 'countdown') {
    // 记录 #13：实时数据源（仅常规提醒）；显式传 null 或空 path → 清空，未传 → 保留原值
    if (type === 'general') {
      if (has(src, 'dataSource')) dataSource = engine.normalizeDataSource(src.dataSource);
      else if (existing && existing.dataSource) dataSource = engine.normalizeDataSource(existing.dataSource);
    }
    const hasExplicitStart = src.dataStartRow !== undefined && src.dataStartRow !== null && String(src.dataStartRow).trim() !== '';
    const dsStart = dataSource && Number.isInteger(dataSource.startRow) ? dataSource.startRow : null;
    const rawStart = Number(hasExplicitStart ? src.dataStartRow : dsStart !== null ? dsStart : 1);
    if (!Number.isInteger(rawStart) || rawStart < 1 || rawStart > 100000) {
      throw new HttpError(400, '起始行需为 ≥1 的整数');
    }
    dataStartRow = rawStart;
    weekendPolicy = String(src.weekendPolicy ?? 'inherit');
    if (!engine.WEEKEND_POLICIES.includes(weekendPolicy)) weekendPolicy = 'inherit';
    holidayPolicy = String(src.holidayPolicy ?? 'inherit');
    if (!engine.HOLIDAY_POLICIES.includes(holidayPolicy)) holidayPolicy = 'inherit';
    pointPolicy = src.pointPolicy === 'advance' ? 'advance' : 'none';
    if (src.dueMode === 'cycle') {
      if (!engine.isValidDueCycle(src.dueCycle)) throw new HttpError(400, dueCycleInvalidMessage(src.dueCycle));
      dueMode = 'cycle';
      dueCycle = normalizeDueCycleInput(src.dueCycle);
      longTerm = false;
      expiryDate = '';
      repeatYearly = false;
    } else {
      if (!longTerm && !engine.isValidYmd(expiryDate)) throw new HttpError(400, '请选择有效的到期日');
      repeatYearly = !longTerm && !!src.repeatYearly;
    }
  } else if (type === 'health') {
    // 健康提醒没有到期日概念：不要求 expiryDate，也不参与节假日避让
    longTerm = false;
    expiryDate = '';
    repeatYearly = false;
    holidayPolicy = 'none';
  } else {
    if (!longTerm && !engine.isValidYmd(expiryDate)) throw new HttpError(400, '请选择有效的到期日');
    repeatYearly = !longTerm && !!src.repeatYearly;
    holidayPolicy = String(src.holidayPolicy ?? 'inherit');
    if (!engine.VALID_POLICIES.includes(holidayPolicy)) holidayPolicy = 'inherit';
  }

  let rawRules = Array.isArray(src.rules) ? src.rules : [];
  // 倒计时未传 rules 时，按 countdown 语义配置（leadDays / freq）翻译成等价规则
  if (type === 'countdown' && rawRules.length === 0 && src.countdown && typeof src.countdown === 'object') {
    const cd0 = src.countdown;
    const freq0 = cd0.freq && typeof cd0.freq === 'object' ? cd0.freq : {};
    const mode0 = freq0.mode === 'daily' ? 'daily' : freq0.mode === 'once' ? 'once' : 'interval';
    rawRules = [
      {
        daysBefore: numOr(cd0.leadDays, 30, 0, 3650),
        time: defaultTime,
        repeat: mode0,
        intervalDays: mode0 === 'interval' ? numOr(freq0.everyDays, 2, 1, 365) : null,
      },
    ];
  }
  if (type !== 'health' && rawRules.length < 1) throw new HttpError(400, '至少需要一条提醒规则');
  if (rawRules.length > 16) throw new HttpError(400, '提醒规则最多 16 条');
  const rules = rawRules.map((r, i) => {
    const daysBefore = Number(r?.daysBefore);
    if (!Number.isInteger(daysBefore) || daysBefore < 0 || daysBefore > 3650) {
      throw new HttpError(400, `第 ${i + 1} 条提醒规则的提前天数无效（0–3650）`);
    }
    const time = String(r?.time ?? '').trim() || defaultTime;
    if (!engine.isValidTime(time)) throw new HttpError(400, `第 ${i + 1} 条提醒规则的发送时刻无效（HH:mm）`);
    const repeat = ['once', 'daily', 'interval'].includes(r?.repeat) ? r.repeat : 'once';
    let intervalDays = null;
    if (repeat === 'interval') {
      intervalDays = Number(r?.intervalDays);
      if (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 365) {
        throw new HttpError(400, `第 ${i + 1} 条提醒规则的间隔天数无效（1–365）`);
      }
    }
    return {
      id: typeof r?.id === 'string' && /^[A-Za-z0-9_-]{1,24}$/.test(r.id) ? r.id : `rule_${i + 1}`,
      daysBefore,
      time,
      repeat,
      intervalDays,
      enabled: r?.enabled !== false,
    };
  });
  rules.sort((a, b) => b.daysBefore - a.daysBefore || a.time.localeCompare(b.time));

  const out = {
    type,
    name,
    category,
    note,
    longTerm,
    expiryDate,
    repeatYearly,
    dueMode,
    dueCycle,
    weekendPolicy,
    holidayPolicy,
    pointPolicy,
    rules,
  };
  if (type === 'general') {
    out.dataStartRow = dataStartRow;
    if (dataSource) {
      dataSource.startRow = dataStartRow;
      out.dataSource = dataSource;
    } else {
      out.dataSource = null;
    }
  }
  if (type === 'document') {
    if (!existing) {
      out.idNumberEnc =
        typeof src.idNumber === 'string' && src.idNumber.trim() ? encryptString(key, src.idNumber.trim().slice(0, 100)) : null;
    } else if (has(src, 'idNumber')) {
      const val = typeof src.idNumber === 'string' ? src.idNumber.trim().slice(0, 100) : '';
      out.idNumberEnc = val ? encryptString(key, val) : null;
    } else {
      out.idNumberEnc = existing.idNumberEnc || null;
    }
  }
  if (type === 'health') {
    const cad = src.cadence && typeof src.cadence === 'object' ? src.cadence : null;
    if (!cad || !cad.mode) {
      throw new HttpError(400, '健康提醒必须提供 cadence（提醒节奏）');
    }
    const weekDaysIn = Array.isArray(cad.weekDays)
      ? cad.weekDays.map((n) => Math.trunc(Number(n))).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
      : [];
    out.cadence = {
      mode: cad.mode === 'weeklyQuota' ? 'weeklyQuota' : 'interval',
      everyMinutes: numOr(cad.everyMinutes, 60, 1, 1440),
      startTime: engine.isValidTime(cad.startTime) ? cad.startTime : '09:00',
      endTime: engine.isValidTime(cad.endTime) ? cad.endTime : '21:00',
      // 记录 #4：weeklyQuota 每个可用日的提醒时刻；缺省/老数据一律按 09:00（旧数据不迁移）
      time: engine.isValidTime(cad.time) ? cad.time : '09:00',
      // 记录 #4：weekDays 两种模式通用；过滤为 0–6 整数、去重升序，空/缺省 = 全周
      weekDays: weekDaysIn.length ? Array.from(new Set(weekDaysIn)).sort((a, b) => a - b) : [0, 1, 2, 3, 4, 5, 6],
    };
    const q = src.quota && typeof src.quota === 'object' ? src.quota : {};
    out.quota = {
      period: q.period === 'week' ? 'week' : 'day',
      target: numOr(q.target, 1, 1, 99),
      requireDistinctDays: q.requireDistinctDays !== false,
    };
    // 记录 #4：weeklyQuota 每个可用日只提醒一次，目标次数超过可用日数直接报错（不静默封顶）
    if (out.cadence.mode === 'weeklyQuota' && out.quota.target > out.cadence.weekDays.length) {
      throw new HttpError(
        400,
        `目标次数 ${out.quota.target} 超过可用日 ${out.cadence.weekDays.length}（请增加每周提醒天数或降低目标次数）`,
      );
    }
    const cp = src.completion && typeof src.completion === 'object' ? src.completion : {};
    out.completion = {
      mode: cp.mode === 'count' ? 'count' : 'single',
      targetCount: numOr(cp.targetCount, 1, 1, 99),
    };
    // 记录 #6：健康提醒是否参与每周汇总（缺省参与；已有提醒未传该字段时保持原值）
    const wsSrc = src.weeklySummary && typeof src.weeklySummary === 'object' ? src.weeklySummary : null;
    const wsExisting =
      existing && existing.weeklySummary && typeof existing.weeklySummary === 'object' ? existing.weeklySummary : null;
    out.weeklySummary = {
      included: wsSrc ? wsSrc.included !== false : wsExisting ? wsExisting.included !== false : true,
    };
  }
  if (type === 'countdown') {
    const cd = src.countdown && typeof src.countdown === 'object' ? src.countdown : {};
    const freq = cd.freq && typeof cd.freq === 'object' ? cd.freq : {};
    out.countdown = {
      leadDays: numOr(cd.leadDays, 30, 0, 3650),
      freq: {
        mode: freq.mode === 'daily' ? 'daily' : freq.mode === 'once' ? 'once' : 'interval',
        everyDays: numOr(freq.everyDays, 2, 1, 365),
      },
      askAtDue: cd.askAtDue !== false,
      confirmWindowHours: numOr(cd.confirmWindowHours, 24, 1, 168),
      tone: typeof cd.tone === 'string' && cd.tone.trim() ? cd.tone.trim().slice(0, 30) : 'auto',
    };
  }
  return out;
}

// 上传数据表格解码/校验：仅 xlsx/csv/json，≤5MB，解析失败透传中文原因
function decodeDataFile(body) {
  const src = body && typeof body === 'object' ? body : {};
  const ext = table.extOf(src.name);
  if (!ext) throw new HttpError(400, '仅支持 xlsx / csv / json 数据文件');
  let b64 = String(src.dataBase64 || '');
  const comma = b64.indexOf(',');
  if (b64.startsWith('data:') && comma > 0) b64 = b64.slice(comma + 1);
  if (!b64.trim()) throw new HttpError(400, '文件内容为空');
  const buffer = Buffer.from(b64, 'base64');
  if (!buffer.length) throw new HttpError(400, '文件内容为空');
  if (buffer.length > table.TABLE_MAX_BYTES) throw new HttpError(400, '数据文件不能超过 5MB');
  const name = String(src.name || '').replace(/[\\/]/g, '_').trim().slice(0, 120) || `data.${ext}`;
  let parsed;
  try {
    parsed = table.parseTableBuffer(buffer, { ext, sheet: src.sheet || undefined });
  } catch (err) {
    throw new HttpError(400, err?.message || '数据文件解析失败');
  }
  return { name, ext, buffer, parsed };
}

// 数据表格锚点同步（记录 #10）：把 dataRowAnchor 重写为当前下一次到期日，
// 并按旧锚点→新锚点的偏移差同步起始行（偏移口径统一来自 engine.noteRowOffsetDelta，三处写路径共用）。
// delta === 0 时起始行不动；delta 非 0 时 newStart = 旧起始行 + delta，越界（> rowCount）钳到 rowCount 并置 dataStartRowClamped。
function syncDataRowAnchor(reminder, rowCount, { clampWhenUnchanged = false } = {}) {
  const oldAnchor = reminder.dataRowAnchor || '';
  const newAnchor = engine.effectiveDueDate(reminder, engine.localToday()) || '';
  const delta =
    engine.isValidYmd(oldAnchor) && engine.isValidYmd(newAnchor)
      ? engine.noteRowOffsetDelta(reminder, oldAnchor, newAnchor)
      : 0;
  let start = Number(reminder.dataStartRow);
  if (!Number.isInteger(start) || start < 1) start = 1;
  if (delta !== 0) {
    start = Math.max(1, start + delta);
    if (rowCount >= 1 && start > rowCount) {
      start = rowCount;
      reminder.dataStartRowClamped = true;
    } else {
      reminder.dataStartRowClamped = false;
    }
  } else if (clampWhenUnchanged && rowCount >= 1) {
    // 重新导入/替换表格：沿用「起始行 > 总行数则钳到总行数」的既有语义
    if (start > rowCount) {
      start = rowCount;
      reminder.dataStartRowClamped = true;
    } else {
      reminder.dataStartRowClamped = false;
    }
  }
  reminder.dataStartRow = Math.max(1, start);
  reminder.dataRowAnchor = newAnchor;
  return reminder;
}

// 常规提醒数据表格字段收尾：校验起始行、重算「下一次到期日」锚点
// 记录 #13：允许只有 dataSource（实时数据源）没有 dataFile（快照）的提醒；两者皆无才重置起始行/锚点
function applyDataFileState(reminder) {
  if (!reminder || reminder.type !== 'general') return reminder;
  const df = reminder.dataFile || null;
  const ds = engine.normalizeDataSource(reminder.dataSource);
  if (!df && !ds) {
    reminder.dataFile = null;
    reminder.dataSource = null;
    reminder.dataRowAnchor = '';
    reminder.dataStartRow = Math.max(1, Number(reminder.dataStartRow) || 1);
    reminder.dataStartRowClamped = false;
    return reminder;
  }
  let rowCount = Math.max(0, Number(df && df.rowCount) || 0);
  if (!df && ds) {
    try {
      const resolved = engine.resolveNoteTable(reminder, null);
      rowCount = resolved.table && Array.isArray(resolved.table.rows) ? resolved.table.rows.length : 0;
    } catch {
      rowCount = 0;
    }
  }
  const start = Number(reminder.dataStartRow);
  if (rowCount >= 1 && (!Number.isInteger(start) || start < 1 || start > rowCount)) {
    throw new HttpError(400, `起始行需为 1–${rowCount} 的整数`);
  }
  reminder.dataStartRow = Math.max(1, Number.isInteger(start) ? start : 1);
  syncDataRowAnchor(reminder, rowCount);
  if (ds) reminder.dataSource = { ...ds, startRow: reminder.dataStartRow };
  else reminder.dataSource = null;
  return reminder;
}

// 周期型常规提醒：任一提醒规则提前天数超过本周期上限 → 400
function assertGeneralCycleLimit(reminder, holidays, settings, today) {
  if (!reminder || reminder.type !== 'general' || reminder.dueMode !== 'cycle') return null;
  const limit = engine.computeCycleLimit(reminder, holidays, settings, today);
  if (!limit || limit.maxDaysBefore === null || limit.maxDaysBefore === undefined) return limit;
  const rules = Array.isArray(reminder.rules) ? reminder.rules : [];
  for (let i = 0; i < rules.length; i++) {
    if (Number(rules[i]?.daysBefore) > limit.maxDaysBefore) {
      throw new HttpError(400, `第 ${i + 1} 条提醒规则提前天数超过本周期上限（最多 ${limit.maxDaysBefore} 天）`);
    }
  }
  return limit;
}

// 常规提醒的到期日避让信息（供 state / preview 复用）
function generalDueAdjustment(reminder, due, index, settings) {
  if (!due) return { adjustedDueDate: null, dueAdjustment: null };
  const weekendPolicy = engine.resolveGeneralPolicy(reminder, 'weekendPolicy', settings || {});
  const holidayPolicy = engine.resolveGeneralPolicy(reminder, 'holidayPolicy', settings || {});
  const adj = engine.adjustDueDate(
    due,
    { weekendPolicy, holidayPolicy },
    index || engine.buildHolidayIndex({ years: {} }, { weekendDays: settings?.weekendDays }),
  );
  return { adjustedDueDate: adj.date, dueAdjustment: adj.adjusted || adj.missingYear ? adj : null };
}

function validateWebhookUrl(raw) {
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new HttpError(400, 'Webhook 地址格式无效');
  }
  if (url.protocol !== 'https:') throw new HttpError(400, 'Webhook 地址必须是 https 链接');
  if (!['open.feishu.cn', 'open.larksuite.com'].includes(url.hostname)) {
    throw new HttpError(400, '请填写飞书群机器人 Webhook 地址（open.feishu.cn 开头）');
  }
  if (!url.pathname.startsWith('/open-apis/bot/v2/hook/')) {
    throw new HttpError(400, '不像飞书群机器人 Webhook 地址，请检查是否复制完整');
  }
  return url.toString();
}

function enrichInstance(inst, reminder, today) {
  // 批次 C35：MCP 英文兜底（中文 name / summary / text 保持原样，Web UI 仍用中文）
  const nameEn =
    inst.kind === 'annual'
      ? `${inst.targetYear} holiday schedule`
      : inst.kind === 'healthSummary'
        ? 'Weekly health summary'
        : reminder?.name || '(reminder deleted)';
  return {
    key: inst.key,
    kind: inst.kind,
    reminderId: inst.reminderId,
    name:
      inst.kind === 'annual'
        ? `${inst.targetYear} 年节假日安排`
        : inst.kind === 'healthSummary'
          ? '本周健康执行情况汇总'
          : reminder?.name || '（提醒已删除）',
    nameEn,
    type: reminder?.type || null,
    category: reminder?.category || null,
    finalDate: inst.finalDate,
    time: inst.time,
    plannedAt: engine.localDateTime(inst.finalDate, inst.time).toISOString(),
    dueDate: inst.dueDate || null,
    adjustedDueDate: inst.adjustedDueDate || null,
    dueAdjustment: inst.dueAdjustment || null,
    daysLeft: inst.dueDate ? engine.diffDays(inst.dueDate, today) : null,
    adjusted: !!inst.adjusted,
    targetYear: inst.targetYear || null,
    hits: (inst.hits || []).map((h) => ({
      ...h,
      text: engine.describeHit(h, inst),
      textEn: engine.describeHit(h, inst, 'en'),
    })),
    summary: engine.describeInstance(inst),
    summaryEn: engine.describeInstance(inst, 'en'),
    missingHolidayYear: inst.missingHolidayYear || null,
    // 记录 #9：提醒点晚于避让后到期日的告警（结构化字段，不写入提醒正文）
    warnings: Array.isArray(inst.warnings) ? inst.warnings : [],
    pointAfterDue: !!(inst.warnings && inst.warnings.length),
  };
}

function sanitizeReminder(r, today, nextInstances, index, settings, allInstances) {
  const due = engine.effectiveDueDate(r, today);
  const daysLeft = due ? engine.diffDays(due, today) : null;
  const isGeneral = r.type === 'general';
  let dueMode = 'fixed';
  let dueCycle = null;
  let weekendPolicy = 'inherit';
  let pointPolicy = 'none';
  let holidayPolicy = r.holidayPolicy || 'inherit';
  let adjustedDueDate = null;
  let dueAdjustment = null;
  // 记录 #9：提醒点晚于避让后到期日的告警（仅常规提醒）
  let warnings = [];
  // 批次 C17：该提醒涉及「节假日未录入 / 未确认」的年份（升序数字数组，无缺失为 []；仅常规提醒统计）
  let missingHolidayYears = [];
  if (isGeneral) {
    dueMode = r.dueMode === 'cycle' && engine.isValidDueCycle(r.dueCycle) ? 'cycle' : 'fixed';
    dueCycle = dueMode === 'cycle' ? r.dueCycle : null;
    weekendPolicy = engine.WEEKEND_POLICIES.includes(r.weekendPolicy) ? r.weekendPolicy : 'inherit';
    holidayPolicy = engine.HOLIDAY_POLICIES.includes(r.holidayPolicy) ? r.holidayPolicy : 'inherit';
    pointPolicy = r.pointPolicy === 'advance' ? 'advance' : 'none';
    const g = generalDueAdjustment(r, due, index, settings);
    adjustedDueDate = g.adjustedDueDate;
    dueAdjustment = g.dueAdjustment;
    try {
      warnings = engine.rulePointWarnings(r, { today, holidayIndex: index, settings });
    } catch {
      warnings = [];
    }
    // 批次 C17：只用引擎已有的避让结果，不新造一套避让算法：
    //   ① 到期日避让回溯撞上未确认年份（dueAdjustment.missingYear）
    //   ② 待发送实例上的 missingHolidayYear（提醒点避让/回溯撞上未确认年份）
    //   ③ buildState 传入的全部实例（含已发送/已过期实例），补 ② 只覆盖 pending 的缺口
    if (!r.longTerm) {
      const years = new Set();
      const addYear = (y) => {
        const n = Math.trunc(Number(y));
        if (Number.isInteger(n) && n >= 2000 && n <= 2200) years.add(n);
      };
      if (dueAdjustment && dueAdjustment.missingYear) addYear(dueAdjustment.missingYear);
      for (const it of nextInstances || []) if (it && it.missingHolidayYear) addYear(it.missingHolidayYear);
      for (const inst of allInstances || []) {
        if (inst && inst.kind === 'reminder' && inst.reminderId === r.id && inst.missingHolidayYear) {
          addYear(inst.missingHolidayYear);
        }
      }
      missingHolidayYears = Array.from(years).sort((a, b) => a - b);
    }
  }
  let dataSource = null;
  if (isGeneral && r.dataSource) {
    const ds = engine.normalizeDataSource(r.dataSource);
    if (ds) {
      dataSource = {
        type: 'file',
        path: ds.path,
        sheet: ds.sheet,
        jsonPath: ds.jsonPath,
        startRow: Number.isInteger(Number(r.dataStartRow)) && Number(r.dataStartRow) >= 1 ? Number(r.dataStartRow) : ds.startRow || 1,
      };
    }
  }
  let dataFile = null;
  if (isGeneral && r.dataFile && typeof r.dataFile === 'object') {
    const df = r.dataFile;
    dataFile = {
      id: df.id,
      name: df.name,
      ext: df.ext,
      size: df.size,
      sheet: df.sheet ?? null,
      sheetNames: Array.isArray(df.sheetNames) ? df.sheetNames : [],
      columns: Array.isArray(df.columns) ? df.columns : [],
      rowCount: Number(df.rowCount) || 0,
      uploadedAt: df.uploadedAt || '',
    };
  }
  return {
    id: r.id,
    type: r.type,
    name: r.name,
    category: r.category || '未分类',
    note: r.note || '',
    dataFile,
    dataSource,
    dataStartRow: isGeneral ? Number(r.dataStartRow) || 1 : 1,
    dataRowAnchor: isGeneral ? r.dataRowAnchor || '' : '',
    dataStartRowClamped: isGeneral ? !!r.dataStartRowClamped : false,
    expiryDate: r.expiryDate || '',
    longTerm: !!r.longTerm,
    repeatYearly: !!r.repeatYearly,
    holidayPolicy: holidayPolicy || 'inherit',
    dueMode,
    dueCycle,
    weekendPolicy,
    pointPolicy,
    rules: r.rules || [],
    cadence:
      r.type === 'health' && r.cadence && typeof r.cadence === 'object'
        ? { ...r.cadence, time: engine.isValidTime(r.cadence.time) ? r.cadence.time : '09:00' }
        : null,
    quota: r.type === 'health' && r.quota && typeof r.quota === 'object' ? r.quota : null,
    completion: r.type === 'health' && r.completion && typeof r.completion === 'object' ? r.completion : null,
    // 记录 #6：逐条参与每周汇总开关（老数据缺字段 → included:true）
    weeklySummary: r.type === 'health' ? { included: r.weeklySummary?.included !== false } : null,
    countdown: r.countdown && typeof r.countdown === 'object' ? r.countdown : null,
    photos: (r.photos || []).map((p) => ({
      id: p.id,
      name: p.name,
      mime: p.mime,
      size: p.size,
      label: p.label,
      addedAt: p.addedAt,
    })),
    status: r.status || 'active',
    hasIdNumber: !!r.idNumberEnc,
    createdAt: r.createdAt || '',
    updatedAt: r.updatedAt || '',
    dueDate: due,
    adjustedDueDate,
    dueAdjustment,
    warnings: Array.isArray(warnings) ? warnings : [],
    // 批次 C17：涉及的「节假日未录入/未确认」年份（升序；无缺失为 []）
    missingHolidayYears,
    daysLeft,
    expired: due ? daysLeft < 0 && !r.repeatYearly && dueMode !== 'cycle' : false,
    nextInstances: nextInstances || [],
  };
}

// ---------- 可选访问令牌（环境变量 WANNENG_API_TOKEN） ----------
// 设了它就要求 /api/* 与 /mcp/* 带 `Authorization: Bearer <token>`
// 或带 wn_token cookie（浏览器 UI 用 /dashboard?token=<token> 换 cookie，见 handle()）。
// 没设则保持原行为（只靠 127.0.0.1 绑定）。
const API_TOKEN = String(process.env.WANNENG_API_TOKEN || '').trim();
function tokenAuthorized(req) {
  if (!API_TOKEN) return true;
  const h = String(req.headers['authorization'] || '').trim();
  if (h === `Bearer ${API_TOKEN}`) return true;
  const cookies = String(req.headers['cookie'] || '');
  return cookies.split(';').some((c) => c.trim() === `wn_token=${API_TOKEN}`);
}

// ---------- 托管 MCP（Streamable HTTP，无状态 JSON-RPC 2.0） ----------
const MCP_PATH = '/mcp/wanneng-reminder';
const MCP_SERVER_NAME = 'wanneng-reminder';
const MCP_SERVER_VERSION = '1.1.0';

// 批次 C34：MCP 语言规则（对 22 个工具描述统一追加 + initialize instructions 返回）
const MCP_LANGUAGE_RULE =
  '\n\n[Language rule] Reply to the user in the language of their latest message (if the user explicitly asks for a language, use that one). System-generated text in this tool\'s output follows the reply language; when it cannot be determined, fall back to English. User-entered data (reminder names, notes, photo labels/names, custom holidays, custom categories, etc.) is stored and returned verbatim — keep it in its original language and never translate it. Built-in labels and enum display names (e.g. default categories, reminder types) are shown in the reply language while stored values stay unchanged. uiLang only controls the Web UI language and the batch-template language (create_reminders_batch); it never decides the reply language.';
const MCP_INSTRUCTIONS = [
  'Language rules:',
  '1. Reply in the language of the user\'s latest message. If the user explicitly asks for a language, follow the user\'s choice.',
  '2. System-generated text (reminder body drafts, replyHint, warnings, error messages, built-in labels such as default categories) follows the reply language; when the reply language cannot be determined, fall back to English.',
  '3. User-entered data (reminder names, notes, photo names/labels, custom holidays, custom categories, etc.) is stored and returned verbatim: keep it in its original language and never translate or rewrite it.',
  '4. Built-in enum display names (default categories, reminder types, etc.) are rendered in the reply language while their stored values stay unchanged.',
  '5. uiLang (settings.uiLang, default "en") only decides the Web UI language and the language of the batch-creation templates used by create_reminders_batch. It does NOT decide the language of your reply or of MCP tool output.',
].join('\n');

const MCP_RULE_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    daysBefore: { type: 'integer', minimum: 0, maximum: 3650, description: '提前天数（0 表示到期当天），0–3650' },
    time: { type: 'string', description: '发送时刻，HH:mm（如 09:00）' },
    repeat: {
      type: 'string',
      enum: ['once', 'daily', 'interval'],
      description: '重复方式：once=仅一次（默认），daily=每天，interval=按间隔天数',
    },
    intervalDays: { type: 'integer', minimum: 1, maximum: 365, description: 'repeat=interval 时的间隔天数（1–365）' },
    enabled: { type: 'boolean', description: '是否启用该条规则，默认 true' },
  },
  required: ['daysBefore', 'time'],
};

const MCP_REMINDER_PROPERTIES = {
  type: {
    type: 'string',
    enum: ['general', 'document', 'health', 'countdown'],
    description:
      '提醒类型：general=常规事项，document=证件，health=健康习惯（喝水/站立/跑步等），countdown=倒计时冲刺（到期前反复提醒并询问完成）',
  },
  name: { type: 'string', description: '提醒名称（必填，最多 80 字）' },
  category: { type: 'string', description: '分类名称，可省略（默认「未分类」）' },
  note: {
    type: 'string',
    description:
      '备注模板（最多 1000 字）。两套语法：①[列名] —— 取数据表格当前行的单元格值（花括号外只做文本替换）；②{算式} —— 做四则运算并输出结果，可用 + - * / ( ) 与函数 四舍五入/向上取整/向下取整，算式内也能写 [列名]。例：「[year]年，你的社保净支出为 {[pension] + [medical] - [subsidy]} 元。」渲染成「2026年，你的社保净支出为 1509 元。」。注意：算式必须用花括号包住，裸写 [a] + [b] 不会计算。只有配合数据表格的常规提醒才会渲染这些占位符。',
  },
  expiryDate: { type: 'string', description: '到期日，YYYY-MM-DD；非长期、非周期提醒必填' },
  longTerm: { type: 'boolean', description: '是否长期有效（无到期日），默认 false' },
  repeatYearly: { type: 'boolean', description: '是否每年重复，默认 false' },
  dueMode: { type: 'string', enum: ['fixed', 'cycle'], description: '常规提醒到期方式：fixed=固定到期日（默认），cycle=周期规则' },
  dueCycle: {
    type: 'object',
    description: '周期规则（仅常规提醒且 dueMode=cycle 时有效）',
    properties: {
      mode: { type: 'string', enum: ['weekday', 'day'], description: 'weekday=周期内第几个星期几，day=周期内第几天' },
      unit: { type: 'string', enum: ['week', 'month', 'quarter', 'halfYear', 'year'], description: '周期单位' },
      monthInPeriod: { type: 'integer', description: '周期内第几个月（quarter 1–3 / halfYear 1–6 / year 1–12）' },
      nth: { type: 'integer', description: '第几个星期几（1–5，week 单位不用）' },
      weekday: { type: 'integer', description: '星期几（0=周日 … 6=周六）' },
      fallback: { type: 'string', enum: ['prev', 'nextFirst'], description: '当期没有该星期几时：prev=取上一个，nextFirst=取下一个' },
      day: { type: 'integer', description: 'mode=day 时周期内第几天（从 1 起）' },
    },
    required: ['mode', 'unit'],
  },
  weekendPolicy: {
    type: 'string',
    enum: ['inherit', 'none', 'advance', 'delay'],
    description: '周末避让策略（仅常规提醒）：inherit=跟随全局设置（默认），none=不避让，advance=提前，delay=顺延',
  },
  holidayPolicy: {
    type: 'string',
    enum: ['inherit', 'none', 'advance', 'delay', 'advanceWeekday', 'delayWeekday'],
    description: '法定节假日避让策略，默认 inherit 跟随全局设置',
  },
  pointPolicy: { type: 'string', enum: ['none', 'advance'], description: '到期当天提醒是否提前（仅常规提醒），默认 none' },
  dataStartRow: { type: 'integer', minimum: 1, description: '常规提醒数据表格起始行（从 1 起），默认 1' },
  idNumber: { type: 'string', description: '证件号（仅 type=document 时可选，保存时加密）' },
  rules: {
    type: 'array',
    description:
      '提前提醒规则列表（1–16 条）；每项必填 daysBefore（提前天数）与 time（发送时刻 HH:mm）。general/document 必填；health 不需要；countdown 省略时会按 countdown.leadDays/freq 自动生成一条',
    items: MCP_RULE_ITEM_SCHEMA,
  },
  cadence: {
    type: 'object',
    description:
      '健康提醒的提醒节奏（type=health 必填）。mode=interval：在 startTime–endTime 时段内每 everyMinutes 分钟提醒一次（受 weekDays 限定，time 不用）；mode=weeklyQuota：在 weekDays 指定的每一天的 time 时刻各提醒一次（一周共 weekDays.length 次，其中 quota.target 次算达标；quota.target 不能大于 weekDays.length）。例：{ mode: "interval", everyMinutes: 60, startTime: "09:00", endTime: "21:00", weekDays: [1, 2, 3, 4, 5] } 或 { mode: "weeklyQuota", weekDays: [1, 4], time: "20:00" }',
    properties: {
      mode: { type: 'string', enum: ['interval', 'weeklyQuota'], description: '节奏模式，必填' },
      everyMinutes: { type: 'integer', minimum: 1, maximum: 1440, description: 'mode=interval 时间隔分钟数（如 60=每小时一次），默认 60' },
      startTime: { type: 'string', description: 'mode=interval 提醒时段开始 HH:mm，默认 09:00' },
      endTime: { type: 'string', description: 'mode=interval 提醒时段结束 HH:mm，默认 21:00' },
      time: { type: 'string', description: 'mode=weeklyQuota 时每个可用日的提醒时刻 HH:mm，默认 09:00' },
      weekDays: {
        type: 'array',
        items: { type: 'integer' },
        description:
          '周几提醒（0=周日…6=周六），默认全周；两种模式都生效（interval 限定哪些天跑时段，weeklyQuota 指定在哪些天各提醒一次），空/缺省 = 全周',
      },
    },
    required: ['mode'],
  },
  quota: {
    type: 'object',
    description: '健康提醒的配额：一个周期内要完成几次。例：{ period: "day", target: 8 } 或 { period: "week", target: 2, requireDistinctDays: true }',
    properties: {
      period: { type: 'string', enum: ['day', 'week'], description: '统计周期，默认 day' },
      target: { type: 'integer', minimum: 1, maximum: 99, description: '本周期目标次数，默认 1' },
      requireDistinctDays: { type: 'boolean', description: '是否要求完成落在不同自然日，默认 true' },
    },
  },
  completion: {
    type: 'object',
    description: '健康提醒的完成判定：single=打卡一次即完成本轮；count=累计打卡满 targetCount 次才算完成',
    properties: {
      mode: { type: 'string', enum: ['single', 'count'], description: '完成判定方式，默认 single' },
      targetCount: { type: 'integer', minimum: 1, maximum: 99, description: 'mode=count 时需累计的次数，默认 1' },
    },
  },
  weeklySummary: {
    type: 'object',
    description: '健康提醒是否参与每周汇总（仅 type=health 有效）',
    properties: { included: { type: 'boolean', description: '是否参与每周日的一周执行情况汇总，默认 true' } },
  },
  countdown: {
    type: 'object',
    description:
      '倒计时提醒的配置（type=countdown）。leadDays 是提前多少天开始提醒，freq 控制多久提醒一次，askAtDue 控制到期当天是否询问完成。例：{ leadDays: 30, freq: { mode: "interval", everyDays: 2 }, askAtDue: true }',
    properties: {
      leadDays: { type: 'integer', minimum: 0, maximum: 3650, description: '提前多少天开始提醒，默认 30' },
      freq: {
        type: 'object',
        description: '提醒频率',
        properties: {
          mode: { type: 'string', enum: ['once', 'daily', 'interval'], description: 'once=仅一次；daily=每天；interval=每 everyDays 天' },
          everyDays: { type: 'integer', minimum: 1, maximum: 365, description: 'mode=interval 时的间隔天数，默认 2' },
        },
      },
      askAtDue: { type: 'boolean', description: '到期当天是否询问完成情况，默认 true' },
      confirmWindowHours: { type: 'integer', minimum: 1, maximum: 168, description: '到期后多少小时内回复有效（超时视为未完成），默认 24' },
      tone: { type: 'string', description: '话术风格，默认 auto（按剩余天数自动分档）' },
    },
  },
};

// 静态工具定义：tools/list 只返回本数组，不在此读取任何业务数据
const MCP_TOOL_DEFINITIONS = [
  {
    name: 'list_reminders',
    description:
      '列出「万能提醒」中的提醒事项摘要（id、类型、名称、分类、状态、到期日、规则、下次提醒实例等），默认只返回未归档（active）提醒。用户想查看有哪些提醒、按关键词查找提醒或需要确认提醒 id 时用本工具；查看单条完整详情请用 get_reminder。提醒若为长期有效（无到期日），其提醒规则不生效，rules 字段仍会原样返回，解读时不要按它排期。每条提醒带 warning 与 warnings：warning=true 表示存在「提醒点晚于避让后的到期日」等问题（此时 warningText 为简短说明，warnings 为完整告警），请向用户提示并建议把提醒点也改为提前避让或调小提前天数。每条提醒还带 missingHolidayYears（升序年份数组）与 holidayMissing：holidayMissing=true 表示该提醒的到期日或提醒点避让落在这些「节假日尚未录入或未确认」的年份上；发现 holidayMissing=true 时，请按 create_reminder 描述的节假日引导，先用 get_holidays 确认现状，再先主动询问用户居住地（居住的国家/地区；若用户已说明则不必重复问），然后询问是否要联网搜索该国家/地区官方公布的该年节假日安排（中国大陆为国务院办公厅公布的官方公告）并用 import_holidays 录入（用户同意后再做，不要猜测填写）。',
    inputSchema: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['general', 'document', 'health', 'countdown'],
          description: '按类型筛选：general=常规事项，document=证件，health=健康习惯，countdown=倒计时冲刺；不传则不限',
        },
        status: {
          type: 'string',
          enum: ['active', 'archived', 'all'],
          description: '按状态筛选：active=未归档（默认），archived=已归档，all=全部',
        },
        query: { type: 'string', description: '关键词，对名称/分类/备注做不区分大小写子串匹配；不传则不过滤' },
      },
      required: [],
    },
  },
  {
    name: 'get_reminder',
    description:
      '获取单条提醒的完整信息（备注模板 note、提前提醒规则 rules、数据表格元数据 dataFile、照片元数据 photos、下次提醒实例 nextInstances、告警 warnings 等，不含照片二进制）。需要查看某条提醒详情或修改前确认字段时用；修改请用 update_reminder。返回的 warnings 若非空（例如提醒点晚于避让后的到期日），请向用户说明并给出调整建议。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '提醒 id（可从 list_reminders 获取）' } },
      required: ['id'],
    },
  },
  {
    name: 'create_reminder',
    description:
      '在「万能提醒」中新建一条提醒并保存到本地。type：general=常规事项，document=证件，health=健康习惯（喝水、站立、跑步等），countdown=倒计时冲刺。必填 name。general/document/countdown 需要至少一条 rules（每项含 daysBefore 提前天数与 time 发送时刻 HH:mm；countdown 未传 rules 时会按 countdown.leadDays/freq 自动生成）；非长期、非周期提醒还必须提供 expiryDate（YYYY-MM-DD）。health 不需要 expiryDate 与 rules，但必须提供 cadence（提醒节奏：interval=时段内每 everyMinutes 分钟一次，weeklyQuota=在 weekDays 每天 time 时刻各一次），可按需提供 quota（周期配额，weeklyQuota 时 target 不能超过 weekDays 天数）与 completion（完成判定）；health 提醒可用 weeklySummary.included 控制是否参与每周汇总（默认 true）。常规提醒可设置周末/节假日避让策略与周期规则 dueMode=cycle；数据表格用 set_reminder_data_file（导入快照）或 set_reminder_data_source（按本机文件路径实时读取），照片用 attach_reminder_photo。note 备注模板支持两套语法：[列名] 取数据表格当前行值、{算式} 做四则运算（算式必须用花括号包住，例 {[pension] + [medical] - [subsidy]} → 1509）。返回 { ok, id, reminder, warnings }。若返回的 warnings 非空（例如提醒点晚于避让后的到期日），请向用户转达并给出调整建议（把提醒点也改为提前避让，或调小提前天数）。另外：若本提醒的到期日或避让回溯落在某一年、而该年节假日尚未录入或未确认（可先用 get_holidays 查看；返回的 reminder.missingHolidayYears 非空也说明如此），请先主动询问用户居住地（居住的国家/地区；若用户已说明则不必重复问），再询问是否要联网搜索该国家/地区官方公布的该年节假日安排（中国大陆为国务院办公厅公布的官方公告）并用 import_holidays 录入；用户同意后再检索并录入，不要猜测填写。',
    inputSchema: {
      type: 'object',
      properties: MCP_REMINDER_PROPERTIES,
      required: ['name'],
    },
  },
  {
    name: 'update_reminder',
    description:
      '修改「万能提醒」中的已有提醒，只更新传入的字段，未传字段保持原值（提醒类型不可更改）。必填 id（可从 list_reminders 获取）。rules 如传入则整体替换（至少 1 条）；health 可更新 cadence/quota/completion（weeklyQuota 时 quota.target 不能超过 weekDays 天数，否则报错），health 可用 weeklySummary.included 控制是否参与每周汇总（传 { included: false } 即不参与），countdown 可更新 countdown；证件号 idNumber 仅 document 提醒有效，传入空字符串可清除。note 备注模板支持两套语法：[列名] 取数据表格当前行值、{算式} 做四则运算（算式必须用花括号包住，例 {[pension] + [medical] - [subsidy]} → 1509）。返回 { ok, id, reminder, warnings }。若返回的 warnings 非空（例如提醒点晚于避让后的到期日），请向用户转达并给出调整建议（把提醒点也改为提前避让，或调小提前天数）。另外：若修改后的到期日或避让回溯落在某一年、而该年节假日尚未录入或未确认（可先用 get_holidays 查看；返回的 reminder.missingHolidayYears 非空也说明如此），请先主动询问用户居住地（居住的国家/地区；若用户已说明则不必重复问），再询问是否要联网搜索该国家/地区官方公布的该年节假日安排（中国大陆为国务院办公厅公布的官方公告）并用 import_holidays 录入；用户同意后再检索并录入，不要猜测填写。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '要修改的提醒 id' }, ...MCP_REMINDER_PROPERTIES },
      required: ['id'],
    },
  },
  {
    name: 'preview_note',
    description:
      '预览某条提醒渲染出的备注内容（noteText）：常规提醒配置了数据表格时，按起始行/周期偏移取对应行并用 [列名] 占位符渲染，同时返回 dueDate、row（取表格第几行）与 total（表格总行数）；未配置数据表格或证件提醒返回备注模板原文。可选 dueDate 指定要预览的到期日（用于预览周期提醒未来第 2/3 次到期对应的备注），不传则按当前到期日。备注里的 {算式} 会直接算出结果返回（如 {[pension] + [medical] - [subsidy]} → 1509）；若该提醒设了「按路径实时读取」的数据源，预览读的是当前磁盘上的文件，读取失败会在 noteText 开头提示并回退到导入时的快照。只读预览，不会发送提醒或改动数据。',
    inputSchema: {
      type: 'object',
      properties: {
        reminderId: { type: 'string', description: '提醒 id（可从 list_reminders 获取）' },
        dueDate: {
          type: 'string',
          description: '可选：要预览的到期日，YYYY-MM-DD。周期型提醒可传未来某一次到期（如 2027-02-05）查看那一期对应的备注；不传则用当前到期日。',
        },
      },
      required: ['reminderId'],
    },
  },
  {
    name: 'list_reminder_photos',
    description:
      '列出某条提醒已保存的照片元数据（id、名称、标签、MIME 类型、大小、添加时间），不返回图片内容。要查看图片本身请用 get_reminder_photo。',
    inputSchema: {
      type: 'object',
      properties: { reminderId: { type: 'string', description: '提醒 id（可从 list_reminders 获取）' } },
      required: ['reminderId'],
    },
  },
  {
    name: 'get_reminder_photo',
    description:
      '读取某条提醒的一张已上传照片。需要提供 reminderId 与 photoId（photoId 可先用 list_reminder_photos 获取）。默认以图片内容（image）返回；若对话界面未渲染图片，请改用 exportToFile: true 取得本机文件路径，再以文件形式交付。注意：导出的是明文证件照，用完请删除该文件与相关对话；照片上可能含证件号、姓名、出生日期等敏感信息，不要把图上的字段值转述成文字，只描述证件类型与提醒相关的信息。',
    inputSchema: {
      type: 'object',
      properties: {
        reminderId: { type: 'string', description: '提醒 id' },
        photoId: { type: 'string', description: '照片 id（可从 list_reminder_photos 获取）' },
        exportToFile: {
          type: 'boolean',
          description:
            '是否把原图解密导出为本机文件。传 true 时返回 JSON（含 filePath）而不返回图片内容；不传或 false 时保持原行为（直接返回图片内容）。',
        },
      },
      required: ['reminderId', 'photoId'],
    },
  },
  {
    name: 'set_reminder_data_file',
    description:
      '把本机上的数据文件（xlsx / csv / json，≤5MB）导入到某条常规提醒作为数据表格，并加密保存到本地。仅接受用户明确指定的本机绝对路径 filePath；xlsx 可通过 sheet 指定工作表名（不传则用默认工作表）。导入后会按表格行数重算起始行并刷新行锚点。证件提醒不支持数据表格。',
    inputSchema: {
      type: 'object',
      properties: {
        reminderId: { type: 'string', description: '常规提醒的 id（可从 list_reminders 获取）' },
        filePath: { type: 'string', description: '本机数据文件的绝对路径（.xlsx / .csv / .json，≤5MB）' },
        sheet: { type: 'string', description: '可选：xlsx 的工作表名称（不传用默认工作表）' },
      },
      required: ['reminderId', 'filePath'],
    },
  },
  {
    name: 'set_reminder_data_source',
    description:
      '把某条常规提醒的数据表格改为「按本机文件路径实时读取」：备注渲染时直接读这个文件，用户之后改了源文件，备注会跟着更新，不用再导入。仅接受用户明确指定的本机绝对路径；xlsx 可用 sheet 指定工作表；嵌套 JSON 可用 jsonPath 指定数组（如 base.annual），顶层数组不传；startRow 指定表格第几行对应首个到期日（不传沿用当前起始行）。会同时保存一份导入快照作为读取失败时的回退。清除实时读取传 clear=true（或 path 传空字符串）—— 只解除链接，已导入的快照仍然保留。仅常规提醒支持数据表格。',
    inputSchema: {
      type: 'object',
      properties: {
        reminderId: { type: 'string', description: '常规提醒的 id（可从 list_reminders 获取）' },
        path: {
          type: 'string',
          description: '本机数据文件的绝对路径（.xlsx / .csv / .json，≤5MB）；解除链接时传空字符串',
        },
        sheet: { type: 'string', description: '可选：xlsx 的工作表名称（不传用默认工作表）' },
        jsonPath: {
          type: 'string',
          description: '可选：JSON 里的数组路径，点号分隔（如 base.annual）；顶层数组不传',
        },
        startRow: {
          type: 'integer',
          minimum: 1,
          description: '可选：表格第几行对应首个到期日，默认沿用当前起始行',
        },
        clear: { type: 'boolean', description: '是否解除实时读取（true 时忽略 path，只清链接保留快照）' },
      },
      required: ['reminderId'],
    },
  },
  {
    name: 'list_due_reminders',
    description:
      '取当前到点、且在本通道尚未发送的提醒，返回可直接发送的成稿正文 body 与回复约定 replyHint。agent 按语言规则用回复语言转述给用户：body 里的系统生成文案已按英文兜底，可按用户语言翻译；提醒名、备注、照片名等用户录入的内容必须保持原文，不要翻译；不要凭空增删或改写事实内容。取到的每一项在送达后必须调用 ack_delivery 确认。body 里的备注已按提醒的数据表格渲染（[列名] 占位符与 {算式} 都已算好；设了「按路径实时读取」的提醒读的是当前磁盘文件，读取失败会带提示并回退快照）。includeHealth=false 时不返回单条健康提醒到点项；每周日的「本周健康执行情况汇总」是全局汇总，不受 includeHealth 影响。到点的常规提醒若提醒点晚于避让后的到期日，该项会带 warning: true 与 warnings（结构化告警，不写入正文 body），送达时请一并向用户提示。',
    inputSchema: {
      type: 'object',
      properties: {
        channel: { type: 'string', description: '通道标识，默认 agent；用于按通道隔离去重' },
        includeHealth: { type: 'boolean', description: '是否包含健康提醒，默认 true' },
      },
      required: [],
    },
  },
  {
    name: 'ack_delivery',
    description: '确认某条提醒已成功送达用户。送达失败时不要调用，便于下次重试。',
    inputSchema: {
      type: 'object',
      properties: { key: { type: 'string', description: 'list_due_reminders 返回的 key' } },
      required: ['key'],
    },
  },
  {
    name: 'check_in',
    description:
      '为某个健康提醒记录一次打卡。当用户表示完成了某个健康行为（喝水、跑步、站立、快走等）时调用。进度按该提醒自己的配额口径统计：quota.period=day 时是「今日 x/y」，quota.period=week 时是「本周 x/y」；streak 是连续达标自然日。返回的 praiseText 是表扬文案，请把它原样转述给用户。注意 progress.week.target 在配额周期为 day 时是「日目标 × 7」的换算值，不是配置值。撤销打卡：当用户说记错了、要撤销打卡时，传 undo:true 撤销该健康提醒最近一条打卡（或传 checkinId 撤销指定的那一条记录），撤销模式不新增打卡，返回撤销结果与更新后的进度，此时 praiseText 是「已撤销…」文案，请原样转述。',
    inputSchema: {
      type: 'object',
      properties: {
        healthId: { type: 'string', description: '健康提醒 id（可从 list_reminders 或 list_due_reminders 获取）' },
        count: { type: 'integer', minimum: 1, description: '本次计入的次数，默认 1' },
        note: { type: 'string', description: '备注' },
        undo: {
          type: 'boolean',
          description: 'true 表示撤销打卡而不新增：撤销该健康提醒最近一条打卡记录（按打卡时间最近）。传了 undo:true 时忽略 count 与 note。',
        },
        checkinId: {
          type: 'string',
          description: '可选：撤销指定的那条打卡记录（check_in 返回的 checkin.id）；仅对该 healthId 对应的记录有效。',
        },
      },
      required: ['healthId'],
    },
  },
  {
    name: 'complete_reminder',
    description:
      '确认某条提醒是否完成。当用户回复某条提醒的完成状态（已完成 / 未完成）时调用。state 为 missed 时该提醒会进入未完成队列。',
    inputSchema: {
      type: 'object',
      properties: {
        reminderId: { type: 'string', description: '提醒 id' },
        done: { type: 'boolean', description: 'true=已完成，false=未完成' },
        note: { type: 'string', description: '备注' },
      },
      required: ['reminderId', 'done'],
    },
  },
  {
    name: 'get_health_progress',
    description:
      '查询健康提醒的目标进度（完成次数 / 目标次数 / 完成百分比 / 连续达标天数）。口径：目标次数取该提醒的配额 quota.target；统计周期取 quota.period（day=按今日统计、week=按本周统计），period 参数可覆盖，不传则按该提醒自己的配额周期。streak 是连续达标自然日。周期为 day 时返回的 week.target 是「日目标 × 7」的换算值，不是配置值。',
    inputSchema: {
      type: 'object',
      properties: {
        healthId: { type: 'string', description: '健康提醒 id；不传则返回全部' },
        period: { type: 'string', enum: ['day', 'week'], description: '统计周期，默认 day' },
      },
      required: [],
    },
  },
  {
    name: 'list_incomplete',
    description: '列出未完成的提醒（确认未完成或超时未确认的倒计时提醒）。',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'attach_reminder_photo',
    description:
      '给某条提醒添加一张照片（证件正反面等）。图片会被加密后保存在本机。当用户发来证件照片并要求建立到期提醒时，先 create_reminder 建好提醒，再用本工具附上照片。上传方式二选一，优先用 filePath：① filePath＝本机图片文件的绝对路径，服务端直接读取文件（很快，且不占用模型上下文，推荐）；② dataBase64＋mime＝图片内容的 base64 文本，仅当拿不到本机文件路径时使用（base64 文本很长，生成慢且占上下文）。若对话里用户的图片附件已带有本机文件路径（本地附件消息会给出该文件路径），请直接把这个路径传给 filePath（服务端会自己读取文件，不要先转成 base64）；不需要让用户手动再输路径。只有当拿不到可读的本机路径（例如云端/远程 IM 通道只传图内容、或图片不在插件服务的电脑上）时，才用 dataBase64 + mime。两者都传时以 filePath 为准，此时 mime 可省略（按扩展名 .jpg/.jpeg/.png/.webp/.gif/.bmp 推断）；若同时传了 mime 也会校验必须是允许的图片类型。单张照片不超过 8 MB，每条提醒最多 12 张照片，label 默认其他。不传 name 时：filePath 自动取干净的附件名（去掉附件路径里的随机前缀，普通长文件名会截短），base64 用「照片」。',
    inputSchema: {
      type: 'object',
      properties: {
        reminderId: { type: 'string', description: '提醒 id（create_reminder 返回的 id）' },
        filePath: {
          type: 'string',
          description:
            '本机图片文件的绝对路径（如 C:\\Users\\...\\身份证正面.jpg）。推荐优先使用：服务端直接读取文件，比 dataBase64 快得多且不占用模型上下文。对话里用户发来的图片附件如已给出本机路径，直接填这里即可，不需要用户手动输入',
        },
        dataBase64: {
          type: 'string',
          description:
            '图片内容的 base64（可带 data:image/png;base64, 前缀）。仅在拿不到本机文件路径时使用；与 filePath 同时提供时以 filePath 为准',
        },
        mime: {
          type: 'string',
          enum: ALLOWED_MIME,
          description: '图片 MIME 类型；传 filePath 时可省略（按扩展名推断）',
        },
        label: { type: 'string', enum: PHOTO_LABELS, description: '照片标签，默认其他' },
        name: {
          type: 'string',
          description:
            '照片文件名；不传时：filePath 自动取干净的附件名（会去掉本机附件路径里的随机前缀，如 …-asset_20261231-152035-854_xxxx_xxxx-image-1.png → image-1.png；普通长文件名会截短），base64 用「照片」',
        },
      },
      required: ['reminderId'],
    },
  },
  {
    name: 'create_reminders_batch',
    description:
      '批量创建多条提醒。items 里每一项的参数与 create_reminder 相同。单条失败不影响其他条目，失败原因在 failed 里逐条返回。适合从表格解析出多条提醒后一次性建好。\n\n【先问用户要哪一类】用户提出批量建立提醒时，先主动询问要批量建哪一类：①常规/证件提醒 ②健康提醒 ③倒计时提醒；再让用户填写对应模板：常规/证件用中文模板「Add-Reminder-Template-zh-CN.xlsx」（工作区 doc 目录原文件名「新增提醒模板.xlsx」），健康用「Add-Health-Reminder-Template-zh-CN.xlsx」（原名「新增健康提醒模板.xlsx」），倒计时用「Add-Countdown-Reminder-Template-zh-CN.xlsx」（原名「新增倒计时提醒模板.xlsx」）；英文模板为「Add-Reminder-Template.xlsx」等（原名「Add Reminder Template.xlsx」等）。模板随插件放在 miniapp/templates 目录下（插件内文件名只用字母数字点横线，以保持插件包可移植），工作区 doc 目录也有一份原名文件。用户填完回传后，按下面的字段映射转成 items 调用本工具。\n\n【按界面语言选模板】先看用户界面语言：可调用 get_ui_launch_info，返回的 uiLang 为 \'en\' 即英文界面、\'zh\' 即中文界面（不确定时先问用户想要中文还是英文模板）。**英文界面用英文模板**：常规/证件用「Add-Reminder-Template.xlsx」（工作区 doc 目录原名「Add Reminder Template.xlsx」）、健康用「Add-Health-Reminder-Template.xlsx」（原名「Add Health Reminder Template.xlsx」）、倒计时用「Add-Countdown-Reminder-Template.xlsx」（原名「Add Countdown Reminder Template.xlsx」）；**中文界面用中文模板**：常规/证件「Add-Reminder-Template-zh-CN.xlsx」（原名「新增提醒模板.xlsx」）、健康「Add-Health-Reminder-Template-zh-CN.xlsx」（原名「新增健康提醒模板.xlsx」）、倒计时「Add-Countdown-Reminder-Template-zh-CN.xlsx」（原名「新增倒计时提醒模板.xlsx」）。六个模板随插件放在 miniapp/templates 目录下（插件包路径仅允许字母数字点横线，故用连字符文件名；工作区 doc 目录保留带空格/中文的原名）；英文模板版式与中文模板相同（竖式块：Field / Value / Notes 三列）；英文标签→字段映射见文末【英文模板字段映射】。\n\n【模板通用格式】竖式块：A 列字段名 / B 列值 / C 列说明；一组 = 一条提醒（淡紫/白底交替），空组跳过。新版模板已删除示例组，第一组就是待填数据；若用户给的是旧版模板（第一组是灰色斜体「汽车年检」示例），则跳过示例组；也兼容旧横表 8 列。\n\n【模板 1：常规/证件（新增提醒模板.xlsx，每组 14 行）】\n· 名称→name；类型 证件→document / 常规→general；分类→category（留空用默认分类）\n· 到期日→expiryDate（YYYY-MM-DD；写「长期」→longTerm:true 且 expiryDate 留空）；周期到期（仅常规，如「每月第5个周日」「每年3月第2个周三」「每月15日」）→dueMode:"cycle" + dueCycle{mode:"weekday"|"day",unit:"week"|"month"|"quarter"|"halfYear"|"year",monthInPeriod,nth,weekday(0=周日),day,fallback:"prev"}\n· 每年重复 是/否→repeatYearly；提前提醒天数 逗号分隔（如 90,7,0）→每个数字生成一条 rules[].daysBefore（0=到期当天）；提醒时间→rules[].time（默认 09:00）\n· 重复 一次性→once / 每天→daily / 每N天→interval（N 取「N天定义」或「每N天」里的数字）→rules[].repeat 与 intervalDays\n· 周末避让 继承/不调整/提前/顺延→weekendPolicy inherit/none/advance/delay；节假日避让 同上，另 提前到同星期→advanceWeekday、顺延到同星期→delayWeekday→holidayPolicy；提醒点提前 是→pointPolicy:"advance"，否→"none"；备注→note\n\n【模板 2：健康提醒（新增健康提醒模板.xlsx，每组 15 行；每项 type 固定 "health"）】\n· 名称→name；分类→category；备注→note；不需要 expiryDate 与 rules\n· 节奏模式 时段内多次→cadence.mode:"interval" / 每周固定次数→"weeklyQuota"；间隔分钟→cadence.everyMinutes（默认 60）；开始时刻→cadence.startTime（默认 09:00）；结束时刻→cadence.endTime（默认 21:00）；提醒时刻（每周固定次数用）→cadence.time（默认 09:00）\n· 每周提醒日 逗号分隔数字（0=周日…6=周六，如 1,3,5；留空=每天/全周）→cadence.weekDays 整数数组\n· 配额周期 每天→quota.period:"day" / 每周→"week"；目标次数→quota.target（1–99，默认 1）；要求不同天 是→quota.requireDistinctDays:true / 否→false（默认 true）\n· 完成判定 打卡一次即完成→completion.mode:"single" / 累计满次数完成→"count"；完成次数→completion.targetCount（默认 1）\n· 参与每周汇总 是→weeklySummary.included:true / 否→false（默认 true）\n· 注意：「每周固定次数」模式时 quota.target 不能超过 cadence.weekDays 的天数（留空=7 天），否则会被拒绝\n\n【模板 3：倒计时提醒（新增倒计时提醒模板.xlsx，每组 11 行；每项 type 固定 "countdown"）】\n· 名称→name；分类→category；到期日→expiryDate（YYYY-MM-DD，必填）；备注→note\n· 提前开始提醒天数→countdown.leadDays（0–3650，默认 30）；提醒频率 一次性→countdown.freq.mode:"once" / 每天→"daily" / 每N天→"interval"（默认 interval）；N天定义→countdown.freq.everyDays（1–365，默认 2）\n· 到期当天询问完成 是→countdown.askAtDue:true / 否→false（默认 true）；到期后确认有效小时→countdown.confirmWindowHours（1–168，默认 24）；话术风格→countdown.tone（留空→"auto"）\n· 提醒时间：若填了，除 countdown 外另在 item 里提供 rules:[{daysBefore: 提前开始提醒天数, time: 提醒时间, repeat: 提醒频率对应 once/daily/interval, intervalDays: 每N天时的 N}]；不填则省略 rules，由服务端按 countdown 自动生成（用系统默认时刻，通常 09:00）\n\n批量创建后若涉及节假日尚未录入或未确认的年份，同样请先用 get_holidays 确认现状，再先主动询问用户居住地（居住的国家/地区；若用户已说明则不必重复问），然后询问是否要联网搜索该国家/地区官方公布的该年节假日安排（中国大陆为国务院办公厅公布的官方公告）并用 import_holidays 录入（用户同意后再检索录入，不要猜测填写）。\n\n【英文模板字段映射】英文模板与中文模板版式相同（竖式块：Field / Value / Notes 三列），下拉取值与中文模板一一对应；英文模板里除 Yes/No 之外不出现中文；用户若混填中文值也按中文模板规则识别（下列下拉既接受英文值，也接受中文原值）。\n· 模板 1（Add Reminder Template.xlsx，每组 14 行）：Name→name；Type 下拉 Document→document / General→general；Category→category（留空用默认分类）；Due date→expiryDate（YYYY-MM-DD；写 No expiry 或留空→longTerm:true 且 expiryDate 留空）；Cycle due（仅常规，如 Monthly 5th Sunday、Yearly 2nd Wednesday of March、Monthly on day 15）→dueMode:"cycle" + dueCycle（同中文模板规则）；Repeat yearly 下拉 Yes/No→repeatYearly；Days before 逗号分隔（如 90,7,0）→rules[].daysBefore；Reminder time→rules[].time（默认 09:00）；Repeat 下拉 Once→once / Daily→daily / Every N days→interval（N 取 N days 行的数字）→rules[].repeat 与 intervalDays；Weekend adjustment 下拉 Inherit→inherit / None→none / Advance→advance / Delay→delay→weekendPolicy；Holiday adjustment 下拉 None→none / Advance→advance / Delay→delay / Advance to same weekday→advanceWeekday / Delay to same weekday→delayWeekday→holidayPolicy；Advance reminder point 下拉 Yes→pointPolicy:"advance" / No→"none"；Note→note\n· 模板 2（Add Health Reminder Template.xlsx，每组 15 行；每项 type 固定 "health"）：Name→name；Category→category；Note→note；Cadence mode 下拉 Interval within a time window→cadence.mode:"interval" / Fixed times per week→"weeklyQuota"；Interval minutes→cadence.everyMinutes（默认 60）；Start time→cadence.startTime（默认 09:00）；End time→cadence.endTime（默认 21:00）；Reminder time→cadence.time（默认 09:00，每周固定次数用）；Week days 逗号分隔 0=Sun…6=Sat（如 1,3,5；留空=每天/全周）→cadence.weekDays 整数数组；Quota period 下拉 Day→quota.period:"day" / Week→"week"；Target count→quota.target（1–99，默认 1）；Distinct days 下拉 Yes/No→quota.requireDistinctDays（默认 true）；Completion 下拉 One check-in→completion.mode:"single" / Accumulated count→completion.mode:"count"；Completion count→completion.targetCount（默认 1）；Include in weekly summary 下拉 Yes/No→weeklySummary.included（默认 true）；注意「Fixed times per week」时 quota.target 不能超过 cadence.weekDays 的天数（留空=7 天）\n· 模板 3（Add Countdown Reminder Template.xlsx，每组 11 行；每项 type 固定 "countdown"）：Name→name；Category→category；Due date→expiryDate（YYYY-MM-DD，必填）；Lead days→countdown.leadDays（0–3650，默认 30）；Remind frequency 下拉 Once→"once" / Daily→"daily" / Every N days→"interval"（默认 interval）；N days→countdown.freq.everyDays（1–365，默认 2）；Reminder time（填了则另在 item 里提供 rules，规则同中文模板说明）；Ask on due date 下拉 Yes/No→countdown.askAtDue（默认 true）；Confirm window (hours)→countdown.confirmWindowHours（1–168，默认 24）；Tone→countdown.tone（留空→"auto"）；Note→note',
    inputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          description: '待创建的提醒列表，每项参数同 create_reminder',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['general', 'document', 'health', 'countdown'], description: '提醒类型' },
              name: { type: 'string', description: '提醒名称' },
              category: { type: 'string', description: '分类名称' },
              expiryDate: { type: 'string', description: '到期日 YYYY-MM-DD' },
              longTerm: { type: 'boolean', description: '是否长期有效' },
              repeatYearly: { type: 'boolean', description: '是否每年重复' },
              dueMode: { type: 'string', enum: ['fixed', 'cycle'], description: '常规/倒计时到期方式' },
              dueCycle: { type: 'object', description: '周期规则（dueMode=cycle 时）' },
              weekendPolicy: { type: 'string', description: '周末避让策略' },
              holidayPolicy: { type: 'string', description: '节假日避让策略' },
              pointPolicy: { type: 'string', description: '到期当天提醒是否提前：none/advance' },
              note: {
                type: 'string',
                description:
                  '备注模板（两套语法：[列名] 取数据表格当前行值；{算式} 做四则运算并输出结果，算式必须用花括号包住，例 {[pension] + [medical] - [subsidy]} → 1509）',
              },
              rules: { type: 'array', description: '提前提醒规则列表' },
              cadence: { type: 'object', description: '健康提醒的提醒节奏' },
              quota: { type: 'object', description: '健康提醒的配额' },
              completion: { type: 'object', description: '健康提醒的完成判定' },
              countdown: { type: 'object', description: '倒计时提醒的配置' },
              weeklySummary: { type: 'object', description: '健康提醒是否参与每周汇总（仅 type=health 有效）' },
            },
            required: ['name'],
          },
        },
      },
      required: ['items'],
    },
  },
  {
    name: 'get_holidays',
    description:
      '读取本地已录入的法定节假日与调休上班日（只读，不联网、不修改数据），返回各年份的 country（用户居住的国家/地区）与缺失提示。year 不传则返回所有已录入年份。用于在录入前确认现状：哪年已录入、是否已确认（已确认才参与提醒日期避让）、还缺哪些法定假日（其它国家/地区年份不按中国大陆 7 类法定假日比对）。当用户在创建/修改涉及节假日避让的提醒、或收到年度节假日提醒（请在当年末/次年初确认下一年）时，用它查看当年/下一年是否已录入并确认；若缺失或未确认，可主动询问用户居住地（居住的国家/地区；若用户已说明则不必重复问），再询问是否需要联网搜索该国家/地区官方公布的官方公告（中国大陆为国务院办公厅公布的公告）并代为用 import_holidays 录入（用户同意后再检索录入，不要猜测填写）。',
    inputSchema: {
      type: 'object',
      properties: {
        year: { type: 'integer', description: '年份，如 2026；不传则返回全部年份' },
      },
      required: [],
    },
  },
  {
    name: 'import_holidays',
    description:
      '把某一年的法定节假日放假日期与调休上班日录入本机（整年覆盖，PUT 语义）。先主动询问用户居住地（居住的国家/地区；若用户已说明则不必重复问），再按用户居住的国家/地区联网搜索官方公布的节假日安排：中国大陆为国务院办公厅公布的当年节假日安排官方公告（本工具不联网，需由 agent 先抓取并解析官方公告后再录入），务必逐条核对 7 类法定假日（元旦、春节、清明节、劳动节、端午节、中秋节、国庆节）的放假起止日期与调休上班日；其他国家/地区为当地官方来源公布的法定节假日（以及如有的调休/补班工作日）。录入前请先用 get_holidays 查看该年现状；抓不到官方公告或不确定时不要录入，不要凭猜测填写。confirmed=true 表示已核对官方来源：至少填写 1 条节假日即可确认（节假日名称用户可自定义，中国大陆年份的 7 类法定假日没填齐时不再拒绝，但会在 missingStatutory 里列出缺失名称作为提示）；该年才参与提醒日期的避让。建议只录入当年或下一年。节假日名称由用户自定义；也可提示用户在界面「节假日」页从内置配置库（中国大陆、中国香港、中国台湾、新加坡）一键套用后核对保存。',
    inputSchema: {
      type: 'object',
      properties: {
        year: { type: 'integer', description: '年份，如 2026（建议只录当年或下一年）' },
        country: {
          type: 'string',
          description:
            '用户居住的国家/地区名称（如「中国」「美国」「日本」）。调用前应先主动询问用户居住地（居住的国家/地区；若用户已说明则不必重复问）再检索；不传时保留该年已有国家/地区，旧数据默认按中国大陆处理',
        },
        holidays: {
          type: 'array',
          description:
            '法定节假日：name 为节日名（如 元旦/春节/清明节/劳动节/端午节/中秋节/国庆节），start/end 为 YYYY-MM-DD（可跨多天，如春节 2 月 5 日至 13 日）',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              start: { type: 'string' },
              end: { type: 'string' },
            },
            required: ['name', 'start', 'end'],
          },
        },
        workdays: { type: 'array', items: { type: 'string' }, description: '调休上班日，YYYY-MM-DD' },
        confirmed: {
          type: 'boolean',
          description: '是否已核对官方公告并确认；true 时至少填写 1 条节假日即可（节假日名称可自定义；中国大陆年份 7 类未填齐只在返回结果 missingStatutory 里提示，不阻断）',
        },
        sourceUrl: { type: 'string', description: '官方公告来源链接（建议填，便于日后追溯核对）' },
      },
      required: ['year'],
    },
  },
  {
    name: 'archive_reminder',
    description:
      '把某条提醒归档（归档后不再出现在默认待办列表 list_reminders 与待发送队列 list_due_reminders），或取消归档（archived=false 恢复为 active，可逆）。安全约束：本工具不提供删除提醒的能力，MCP 侧永远不提供删除工具；需要彻底删除提醒时，请引导用户在「万能提醒」界面的提醒详情里自行删除。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '提醒 id（可从 list_reminders 获取）' },
        archived: { type: 'boolean', description: 'true=归档（默认），false=取消归档/恢复' },
      },
      required: ['id'],
    },
  },
  {
    name: 'get_ui_launch_info',
    description:
      '取回打开「万能提醒」界面（UI）所需的连接信息：本机直连与云端 SSH 隧道两套模式各自的可选方案、实际监听端口、本地端口、隧道所需的主机/用户/端口，以及访问令牌该从哪里读取。返回值含 modes[].platforms.windows / macos / linux 的分平台启动命令模板（一行式 command、多行脚本 script 和注意事项 notes），agent 按用户所在系统直接取对应平台模板；顶层 platformSupport 说明 iOS 暂不支持及原因（iPhone 无法起本地 SSH 隧道，且手机上的 127.0.0.1 指向手机自己）。当用户想打开万能提醒界面或要生成一个启动脚本（.bat / .sh）时调用。本工具只读配置、不写任何文件、不启动隧道，只返回信息与步骤，启动脚本由 agent 用本地文件能力根据返回的 modes/platforms/steps 生成；调用前后无任何副作用。返回值含 uiLang（用户界面语言：en 英文界面 / zh 中文界面），用于决定给中文还是英文批量模板：批量创建提醒（create_reminders_batch）先看它，英文界面给英文模板、中文界面给中文模板。令牌不要写死在脚本里：按返回的 tokenSource 在运行时读取环境变量（bat 写 set "T=%WANNENG_API_TOKEN%"、PowerShell 写 $env:WANNENG_API_TOKEN、shell 写 ${WANNENG_API_TOKEN}）。注意：uiLang 只决定 Web 界面语言与批量模板语言，不用于决定 MCP 回答/输出语言（回答语言按用户最近一条消息的语言判断，见工具语言规则）。',
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'set_remote_connection',
    description:
      '写入「万能提醒」的云端连接参数并立即生效（等同设置页「云端连接」卡片的保存）。mode：cloud=云端（需要 SSH 隧道）/ local=本机直连；host=云端主机；user=SSH 用户；sshPort / localPort / remotePort=端口（1–65535，未传沿用当前值）。只更新传入的字段，未传字段保持原值；至少传一个字段。host / user 只保存在本机 remote.json（不写入同步的 settings.json），mode 与端口写入 settings.deployment。若本机环境变量 WANNENG_REMOTE_HOST / WANNENG_REMOTE_USER 已设置，会覆盖 host / user（返回的 envOverride 会说明）。写完可配合 get_ui_launch_info 获取最新打开界面所需信息。返回 { ok, remote:{host,user,sshPort,localPort,remotePort}, deployment:{mode,sshPort,localPort,remotePort}, envOverride:{host,user} }。当用户要求配置云端连接（主机 / SSH 用户 / 端口 / 打开方式）或 agent 需要替用户写入这些参数时调用。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['cloud', 'local'], description: '打开界面方式：cloud=云端（需要 SSH 隧道），local=本机直接打开' },
        host: { type: 'string', description: '云端主机地址（仅保存在本机 remote.json，不写入同步设置）' },
        user: { type: 'string', description: 'SSH 用户名（仅保存在本机 remote.json，不写入同步设置）' },
        sshPort: { type: 'integer', minimum: 1, maximum: 65535, description: 'SSH 端口，默认 22' },
        localPort: { type: 'integer', minimum: 1, maximum: 65535, description: '本机隧道本地端口，默认 8787' },
        remotePort: { type: 'integer', minimum: 1, maximum: 65535, description: '云端服务远端端口，默认 8787' },
      },
      required: [],
    },
  },
];

async function autoBackup(store, logger) {
  try {
    const settings = { ...defaultSettings(), ...(await store.readJson('settings.json', {})) };
    const today = engine.localToday();
    if (!settings.lastBackupAt || String(settings.lastBackupAt).slice(0, 10) !== today) {
      const res = await store.backup();
      settings.lastBackupAt = res.at;
      await store.writeJson('settings.json', settings);
    }
  } catch {
    logger?.warn?.('miniapp.backup.auto_failed');
  }
}

export async function start(context) {
  // 批次 C14：dataRoot 只传运行环境注入的（context.dataRoot）；环境变量 WANNENG_DATA_DIR 由 Store 自己解析，
  // 这样 Store 能区分 source = 'runtime' / 'env'（两者界面都不可改）
  const store = new Store({
    pluginRoot: context.pluginRoot,
    dataRoot: context.dataRoot || undefined,
  });
  await store.init();
  await autoBackup(store, context.logger);

  // 实际监听端口（listen 成功后回填，支持 port=0 随机端口；供 get_ui_launch_info 使用）
  let listeningPort = context.listen.port;

  // ---------- 记录 #16：云端连接信息（host/user 只存本机非同步目录 remote.json，不进 settings） ----------
  const remoteFilePath = () => join(appDataDir(), 'remote.json');
  const readRemoteFile = () => {
    try {
      const obj = JSON.parse(readFileSync(remoteFilePath(), 'utf8'));
      return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
    } catch {
      return {};
    }
  };
  const portOr = (value, fallback) => {
    if (typeof value !== 'number' && typeof value !== 'string') return fallback;
    if (typeof value === 'string' && !value.trim()) return fallback;
    const n = Number(value);
    return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : fallback;
  };
  // 有效连接配置：host/user 环境变量覆盖 → remote.json → 空；端口 remote.json → settings.deployment → 默认
  const effectiveRemoteConfig = (settings) => {
    const file = readRemoteFile();
    const deployment = normalizeDeploymentSettings(settings && settings.deployment);
    const envHost = String(process.env.WANNENG_REMOTE_HOST || '').trim();
    const envUser = String(process.env.WANNENG_REMOTE_USER || '').trim();
    const fileHost = typeof file.host === 'string' ? file.host.trim().slice(0, 200) : '';
    const fileUser = typeof file.user === 'string' ? file.user.trim().slice(0, 100) : '';
    return {
      fileHost,
      fileUser,
      host: envHost || fileHost,
      user: envUser || fileUser,
      sshPort: portOr(file.sshPort, deployment.sshPort),
      localPort: portOr(file.localPort, deployment.localPort),
      remotePort: portOr(file.remotePort, deployment.remotePort),
      deployment,
      envOverride: { host: !!envHost, user: !!envUser },
    };
  };

  // 批次 C22：分平台（Windows / macOS / Linux）启动命令模板（只读拼串：不写文件、不启动隧道、不含令牌值）
  const buildLaunchPlatforms = ({ actualPort, eff, tokenRequired }) => {
    const cloudConfigured = !!(eff.host && eff.user);
    const sshTarget = cloudConfigured ? `${eff.user}@${eff.host}` : '<用户>@<主机>';
    const localForward = `${eff.localPort}:127.0.0.1:${actualPort}`;
    const sshTunnel = `ssh -N -p ${eff.sshPort} -L ${localForward} ${sshTarget}`;
    const localBase = `http://127.0.0.1:${actualPort}/dashboard`;
    const cloudBase = `http://127.0.0.1:${eff.localPort}/dashboard`;
    // kind：'bat' → %T%（脚本里先 set "T=%WANNENG_API_TOKEN%"）；'ps' → $env:WANNENG_API_TOKEN；'sh' → ${WANNENG_API_TOKEN}
    const withToken = (base, kind) => {
      if (!tokenRequired) return base;
      if (kind === 'bat') return `${base}?token=%T%`;
      if (kind === 'ps') return `${base}?token=$env:WANNENG_API_TOKEN`;
      return `${base}?token=\${WANNENG_API_TOKEN}`;
    };
    const noTokenNote = '当前未启用访问令牌（未设置 WANNENG_API_TOKEN），URL 不带 ?token=，命令与脚本里也不含任何令牌引用。';
    const tokenNoteBat = tokenRequired
      ? '令牌在运行时读环境变量，不要写死：cmd/bat 用 %WANNENG_API_TOKEN%（脚本里先 set "T=%WANNENG_API_TOKEN%"，再用 %T% 拼 URL），PowerShell 用 $env:WANNENG_API_TOKEN。'
      : noTokenNote;
    const tokenNoteSh = tokenRequired
      ? '令牌在运行时读环境变量，不要写死：shell 里用 ${WANNENG_API_TOKEN}（已用双引号包裹，由 shell 展开）。'
      : noTokenNote;
    const notConfiguredNote =
      '尚未配置云端连接：请先在设置页「云端连接」或调用 set_remote_connection 填写 host/user。';

    // ---- 本机直连（local）：不用隧道，直接开本地端口 ----
    const localWinBat = ['@echo off', 'setlocal'];
    if (tokenRequired) localWinBat.push('set "T=%WANNENG_API_TOKEN%"');
    localWinBat.push(`start "" "${withToken(localBase, 'bat')}"`);
    const localPlatforms = {
      windows: {
        label: 'Windows',
        shell: 'cmd / PowerShell',
        command: `Start-Process "${withToken(localBase, 'ps')}"`,
        script: localWinBat.join('\n'),
        notes: [
          tokenNoteBat,
          'command 是 PowerShell 一行式（用系统默认浏览器打开）；script 可直接存成 open-ui.bat 双击运行（cmd 写法）。',
          `本机直连不需要隧道：请确保万能提醒服务正在本机运行并监听端口 ${actualPort}。`,
        ],
      },
      macos: {
        label: 'macOS',
        shell: 'bash / zsh',
        command: `open "${withToken(localBase, 'sh')}"`,
        script: ['#!/bin/sh', `open "${withToken(localBase, 'sh')}"`].join('\n'),
        notes: [
          '系统自带 open 命令，无需安装额外工具；script 可存成 open-ui.sh 后 sh open-ui.sh 运行。',
          tokenNoteSh,
          `本机直连不需要隧道：请确保万能提醒服务正在本机运行并监听端口 ${actualPort}。`,
        ],
      },
      linux: {
        label: 'Linux',
        shell: 'bash / zsh',
        command: `xdg-open "${withToken(localBase, 'sh')}"`,
        script: ['#!/bin/sh', `xdg-open "${withToken(localBase, 'sh')}"`].join('\n'),
        notes: [
          '需要 xdg-open（xdg-utils 包，桌面发行版通常已自带；缺失时用 sudo apt install xdg-utils 或 sudo dnf install xdg-utils 安装）。',
          tokenNoteSh,
          `本机直连不需要隧道：请确保万能提醒服务正在本机运行并监听端口 ${actualPort}。`,
        ],
      },
    };

    // ---- 云端隧道（cloud）：先起 SSH 隧道，等本地端口就绪后再打开 ----
    const cloudWinBat = ['@echo off', 'setlocal'];
    if (tokenRequired) cloudWinBat.push('set "T=%WANNENG_API_TOKEN%"');
    cloudWinBat.push(
      `start "Wanneng Tunnel" cmd /k ${sshTunnel}`,
      'set /a tries=0',
      ':waitloop',
      `netstat -an | findstr "127.0.0.1:${eff.localPort}" | findstr LISTENING >nul`,
      'if not errorlevel 1 goto ready',
      'set /a tries+=1',
      'if %tries% GEQ 45 goto timeout',
      'ping -n 3 127.0.0.1 >nul',
      'goto waitloop',
      ':ready',
      `start "" "${withToken(cloudBase, 'bat')}"`,
      'exit /b 0',
      ':timeout',
      `echo 等待本地端口 ${eff.localPort} 超时（约 90 秒），请检查 SSH 隧道窗口的报错（主机 / 用户 / 端口 / 密钥）。`,
      'exit /b 1',
    );
    const cloudWinCommand = [
      `Start-Process ssh -ArgumentList '-N','-p','${eff.sshPort}','-L','${localForward}','${sshTarget}'`,
      'Start-Sleep -Seconds 3',
      `Start-Process "${withToken(cloudBase, 'ps')}"`,
    ].join('; ');
    const cloudShScript = (opener) =>
      [
        `${sshTunnel} &`,
        `until nc -z 127.0.0.1 ${eff.localPort}; do sleep 1; done`,
        `${opener} "${withToken(cloudBase, 'sh')}"`,
      ].join('\n');
    const cloudShCommand = (opener) =>
      `${sshTunnel} & until nc -z 127.0.0.1 ${eff.localPort}; do sleep 1; done && ${opener} "${withToken(cloudBase, 'sh')}"`;
    const cloudPlatforms = {
      windows: {
        label: 'Windows',
        shell: 'cmd / PowerShell',
        command: cloudWinCommand,
        script: cloudWinBat.join('\n'),
        notes: [
          '需 Windows 10+ 自带 OpenSSH 客户端（ssh.exe）；隧道窗口保持打开，关闭后界面立即断开。',
          cloudConfigured
            ? `script 用 netstat 轮询 127.0.0.1:${eff.localPort} 是否 LISTENING（最多 45 次 × 约 2 秒），就绪后再打开浏览器。`
            : notConfiguredNote,
          tokenNoteBat,
        ],
      },
      macos: {
        label: 'macOS',
        shell: 'bash / zsh',
        command: cloudShCommand('open'),
        script: cloudShScript('open'),
        notes: [
          '系统自带 ssh 与 nc，无需安装额外工具；ssh 在后台运行（&），关闭终端后隧道会断开。',
          cloudConfigured
            ? `先 nc -z 轮询本地端口 ${eff.localPort} 就绪，再用 open 打开界面。`
            : notConfiguredNote,
          tokenNoteSh,
        ],
      },
      linux: {
        label: 'Linux',
        shell: 'bash / zsh',
        command: cloudShCommand('xdg-open'),
        script: cloudShScript('xdg-open'),
        notes: [
          '需要 ssh（openssh-client）、nc（netcat-openbsd 等）与 xdg-open（xdg-utils）；缺失时用发行版包管理器安装。',
          cloudConfigured
            ? `先 nc -z 轮询本地端口 ${eff.localPort} 就绪，再用 xdg-open 打开界面。`
            : notConfiguredNote,
          tokenNoteSh,
        ],
      },
    };

    const platformSupport = {
      supported: ['windows', 'macos', 'linux'],
      unsupported: {
        ios: 'iOS 暂不支持：iPhone 无法执行本地 SSH 隧道，且手机上的 127.0.0.1 指向手机自己，打不开本机/隧道端口。手机端需把云端服务以 HTTPS 公网地址（域名/入口）暴露后直接用浏览器访问，或在支持远程桌面的客户端里在桌面端打开。',
      },
    };
    return { local: localPlatforms, cloud: cloudPlatforms, platformSupport };
  };

  const sseClients = new Set();
  const broadcast = () => {
    for (const res of sseClients) {
      try {
        res.write('event: change\ndata: {}\n\n');
      } catch {
        /* ignore */
      }
    }
  };

  // 批次 C21：写入云端连接参数（REST PUT /api/remote 与 MCP 工具 set_remote_connection 共用）
  // 语义：只更新传入的字段，未传字段保持原值；host/user 只写本机 remote.json（不进同步的 settings.json），
  // mode 与三个端口写入 settings.deployment
  const applyRemoteConnection = async (payload) => {
    const body = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    const { settings } = await store.loadAll();
    const eff = effectiveRemoteConfig(settings);
    const nextFile = {
      host: eff.fileHost,
      user: eff.fileUser,
      sshPort: eff.sshPort,
      localPort: eff.localPort,
      remotePort: eff.remotePort,
    };
    const nextDeployment = normalizeDeploymentSettings(settings.deployment);
    let deploymentChanged = false;
    if (has(body, 'mode')) {
      if (!DEPLOY_MODES.includes(body.mode)) throw new HttpError(400, '部署模式无效（需为 cloud 或 local）');
      nextDeployment.mode = body.mode;
      deploymentChanged = true;
    }
    if (has(body, 'host')) nextFile.host = cleanRemoteText(body.host, '云端主机', 200);
    if (has(body, 'user')) nextFile.user = cleanRemoteText(body.user, 'SSH 用户', 100);
    for (const [key, label] of [
      ['sshPort', 'SSH 端口'],
      ['localPort', '本地端口'],
      ['remotePort', '远端端口'],
    ]) {
      if (has(body, key)) {
        nextFile[key] = parseDeployPort(body[key], label);
        nextDeployment[key] = nextFile[key];
        deploymentChanged = true;
      }
    }
    await mkdir(appDataDir(), { recursive: true });
    await atomicWriteFile(remoteFilePath(), JSON.stringify(nextFile, null, 2) + '\n');
    if (deploymentChanged) {
      settings.deployment = nextDeployment;
      await store.writeJson('settings.json', settings);
    }
    broadcast();
    const nextEff = effectiveRemoteConfig({ deployment: nextDeployment });
    return {
      remote: { host: nextEff.host, user: nextEff.user, sshPort: nextEff.sshPort, localPort: nextEff.localPort, remotePort: nextEff.remotePort },
      deployment: nextDeployment,
    };
  };

  let schedulerCache = { at: 0, value: null };
  const getScheduler = () => {
    const t = Date.now();
    if (!schedulerCache.value || t - schedulerCache.at > 4000) {
      schedulerCache = { at: t, value: sched.queryTask({ taskName: sched.TASK_NAME }) };
    }
    return schedulerCache.value;
  };
  const invalidateScheduler = () => {
    schedulerCache = { at: 0, value: null };
  };

  async function buildState() {
    const { reminders, holidays, settings, deliveries } = await store.loadAll();
    const now = new Date();
    const today = engine.localToday(now);
    const csv = Math.max(0, Math.min(7, Number(settings.catchupDays) || 0));
    const index = engine.buildHolidayIndex(holidays, { weekendDays: settings.weekendDays });
    // 记录 #6：每周健康汇总需要打卡记录来算本周进度
    const checkinsData = await store.readJson('checkins.json', { version: 1, records: [] });
    const checkinRecords = Array.isArray(checkinsData?.records) ? checkinsData.records : [];
    const all = engine.buildAllInstances({ reminders, holidays, settings, today, checkins: checkinRecords });
    const remMap = new Map(reminders.map((r) => [r.id, r]));
    // 发送记录可能带通道后缀（如 inst.key|agent，见 collectDueReminders / ack_delivery），旧记录不带后缀；
    // 两者都算该实例已处理，避免 UI 待发送列表把 agent 已送达的提醒又列出来
    const sentKeyList = deliveries.records.filter((r) => r.status === 'sent').map((r) => r.key);
    const isSent = (instKey) => sentKeyList.some((k) => k === instKey || k.startsWith(`${instKey}|`));

    const pending = [];
    for (const inst of all) {
      if (isSent(inst.key)) continue;
      const planned = engine.localDateTime(inst.finalDate, inst.time);
      const future = planned.getTime() >= now.getTime();
      const dueNow = !future && engine.isInstanceDue(inst, now, csv);
      if (!future && !dueNow) continue;
      pending.push(enrichInstance(inst, remMap.get(inst.reminderId), today));
    }
    pending.sort((a, b) => a.plannedAt.localeCompare(b.plannedAt));

    const nextByReminder = new Map();
    for (const inst of pending) {
      if (inst.kind !== 'reminder') continue;
      const arr = nextByReminder.get(inst.reminderId) || [];
      if (arr.length < 3) arr.push(inst);
      nextByReminder.set(inst.reminderId, arr);
    }

    const sanitized = reminders.map((r) => sanitizeReminder(r, today, nextByReminder.get(r.id) || [], index, settings, all));
    const pickDefault = (v) => (['none', 'advance', 'delay'].includes(v) ? v : null);
    const pickHolidayDefault = (v) =>
      ['none', 'advance', 'delay', 'advanceWeekday', 'delayWeekday'].includes(v) ? v : null;
    const defaultWeekendPolicy = pickDefault(settings.defaultWeekendPolicy) || pickDefault(settings.defaultPolicy) || 'advance';
    const defaultHolidayPolicy = pickHolidayDefault(settings.defaultHolidayPolicy) || pickDefault(settings.defaultPolicy) || 'advance';

    const records = deliveries.records
      .slice()
      .sort((a, b) => String(b.lastAttemptAt || '').localeCompare(String(a.lastAttemptAt || '')))
      .slice(0, 60)
      .map((r) => ({
        key: r.key,
        kind: r.kind,
        reminderId: r.reminderId,
        title: r.title,
        summary: r.summary,
        finalDate: r.finalDate,
        time: r.time,
        status: r.status,
        attempts: r.attempts || 0,
        sentAt: r.sentAt || '',
        lastAttemptAt: r.lastAttemptAt || '',
        error: r.error || '',
      }));

    const cy = engine.yearOf(today);
    return {
      now: now.toISOString(),
      today,
      reminders: sanitized,
      holidays,
      settings: {
        defaultTime: settings.defaultTime,
        defaultPolicy: settings.defaultPolicy,
        defaultWeekendPolicy,
        defaultHolidayPolicy,
        // 批次 C24：周末日（0=周日 … 6=周六）；老数据缺省补默认 [0,6]
        weekendDays: normalizeWeekendDays(settings.weekendDays),
        // 批次 C26：界面语言（缺省/非法回落 en）
        uiLang: settings.uiLang === 'zh' ? 'zh' : 'en',
        docCategories: settings.docCategories,
        genCategories: settings.genCategories,
        healthCategories: settings.healthCategories,
        annualPromptDates: settings.annualPromptDates,
        annualPromptTime: settings.annualPromptTime,
        weeklySummary: {
          enabled: settings.weeklySummary?.enabled !== false,
          day:
            Number.isInteger(settings.weeklySummary?.day) && settings.weeklySummary.day >= 0 && settings.weeklySummary.day <= 6
              ? settings.weeklySummary.day
              : 0,
          time: engine.isValidTime(settings.weeklySummary?.time) ? settings.weeklySummary.time : '20:00',
        },
        // 记录 #16：部署设置（只含不敏感项，host/user 不在 settings 中）
        deployment: normalizeDeploymentSettings(settings.deployment),
        catchupDays: settings.catchupDays,
        lastBackupAt: settings.lastBackupAt || '',
        webhookConfigured: !!settings.webhookEnc,
        webhookSecretConfigured: !!settings.webhookSecretEnc,
      },
      upcoming: pending.slice(0, 8),
      deliveries: records,
      meta: {
        dataRoot: store.dataRoot,
        dataDir: store.dataDir,
        keyFile: store.keyFile,
        settingsFile: store.settingsFile,
        scheduler: getScheduler(),
        platform: process.platform,
        schedulerSupported: process.platform === 'win32',
        nodePath: sched.resolveNodePath(),
        toolSyncError: store.toolSyncError,
        holidays: {
          currentYear: cy,
          nextYear: cy + 1,
          currentConfirmed: index.confirmedYears.has(cy),
          nextConfirmed: index.confirmedYears.has(cy + 1),
          currentMonitorOpen: engine.isAnnualMonitorOpen(today),
        },
      },
    };
  }

  async function serveStatic(res, pathname, method) {
    const clientDir = join(context.pluginRoot, 'miniapp', 'client');
    let file = join(clientDir, 'index.html');
    let type = 'text/html; charset=utf-8';
    if (pathname.startsWith('/assets/')) {
      const name = pathname.slice('/assets/'.length);
      if (!/^[A-Za-z0-9_-]+\.(css|js|svg|png|webp)$/.test(name)) throw new HttpError(404, '未找到资源');
      const types = {
        '.css': 'text/css; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
        '.webp': 'image/webp',
      };
      // 页面图标直接读插件根 icon.png，与 plugin.json 同一份，避免副本不一致
      file = name === 'icon.png' ? join(context.pluginRoot, 'icon.png') : join(clientDir, name);
      type = types[name.slice(name.lastIndexOf('.'))] || 'application/octet-stream';
    } else if (pathname !== '/' && pathname !== '/dashboard') {
      if (/\.[A-Za-z0-9]+$/.test(pathname)) throw new HttpError(404, '未找到资源');
    }
    let data;
    try {
      data = await readFile(file);
    } catch {
      throw new HttpError(404, '未找到资源');
    }
    res.writeHead(200, {
      'content-type': type,
      'cache-control': 'no-cache',
      'content-length': data.length,
    });
    res.end(method === 'HEAD' ? undefined : data);
  }

  // ---------- 共享业务函数（REST 路由与 MCP 工具共用，校验只此一份） ----------
  // 记录 #7：整年录入某年的法定节假日与调休上班日（REST PUT /api/holidays/:year 与 MCP import_holidays 共用）
  async function applyHolidayYear(year, body) {
    if (!Number.isInteger(year) || year < 2015 || year > 2100) throw new HttpError(400, '年份超出范围');
    const data = body && typeof body === 'object' ? body : {};
    const rawHolidays = Array.isArray(data.holidays) ? data.holidays : [];
    const holidays = [];
    for (let i = 0; i < rawHolidays.length; i++) {
      const h = rawHolidays[i] || {};
      const name = String(h.name || '').trim();
      const start = String(h.start || '').trim();
      const end = String(h.end || '').trim();
      if (!start && !end) continue;
      if (!name) throw new HttpError(400, `第 ${i + 1} 条节假日缺少名称`);
      if (name.length > 20) throw new HttpError(400, '节假日名称过长');
      if (!engine.isValidYmd(start) || !engine.isValidYmd(end)) {
        throw new HttpError(400, `「${name}」的起止日期不完整或格式无效`);
      }
      if (engine.yearOf(start) !== year || engine.yearOf(end) !== year) {
        throw new HttpError(400, `「${name}」的日期必须在 ${year} 年内`);
      }
      if (end < start) throw new HttpError(400, `「${name}」的结束日期不能早于开始日期`);
      holidays.push({ name, start, end });
    }
    const rawWorkdays = Array.isArray(data.workdays) ? data.workdays : [];
    const workdays = [];
    for (const w of rawWorkdays) {
      const d = String(w || '').trim();
      if (!d) continue;
      if (!engine.isValidYmd(d)) throw new HttpError(400, `调休上班日「${d}」格式无效`);
      if (engine.yearOf(d) !== year) throw new HttpError(400, `调休上班日 ${d} 不在 ${year} 年内`);
      if (!workdays.includes(d)) workdays.push(d);
    }
    workdays.sort();
    const { holidays: storeHolidays } = await store.loadAll();
    if (!storeHolidays.years || typeof storeHolidays.years !== 'object') storeHolidays.years = {};
    const existing = storeHolidays.years[String(year)];
    // country（批次 C18）：显式传入字符串则清洗后覆盖（允许显式空串=未指定）；未传入（REST 设置页保存不带该字段）时保留该年已有国家/地区，旧数据视为中国大陆
    let country = '';
    if (typeof data.country === 'string') {
      country = data.country.trim().slice(0, 40);
    } else if (existing && typeof existing.country === 'string') {
      country = existing.country;
    }
    const china = isChinaCountry(country);
    const confirmed = !!data.confirmed;
    const names = new Set(holidays.map((h) => h.name));
    // 缺失法定假日只对中国大陆年份按 7 类比对；其他国家/地区年份不做此比对
    const missingStatutory = china ? engine.STATUTORY_HOLIDAY_NAMES.filter((n) => !names.has(n)) : [];
    // 批次 C25：节假日名称由用户自定义（可改名/删类）—— confirmed=true 只要求至少 1 条节假日；
    // 中国大陆年份缺 7 类法定假日仅在 missingStatutory 里提示，不再阻断保存
    if (confirmed && holidays.length === 0) {
      throw new HttpError(400, '确认时至少需要填写一条节假日');
    }
    // sourceUrl：显式传入则清洗后覆盖；未传入（REST 设置页保存不带该字段）时保留该年已有来源，避免被冲掉
    let sourceUrl = '';
    if (typeof data.sourceUrl === 'string') {
      sourceUrl = data.sourceUrl.trim().slice(0, 500);
    } else if (existing && typeof existing.sourceUrl === 'string') {
      sourceUrl = existing.sourceUrl;
    }
    const yearData = {
      year,
      holidays,
      workdays,
      confirmed,
      updatedAt: new Date().toISOString(),
      sourceUrl,
      country,
    };
    storeHolidays.years[String(year)] = yearData;
    await store.writeJson('holidays.json', { version: 1, years: storeHolidays.years });
    broadcast();
    return { yearData, missingStatutory };
  }

  // 记录 #15：归档 / 取消归档某条提醒（REST POST /api/reminders/:id/archive 与 MCP archive_reminder 共用）
  async function applyReminderArchive(id, archived) {
    const { reminders } = await store.loadAll();
    const reminder = reminders.find((r) => r.id === id);
    if (!reminder) throw new HttpError(404, '提醒不存在');
    reminder.status = archived ? 'archived' : 'active';
    reminder.updatedAt = new Date().toISOString();
    await store.writeJson('reminders.json', { version: 1, reminders });
    broadcast();
    return { id: reminder.id, status: reminder.status };
  }

  // 记录 #13：把本机文件路径链接为实时数据源 —— 读取校验 → 加密写入快照 → 更新 dataFile/dataSource/起始行
  // REST POST /api/reminders/:id/datasource 与 POST/PUT /api/reminders 共用，不写两套
  async function linkReminderDataSource(reminder, input) {
    const ds = engine.normalizeDataSource(input);
    if (!ds) throw new HttpError(400, '请填写本机数据文件路径');
    const ext = table.extOf(ds.path);
    if (!ext) throw new HttpError(400, '不支持的数据文件格式（仅支持 xlsx / csv / json）');
    // 先用 engine 实时读取校验（解析错误透传中文原因）
    try {
      engine.readLiveTable(ds);
    } catch (err) {
      throw new HttpError(400, `数据源读取失败：${err?.message || err}`);
    }
    let buffer;
    try {
      buffer = readFileSync(ds.path);
    } catch {
      throw new HttpError(400, '数据源读取失败：文件不存在');
    }
    if (buffer.length > table.TABLE_MAX_BYTES) throw new HttpError(400, '数据文件不能超过 5MB');
    let parsed;
    try {
      parsed = table.parseTableBuffer(buffer, {
        ext,
        sheet: ds.sheet || undefined,
        jsonPath: ds.jsonPath || undefined,
      });
    } catch (err) {
      throw new HttpError(400, `数据源读取失败：${err?.message || err}`);
    }
    const fileId = newId('f');
    const enc = encryptBuffer(store.key, buffer);
    await store.writeDataFile(reminder.id, fileId, enc);
    const oldId = reminder.dataFile && reminder.dataFile.id;
    if (oldId && oldId !== fileId) await store.deleteDataFile(reminder.id, oldId);
    const nowIso = new Date().toISOString();
    const name = basename(ds.path).replace(/[\\/]/g, '_').trim().slice(0, 120) || `data.${ext}`;
    reminder.dataFile = {
      id: fileId,
      name,
      ext,
      size: buffer.length,
      sheet: parsed.sheet ?? null,
      sheetNames: parsed.sheetNames || [],
      columns: parsed.columns || [],
      rowCount: parsed.rows.length,
      uploadedAt: nowIso,
      // 记录 #13：嵌套 JSON 快照回退/预览重解析时还需要 jsonPath
      jsonPath: ext === 'json' ? ds.jsonPath || null : null,
    };
    const rowCount = parsed.rows.length;
    let start = Number(input && input.startRow);
    if (!Number.isInteger(start) || start < 1) {
      start = Math.max(1, Number(reminder.dataStartRow) || 1);
    }
    reminder.dataStartRow = start;
    syncDataRowAnchor(reminder, rowCount, { clampWhenUnchanged: true });
    reminder.dataSource = { ...ds, startRow: reminder.dataStartRow };
    reminder.updatedAt = nowIso;
    return reminder;
  }

  // ---------- 批次 C14：数据存储位置（设置页可改 data-root.txt，重启后生效；不读写 master.key/settings） ----------
  function datadirInfo() {
    const { configFile, configured } = readDataRootConfig();
    const defaultDir = defaultDataRootDir();
    const current = store.dataRoot;
    const source = store.dataRootSource || 'default';
    const envControlled = source === 'env' || source === 'runtime';
    const pendingDir = envControlled ? current : configured || defaultDir;
    const restartRequired = !sameDataDir(pendingDir, current);
    return {
      ok: true,
      current,
      source,
      configFile,
      configured,
      defaultDir,
      envControlled,
      editable: !envControlled,
      pendingDir,
      pendingRestart: restartRequired,
      restartRequired,
    };
  }

  // 把当前数据目录的 data/ 复制到新目录的 data/（白名单：只复制 data/，不复制 tools/ 与 backups/）
  // 目标 data/ 已有内容时拒绝（绝不覆盖目标已有数据）；返回是否真的执行了复制
  async function copyCurrentDataDir(targetRoot) {
    const srcDataDir = join(store.dataRoot, 'data');
    const dstDataDir = join(targetRoot, 'data');
    let existing = null;
    try {
      existing = statSync(dstDataDir);
    } catch {
      existing = null;
    }
    if (existing) {
      if (!existing.isDirectory()) {
        throw new HttpError(
          400,
          '目标目录已有数据，无法复制。请换一个空目录，或取消勾选「把当前数据复制到新目录」只切换目录'
        );
      }
      let entries = [];
      try {
        entries = readdirSync(dstDataDir);
      } catch {
        entries = [];
      }
      if (entries.length > 0) {
        throw new HttpError(
          400,
          '目标目录已有数据，无法复制。请换一个空目录，或取消勾选「把当前数据复制到新目录」只切换目录'
        );
      }
    }
    let srcIsDir = false;
    try {
      srcIsDir = statSync(srcDataDir).isDirectory();
    } catch {
      srcIsDir = false;
    }
    if (!srcIsDir) return false;
    // 空的 data/ 目录先移除，避免 fs.cp 把源目录嵌套进目标里
    if (existing) {
      try {
        await fspRm(dstDataDir, { recursive: true, force: true });
      } catch {
        /* 空目录清理失败忽略，交给下面的复制报错兜底 */
      }
    }
    try {
      await fspCp(srcDataDir, dstDataDir, { recursive: true });
      return true;
    } catch (err) {
      try {
        await fspRm(dstDataDir, { recursive: true, force: true });
      } catch {
        /* 清理失败忽略 */
      }
      throw new HttpError(500, `复制数据失败：${err?.message || err}`);
    }
  }

  // 批次 C15：照片落盘的唯一实现（REST POST /api/reminders/:id/photos 与 MCP attach_reminder_photo 共用）
  // 校验顺序：数量上限 → MIME → 内容为空 → 大小 → 标签归一；然后加密写照片文件 → 元数据入 reminders.json → 广播
  async function saveReminderPhoto(reminders, reminder, { buffer, mime, label, name }) {
    if (!Array.isArray(reminder.photos)) reminder.photos = [];
    if (reminder.photos.length >= 12) throw new HttpError(400, '每条提醒最多保存 12 张照片');
    const normalizedMime = String(mime || '').trim().toLowerCase();
    if (!ALLOWED_MIME.includes(normalizedMime)) throw new HttpError(400, '仅支持 JPG / PNG / WebP / GIF / BMP 图片');
    if (!buffer || !buffer.length) throw new HttpError(400, '图片内容为空');
    if (buffer.length > MAX_PHOTO_BYTES) throw new HttpError(400, '单张照片不能超过 8 MB');
    const rawLabel = String(label || '').trim();
    const finalLabel = PHOTO_LABELS.includes(rawLabel) ? rawLabel : '其他';
    const photoId = newId('p');
    const enc = encryptBuffer(store.key, buffer);
    await store.writePhotoFile(reminder.id, photoId, enc);
    const nowIso = new Date().toISOString();
    const meta = {
      id: photoId,
      name: String(name || '照片').trim().slice(0, 80) || '照片',
      mime: normalizedMime,
      size: buffer.length,
      label: finalLabel,
      addedAt: nowIso,
    };
    reminder.photos.push(meta);
    reminder.updatedAt = nowIso;
    await store.writeJson('reminders.json', { version: 1, reminders });
    broadcast();
    return meta;
  }

  async function handleApi(req, res, method, pathname) {
    if (method === 'GET' && pathname === '/api/state') {
      return json(res, 200, await buildState());
    }

    if (method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return undefined;
    }

    // ---------- 提醒 CRUD ----------
    if (method === 'POST' && pathname === '/api/reminders') {
      const body = await jsonBody(req, MAX_JSON);
      const { reminders, holidays, settings } = await store.loadAll();
      const normalized = normalizeReminderInput(body, null, store.key, settings.defaultTime || '09:00');
      assertGeneralCycleLimit(normalized, holidays, settings, engine.localToday());
      const nowIso = new Date().toISOString();
      const reminder = {
        id: newId('r'),
        ...normalized,
        dataFile: null,
        dataRowAnchor: '',
        photos: [],
        status: 'active',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      if (reminder.type === 'general') {
        if (reminder.dataSource) await linkReminderDataSource(reminder, reminder.dataSource);
        applyDataFileState(reminder);
      }
      reminders.push(reminder);
      await store.writeJson('reminders.json', { version: 1, reminders });
      broadcast();
      // 记录 #9：保存响应带告警（只提示、不阻止保存）
      const warnings = engine.rulePointWarnings(reminder, {
        today: engine.localToday(),
        holidayIndex: engine.buildHolidayIndex(holidays, { weekendDays: settings.weekendDays }),
        settings,
      });
      return json(res, 201, { ok: true, id: reminder.id, warnings });
    }

    let m = pathname.match(/^\/api\/reminders\/([A-Za-z0-9_-]+)$/);
    if (m && method === 'PUT') {
      const body = await jsonBody(req, MAX_JSON);
      const { reminders, holidays, settings } = await store.loadAll();
      const idx = reminders.findIndex((r) => r.id === m[1]);
      if (idx < 0) throw new HttpError(404, '提醒不存在');
      const existing = reminders[idx];
      const normalized = normalizeReminderInput(body, existing, store.key, settings.defaultTime || '09:00');
      assertGeneralCycleLimit(normalized, holidays, settings, engine.localToday());
      const merged = { ...existing, ...normalized };
      if (merged.type === 'general') {
        // 记录 #13：本次显式带非空 dataSource → 重新读取校验并刷新快照；未带则保留原有 dataSource
        const dsInput = body && typeof body === 'object' ? body.dataSource : null;
        const hasDsInput = !!(dsInput && typeof dsInput === 'object' && String(dsInput.path || '').trim());
        if (hasDsInput) {
          merged.dataStartRow = normalized.dataStartRow;
          await linkReminderDataSource(merged, merged.dataSource);
        }
        applyDataFileState(merged);
      }
      reminders[idx] = { ...merged, updatedAt: new Date().toISOString() };
      await store.writeJson('reminders.json', { version: 1, reminders });
      broadcast();
      const warnings = engine.rulePointWarnings(reminders[idx], {
        today: engine.localToday(),
        holidayIndex: engine.buildHolidayIndex(holidays, { weekendDays: settings.weekendDays }),
        settings,
      });
      return json(res, 200, { ok: true, id: existing.id, warnings });
    }
    if (m && method === 'DELETE') {
      const { reminders } = await store.loadAll();
      const idx = reminders.findIndex((r) => r.id === m[1]);
      if (idx < 0) throw new HttpError(404, '提醒不存在');
      reminders.splice(idx, 1);
      await store.writeJson('reminders.json', { version: 1, reminders });
      await store.deleteReminderPhotos(m[1]);
      await store.deleteReminderFiles(m[1]);
      broadcast();
      return json(res, 200, { ok: true });
    }

    m = pathname.match(/^\/api\/reminders\/([A-Za-z0-9_-]+)\/archive$/);
    if (m && method === 'POST') {
      const body = await jsonBody(req, MAX_JSON);
      const out = await applyReminderArchive(m[1], !!body.archived);
      return json(res, 200, { ok: true, status: out.status });
    }

    m = pathname.match(/^\/api\/reminders\/([A-Za-z0-9_-]+)\/idnumber$/);
    if (m && method === 'GET') {
      const { reminders } = await store.loadAll();
      const reminder = reminders.find((r) => r.id === m[1]);
      if (!reminder) throw new HttpError(404, '提醒不存在');
      let idNumber = '';
      if (reminder.idNumberEnc) {
        try {
          idNumber = decryptString(store.key, reminder.idNumberEnc);
        } catch {
          idNumber = '';
        }
      }
      return json(res, 200, { idNumber });
    }

    // ---------- 照片 ----------
    m = pathname.match(/^\/api\/reminders\/([A-Za-z0-9_-]+)\/photos$/);
    if (m && method === 'POST') {
      const body = await jsonBody(req, MAX_UPLOAD_JSON);
      const { reminders } = await store.loadAll();
      const reminder = reminders.find((r) => r.id === m[1]);
      if (!reminder) throw new HttpError(404, '提醒不存在');
      let b64 = String(body.dataBase64 || '');
      const comma = b64.indexOf(',');
      if (b64.startsWith('data:') && comma > 0) b64 = b64.slice(comma + 1);
      let buffer;
      try {
        buffer = Buffer.from(b64, 'base64');
      } catch {
        throw new HttpError(400, '图片数据无效');
      }
      // C15：数量上限 / MIME / 空内容 / 大小 / 标签归一 / 加密写盘 / 广播，统一走共享 helper
      const meta = await saveReminderPhoto(reminders, reminder, {
        buffer,
        mime: body.mime,
        label: body.label,
        name: body.name,
      });
      return json(res, 201, { ok: true, photo: meta });
    }

    m = pathname.match(/^\/api\/reminders\/([A-Za-z0-9_-]+)\/photos\/([A-Za-z0-9_-]+)$/);
    if (m && method === 'GET') {
      const { reminders } = await store.loadAll();
      const reminder = reminders.find((r) => r.id === m[1]);
      const photo = reminder?.photos?.find((p) => p.id === m[2]);
      if (!reminder || !photo) throw new HttpError(404, '照片不存在');
      let blob;
      try {
        blob = await store.readPhotoFile(reminder.id, photo.id);
      } catch {
        throw new HttpError(404, '照片文件不存在');
      }
      let plain;
      try {
        plain = decryptBuffer(store.key, blob);
      } catch {
        throw new HttpError(500, '照片解密失败（密钥可能不匹配）');
      }
      res.writeHead(200, {
        'content-type': photo.mime || 'application/octet-stream',
        'content-length': plain.length,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      });
      res.end(plain);
      return undefined;
    }
    if (m && method === 'DELETE') {
      const { reminders } = await store.loadAll();
      const reminder = reminders.find((r) => r.id === m[1]);
      if (!reminder) throw new HttpError(404, '提醒不存在');
      const idx = (reminder.photos || []).findIndex((p) => p.id === m[2]);
      if (idx < 0) throw new HttpError(404, '照片不存在');
      reminder.photos.splice(idx, 1);
      reminder.updatedAt = new Date().toISOString();
      await store.writeJson('reminders.json', { version: 1, reminders });
      await store.deletePhotoFile(reminder.id, m[2]);
      broadcast();
      return json(res, 200, { ok: true });
    }

    // ---------- 数据表格 ----------
    if (method === 'POST' && pathname === '/api/datafile/parse') {
      const body = await jsonBody(req, MAX_UPLOAD_JSON);
      const { ext, parsed } = decodeDataFile(body);
      return json(res, 200, {
        ok: true,
        ext,
        sheetNames: parsed.sheetNames || [],
        sheet: parsed.sheet ?? null,
        columns: parsed.columns || [],
        rowCount: parsed.rows.length,
      });
    }

    m = pathname.match(/^\/api\/reminders\/([A-Za-z0-9_-]+)\/datafile$/);
    if (m && method === 'POST') {
      const body = await jsonBody(req, MAX_UPLOAD_JSON);
      const { reminders } = await store.loadAll();
      const reminder = reminders.find((r) => r.id === m[1]);
      if (!reminder) throw new HttpError(404, '提醒不存在');
      if (reminder.type !== 'general') throw new HttpError(400, '仅常规提醒支持数据表格');
      const { name, ext, buffer, parsed } = decodeDataFile(body);
      const fileId = newId('f');
      const enc = encryptBuffer(store.key, buffer);
      await store.writeDataFile(reminder.id, fileId, enc);
      const oldId = reminder.dataFile && reminder.dataFile.id;
      if (oldId && oldId !== fileId) await store.deleteDataFile(reminder.id, oldId);
      reminder.dataFile = {
        id: fileId,
        name,
        ext,
        size: buffer.length,
        sheet: parsed.sheet ?? null,
        sheetNames: parsed.sheetNames || [],
        columns: parsed.columns || [],
        rowCount: parsed.rows.length,
        uploadedAt: new Date().toISOString(),
      };
      const rowCount = parsed.rows.length;
      syncDataRowAnchor(reminder, rowCount, { clampWhenUnchanged: true });
      reminder.updatedAt = new Date().toISOString();
      await store.writeJson('reminders.json', { version: 1, reminders });
      broadcast();
      return json(res, 201, {
        ok: true,
        dataFile: reminder.dataFile,
        dataStartRow: reminder.dataStartRow,
        dataRowAnchor: reminder.dataRowAnchor,
        dataStartRowClamped: !!reminder.dataStartRowClamped,
      });
    }

    m = pathname.match(/^\/api\/reminders\/([A-Za-z0-9_-]+)\/datafile\/sheet$/);
    if (m && method === 'PUT') {
      const body = await jsonBody(req, MAX_JSON);
      const { reminders } = await store.loadAll();
      const reminder = reminders.find((r) => r.id === m[1]);
      if (!reminder) throw new HttpError(404, '提醒不存在');
      const df = reminder.dataFile;
      if (!df) throw new HttpError(400, '尚未上传数据文件');
      if (df.ext !== 'xlsx') throw new HttpError(400, '只有 xlsx 文件可以选择工作表');
      const sheet = String(body.sheet ?? '').trim();
      const sheetNames = Array.isArray(df.sheetNames) ? df.sheetNames : [];
      if (!sheet || !sheetNames.includes(sheet)) throw new HttpError(400, '工作表不存在');
      let buf;
      try {
        const enc = await store.readDataFile(reminder.id, df.id);
        buf = decryptBuffer(store.key, enc);
      } catch {
        throw new HttpError(400, '数据文件解析失败：数据文件无法读取或解密');
      }
      let parsed;
      try {
        parsed = table.parseTableBuffer(buf, { ext: 'xlsx', sheet });
      } catch (err) {
        throw new HttpError(400, `数据文件解析失败：${err?.message || err}`);
      }
      df.sheet = parsed.sheet;
      df.columns = parsed.columns || [];
      df.rowCount = parsed.rows.length;
      let start = Number(reminder.dataStartRow);
      if (!Number.isInteger(start) || start < 1) start = 1;
      if (start > df.rowCount) start = df.rowCount;
      reminder.dataStartRow = Math.max(1, start);
      // 记录 #13：实时链接也选用了同一文件时，同步 dataSource 的工作表与起始行
      if (reminder.dataSource) {
        const dsNorm = engine.normalizeDataSource(reminder.dataSource);
        if (dsNorm) reminder.dataSource = { ...dsNorm, sheet: parsed.sheet ?? null, startRow: reminder.dataStartRow };
      }
      reminder.updatedAt = new Date().toISOString();
      await store.writeJson('reminders.json', { version: 1, reminders });
      broadcast();
      return json(res, 200, { ok: true, dataFile: df, dataStartRow: reminder.dataStartRow });
    }

    m = pathname.match(/^\/api\/reminders\/([A-Za-z0-9_-]+)\/datafile$/);
    if (m && method === 'DELETE') {
      const { reminders } = await store.loadAll();
      const reminder = reminders.find((r) => r.id === m[1]);
      if (!reminder) throw new HttpError(404, '提醒不存在');
      if (reminder.dataFile && reminder.dataFile.id) {
        await store.deleteDataFile(reminder.id, reminder.dataFile.id);
      }
      reminder.dataFile = null;
      reminder.dataSource = null;
      reminder.dataStartRow = 1;
      reminder.dataRowAnchor = '';
      reminder.dataStartRowClamped = false;
      reminder.updatedAt = new Date().toISOString();
      await store.writeJson('reminders.json', { version: 1, reminders });
      broadcast();
      return json(res, 200, { ok: true });
    }

    // ---------- 记录 #13：数据表格「按路径实时读取」（链接 / 解除链接） ----------
    m = pathname.match(/^\/api\/reminders\/([A-Za-z0-9_-]+)\/datasource$/);
    if (m && method === 'POST') {
      const body = await jsonBody(req, MAX_JSON);
      const { reminders } = await store.loadAll();
      const reminder = reminders.find((r) => r.id === m[1]);
      if (!reminder) throw new HttpError(404, '提醒不存在');
      if (reminder.type !== 'general') throw new HttpError(400, '仅常规提醒支持数据表格');
      const src = body && typeof body === 'object' ? body : {};
      const hasExplicitStart = src.startRow !== undefined && src.startRow !== null && String(src.startRow).trim() !== '';
      let startRow;
      if (hasExplicitStart) {
        startRow = Number(src.startRow);
        if (!Number.isInteger(startRow) || startRow < 1 || startRow > 100000) {
          throw new HttpError(400, '起始行需为 ≥1 的整数');
        }
      } else {
        startRow = Math.max(1, Number(reminder.dataStartRow) || 1);
      }
      const ds = engine.normalizeDataSource({
        type: 'file',
        path: src.path,
        sheet: src.sheet,
        jsonPath: src.jsonPath,
        startRow,
      });
      if (!ds) throw new HttpError(400, '请填写本机数据文件路径');
      await linkReminderDataSource(reminder, { ...ds, startRow });
      await store.writeJson('reminders.json', { version: 1, reminders });
      broadcast();
      return json(res, 201, {
        ok: true,
        dataFile: reminder.dataFile,
        dataSource: reminder.dataSource,
        dataStartRow: reminder.dataStartRow,
        dataRowAnchor: reminder.dataRowAnchor,
        dataStartRowClamped: !!reminder.dataStartRowClamped,
      });
    }
    if (m && method === 'DELETE') {
      const { reminders } = await store.loadAll();
      const reminder = reminders.find((r) => r.id === m[1]);
      if (!reminder) throw new HttpError(404, '提醒不存在');
      reminder.dataSource = null;
      reminder.updatedAt = new Date().toISOString();
      await store.writeJson('reminders.json', { version: 1, reminders });
      broadcast();
      return json(res, 200, { ok: true });
    }

    // ---------- 节假日 ----------
    m = pathname.match(/^\/api\/holidays\/(\d{4})$/);
    if (m && method === 'PUT') {
      const body = await jsonBody(req, MAX_JSON);
      const { yearData, missingStatutory } = await applyHolidayYear(Number(m[1]), body);
      return json(res, 200, { ok: true, yearData, missingStatutory });
    }

    // ---------- 设置 ----------
    if (method === 'PUT' && pathname === '/api/settings') {
      const body = await jsonBody(req, MAX_JSON);
      const { settings } = await store.loadAll();
      if (has(body, 'defaultTime')) {
        if (!engine.isValidTime(body.defaultTime)) throw new HttpError(400, '默认发送时刻格式无效（HH:mm）');
        settings.defaultTime = body.defaultTime;
      }
      if (has(body, 'defaultPolicy')) {
        if (!['none', 'advance', 'delay'].includes(body.defaultPolicy)) throw new HttpError(400, '默认避让策略无效');
        settings.defaultPolicy = body.defaultPolicy;
      }
      if (has(body, 'defaultWeekendPolicy')) {
        if (!['none', 'advance', 'delay'].includes(body.defaultWeekendPolicy)) throw new HttpError(400, '默认周末避让无效');
        settings.defaultWeekendPolicy = body.defaultWeekendPolicy;
      }
      if (has(body, 'defaultHolidayPolicy')) {
        if (!['none', 'advance', 'delay', 'advanceWeekday', 'delayWeekday'].includes(body.defaultHolidayPolicy)) {
          throw new HttpError(400, '默认法定节假日避让无效');
        }
        settings.defaultHolidayPolicy = body.defaultHolidayPolicy;
      }
      // 批次 C24：周末日（按天自定义）；非法值 400，不静默兜底
      if (has(body, 'weekendDays')) {
        settings.weekendDays = normalizeWeekendDaysInput(body.weekendDays);
      }
      // 批次 C26：界面语言（en / zh）；非法值 400
      if (has(body, 'uiLang')) {
        settings.uiLang = normalizeUiLangInput(body.uiLang);
      }
      if (has(body, 'docCategories')) {
        settings.docCategories = normalizeCategoryListInput(body.docCategories);
      }
      if (has(body, 'genCategories')) {
        settings.genCategories = normalizeCategoryListInput(body.genCategories);
      }
      if (has(body, 'healthCategories')) {
        settings.healthCategories = normalizeCategoryListInput(body.healthCategories);
      }
      if (has(body, 'annualPromptTime')) {
        if (!engine.isValidTime(body.annualPromptTime)) throw new HttpError(400, '年度提醒时刻格式无效（HH:mm）');
        settings.annualPromptTime = body.annualPromptTime;
      }
      if (has(body, 'annualPromptDates')) {
        if (!Array.isArray(body.annualPromptDates)) throw new HttpError(400, '年度提醒日期格式无效');
        const dates = [];
        for (const d of body.annualPromptDates) {
          const s = String(d || '').trim();
          if (!s) continue;
          if (!engine.isValidMonthDay(s)) throw new HttpError(400, `年度提醒日期「${s}」格式无效（MM-DD）`);
          if (!dates.includes(s)) dates.push(s);
        }
        settings.annualPromptDates = dates.sort();
      }
      if (has(body, 'catchupDays')) {
        const n = Number(body.catchupDays);
        if (!Number.isInteger(n) || n < 0 || n > 7) throw new HttpError(400, '跨天补发天数无效（0–7）');
        settings.catchupDays = n;
      }
      // 记录 #6：每周健康执行情况汇总（按字段部分更新，未传的字段保持原值）
      if (has(body, 'weeklySummary')) {
        const wsIn = body.weeklySummary;
        if (!wsIn || typeof wsIn !== 'object' || Array.isArray(wsIn)) {
          throw new HttpError(400, '每周健康汇总设置无效');
        }
        const cur = settings.weeklySummary && typeof settings.weeklySummary === 'object' ? settings.weeklySummary : {};
        const next = {
          enabled: cur.enabled !== false,
          day: Number.isInteger(cur.day) && cur.day >= 0 && cur.day <= 6 ? cur.day : 0,
          time: engine.isValidTime(cur.time) ? cur.time : '20:00',
        };
        if (has(wsIn, 'enabled')) {
          if (typeof wsIn.enabled !== 'boolean') throw new HttpError(400, '汇总开关需为 true 或 false');
          next.enabled = wsIn.enabled;
        }
        if (has(wsIn, 'day')) {
          if (typeof wsIn.day !== 'number' || !Number.isInteger(wsIn.day) || wsIn.day < 0 || wsIn.day > 6) {
            throw new HttpError(400, '汇总星期需为 0–6 的整数');
          }
          next.day = wsIn.day;
        }
        if (has(wsIn, 'time')) {
          if (!engine.isValidTime(wsIn.time)) throw new HttpError(400, '汇总时刻格式应为 HH:MM');
          next.time = wsIn.time;
        }
        settings.weeklySummary = next;
      }
      // 记录 #16：部署设置（只接受 mode/localPort/remotePort/sshPort，host/user 不入 settings）
      if (has(body, 'deployment')) {
        const depIn = body.deployment;
        if (!depIn || typeof depIn !== 'object' || Array.isArray(depIn)) throw new HttpError(400, '部署设置无效');
        const next = normalizeDeploymentSettings(settings.deployment);
        if (has(depIn, 'mode')) {
          if (!DEPLOY_MODES.includes(depIn.mode)) throw new HttpError(400, '部署模式无效（需为 cloud 或 local）');
          next.mode = depIn.mode;
        }
        if (has(depIn, 'sshPort')) next.sshPort = parseDeployPort(depIn.sshPort, 'SSH 端口');
        if (has(depIn, 'localPort')) next.localPort = parseDeployPort(depIn.localPort, '本地端口');
        if (has(depIn, 'remotePort')) next.remotePort = parseDeployPort(depIn.remotePort, '远端端口');
        settings.deployment = next;
      }
      await store.writeJson('settings.json', settings);
      broadcast();
      return json(res, 200, { ok: true });
    }

    // ---------- 云端连接（记录 #16） ----------
    if (method === 'GET' && pathname === '/api/remote') {
      const { settings } = await store.loadAll();
      const eff = effectiveRemoteConfig(settings);
      return json(res, 200, {
        ok: true,
        remote: { host: eff.host, user: eff.user, sshPort: eff.sshPort, localPort: eff.localPort, remotePort: eff.remotePort },
        deployment: eff.deployment,
        envOverride: eff.envOverride,
      });
    }

    if (method === 'PUT' && pathname === '/api/remote') {
      const body = await jsonBody(req, MAX_JSON);
      const out = await applyRemoteConnection(body);
      return json(res, 200, { ok: true, remote: out.remote, deployment: out.deployment });
    }

    // ---------- 批次 C25：节假日配置库（内置国家/地区预设，只读） ----------
    if (method === 'GET' && pathname === '/api/holiday-presets') {
      const presets = loadHolidayPresets();
      return json(res, 200, { ok: true, version: presets.version, updatedAt: presets.updatedAt, presets: presets.presets });
    }

    // ---------- 批次 C14：数据存储位置（设置页卡片；写入 data-root.txt，重启后生效） ----------
    if (method === 'GET' && pathname === '/api/datadir') {
      return json(res, 200, datadirInfo());
    }

    if (method === 'PUT' && pathname === '/api/datadir') {
      const body = await jsonBody(req, MAX_JSON);
      const payload = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
      if (store.dataRootSource === 'env' || store.dataRootSource === 'runtime') {
        throw new HttpError(
          400,
          '当前数据目录由环境变量或运行环境指定，界面无法修改；请修改 WANNENG_DATA_DIR 或移除该环境变量后再试'
        );
      }
      if (payload.reset === true) {
        try {
          await clearDataRootConfig();
        } catch (err) {
          throw new HttpError(500, `恢复默认数据目录失败：${err?.message || err}`);
        }
        broadcast();
        return json(res, 200, { ...datadirInfo(), reset: true, copied: false });
      }
      let target;
      try {
        target = normalizeDataDirPath(payload.path);
      } catch (err) {
        throw new HttpError(400, err?.message || '数据目录路径无效');
      }
      let st;
      try {
        st = statSync(target);
      } catch {
        throw new HttpError(400, '目录不存在，请先在电脑上创建这个文件夹');
      }
      if (!st.isDirectory()) throw new HttpError(400, '目标路径不是文件夹');
      try {
        accessSync(target, fsConstants.W_OK);
      } catch {
        throw new HttpError(400, '该目录不可写，请换一个目录');
      }
      if (sameDataDir(target, store.dataRoot)) {
        throw new HttpError(400, '新目录与当前数据目录相同，无需更改');
      }
      let copied = false;
      if (payload.copyData === true) {
        copied = await copyCurrentDataDir(target);
      }
      try {
        await writeDataRootConfig(target);
      } catch (err) {
        throw new HttpError(500, `保存数据目录设置失败：${err?.message || err}`);
      }
      broadcast();
      return json(res, 200, { ...datadirInfo(), copied });
    }

    // 分类重命名：同步把该类型下已有提醒的 category 改为新名
    if (method === 'POST' && pathname === '/api/categories/rename') {
      const body = await jsonBody(req, MAX_JSON);
      const type = ['document', 'general', 'health'].includes(body.type) ? body.type : null;
      if (!type) throw new HttpError(400, '分类类型无效');
      const from = typeof body.from === 'string' ? body.from.trim() : '';
      const to = typeof body.to === 'string' ? body.to.trim() : '';
      if (!from || !to) throw new HttpError(400, '分类名称不能为空');
      if (to.length > 30) throw new HttpError(400, '新分类名不能超过 30 个字');
      const { reminders, settings } = await store.loadAll();
      const key = type === 'document' ? 'docCategories' : type === 'health' ? 'healthCategories' : 'genCategories';
      const list = Array.isArray(settings[key]) ? settings[key] : [];
      if (!list.includes(from)) throw new HttpError(400, '分类不存在');
      if (to === from) throw new HttpError(400, '新分类名与原分类相同');
      const nextList = [];
      for (const c of list) {
        const v = c === from ? to : c;
        if (!nextList.includes(v)) nextList.push(v);
      }
      const listChanged = nextList.length !== list.length || nextList.some((c, i) => c !== list[i]);
      if (listChanged) {
        settings[key] = nextList;
        await store.writeJson('settings.json', settings);
      }
      const nowIso = new Date().toISOString();
      let updated = 0;
      for (const r of reminders) {
        if (r && r.type === type && r.category === from) {
          r.category = to;
          r.updatedAt = nowIso;
          updated++;
        }
      }
      if (updated > 0) await store.writeJson('reminders.json', { version: 1, reminders });
      broadcast();
      return json(res, 200, { ok: true, categories: nextList, updated });
    }

    // 分类删除：从列表移除，并把该类型下使用该分类的提醒改为「未分类」
    if (method === 'POST' && pathname === '/api/categories/delete') {
      const body = await jsonBody(req, MAX_JSON);
      const type = ['document', 'general', 'health'].includes(body.type) ? body.type : null;
      if (!type) throw new HttpError(400, '分类类型无效');
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (!name) throw new HttpError(400, '分类名称不能为空');
      if (name === '未分类') throw new HttpError(400, '「未分类」不可删除');
      const { reminders, settings } = await store.loadAll();
      const key = type === 'document' ? 'docCategories' : type === 'health' ? 'healthCategories' : 'genCategories';
      const list = Array.isArray(settings[key]) ? settings[key] : [];
      if (!list.includes(name)) throw new HttpError(400, '分类不存在');
      const nextList = list.filter((c) => c !== name);
      settings[key] = nextList;
      await store.writeJson('settings.json', settings);
      const nowIso = new Date().toISOString();
      let updated = 0;
      for (const r of reminders) {
        if (r && r.type === type && r.category === name) {
          r.category = '未分类';
          r.updatedAt = nowIso;
          updated++;
        }
      }
      if (updated > 0) await store.writeJson('reminders.json', { version: 1, reminders });
      broadcast();
      return json(res, 200, { ok: true, categories: nextList, updated });
    }

    if (method === 'PUT' && pathname === '/api/feishu') {
      const body = await jsonBody(req, MAX_JSON);
      const { settings } = await store.loadAll();
      if (body.clear === true) {
        settings.webhookEnc = '';
        settings.webhookSecretEnc = '';
      } else {
        let changed = false;
        if (typeof body.webhookUrl === 'string' && body.webhookUrl.trim()) {
          const url = validateWebhookUrl(body.webhookUrl);
          settings.webhookEnc = encryptString(store.key, url);
          changed = true;
        }
        if (typeof body.webhookSecret === 'string' && body.webhookSecret.trim()) {
          const secret = body.webhookSecret.trim();
          if (secret.length > 200) throw new HttpError(400, '签名密钥过长');
          settings.webhookSecretEnc = encryptString(store.key, secret);
          changed = true;
        }
        if (!changed) throw new HttpError(400, '没有可保存的飞书配置');
      }
      await store.writeJson('settings.json', settings);
      broadcast();
      return json(res, 200, {
        ok: true,
        webhookConfigured: !!settings.webhookEnc,
        webhookSecretConfigured: !!settings.webhookSecretEnc,
      });
    }

    if (method === 'POST' && pathname === '/api/feishu/test') {
      const { settings } = await store.loadAll();
      if (!settings.webhookEnc) throw new HttpError(400, '请先保存飞书 Webhook 地址');
      let url = '';
      let secret = '';
      try {
        url = decryptString(store.key, settings.webhookEnc);
        if (settings.webhookSecretEnc) secret = decryptString(store.key, settings.webhookSecretEnc);
      } catch {
        throw new HttpError(500, '飞书配置解密失败（密钥可能已更换），请重新保存配置');
      }
      try {
        await postWebhook({ url, secret, body: buildTestCard() });
      } catch (err) {
        throw new HttpError(502, err?.message || '测试发送失败');
      }
      return json(res, 200, { ok: true });
    }

    // ---------- 后台发送器 / 计划任务 ----------
    if (method === 'POST' && pathname === '/api/scheduler/install') {
      await store.syncTools();
      const result = sched.installTask({ dataRoot: store.dataRoot, taskName: sched.TASK_NAME });
      invalidateScheduler();
      broadcast();
      if (!result.ok) throw new HttpError(500, `安装计划任务失败：${result.error || '未知错误'}`);
      return json(res, 200, { ok: true, taskName: result.taskName });
    }

    if (method === 'POST' && pathname === '/api/scheduler/uninstall') {
      const result = sched.uninstallTask({ taskName: sched.TASK_NAME });
      invalidateScheduler();
      broadcast();
      if (!result.ok) throw new HttpError(500, `卸载计划任务失败：${result.error || '未知错误'}`);
      return json(res, 200, { ok: true, removed: result.removed !== false });
    }

    if (method === 'POST' && pathname === '/api/notifier/run') {
      const nodePath = sched.resolveNodePath();
      if (!nodePath) throw new HttpError(500, '未找到 Node.js 运行时，无法执行发送器');
      const script = join(store.toolsDir, 'notify.mjs');
      const result = await new Promise((resolve) => {
        execFile(
          nodePath,
          [script],
          {
            cwd: store.dataRoot,
            env: { ...process.env, WANNENG_DATA_DIR: store.dataRoot, WANNENG_KEY_FILE: store.keyFile },
            timeout: 60000,
            windowsHide: true,
            encoding: 'utf8',
            maxBuffer: 1024 * 1024,
          },
          (err, stdout, stderr) => resolve({ err, stdout, stderr }),
        );
      });
      let parsed = null;
      try {
        const lines = String(result.stdout || '')
          .trim()
          .split(/\r?\n/)
          .filter(Boolean);
        const last = lines[lines.length - 1];
        if (last) parsed = JSON.parse(last);
      } catch {
        parsed = null;
      }
      broadcast();
      if (!parsed) {
        const detail = String(result.stderr || result.err?.message || '无输出').slice(0, 200);
        throw new HttpError(500, `发送器执行失败：${detail}`);
      }
      return json(res, 200, { ok: parsed.ok !== false, summary: parsed });
    }

    // ---------- 发送记录重试 ----------
    m = pathname.match(/^\/api\/deliveries\/(.+)\/retry$/);
    if (m && method === 'POST') {
      const key = decodeURIComponent(m[1]);
      const deliveries = await store.readJson('deliveries.json', { version: 1, records: [] });
      const records = Array.isArray(deliveries.records) ? deliveries.records : [];
      const rec = records.find((r) => r.key === key);
      if (!rec) throw new HttpError(404, '发送记录不存在');
      rec.status = 'retry';
      rec.attempts = 0;
      rec.error = null;
      await store.writeJson('deliveries.json', { version: 1, records });
      broadcast();
      return json(res, 200, { ok: true });
    }

    // ---------- 备份 ----------
    if (method === 'POST' && pathname === '/api/backup') {
      const res1 = await store.backup();
      const { settings } = await store.loadAll();
      settings.lastBackupAt = res1.at;
      await store.writeJson('settings.json', settings);
      broadcast();
      return json(res, 200, { ok: true, name: res1.name, at: res1.at });
    }

    // ---------- 恢复密钥 ----------
    if (method === 'GET' && pathname === '/api/key/export') {
      const { settings } = await store.loadAll();
      return json(res, 200, { keyBase64: store.key.toString('base64'), keyFile: store.keyFile, webhookConfigured: !!settings.webhookEnc });
    }

    // ---------- 发送时间预览 ----------
    if (method === 'POST' && pathname === '/api/preview') {
      const body = await jsonBody(req, MAX_UPLOAD_JSON);
      const { reminders, holidays, settings } = await store.loadAll();
      const normalized = normalizeReminderInput(body, null, store.key, settings.defaultTime || '09:00');
      const temp = { id: 'preview', ...normalized, status: 'active', photos: [] };
      const today = engine.localToday();
      const now = new Date();
      let tableData = null;
      if (temp.type === 'general') {
        const pending =
          body.pendingDataFile && typeof body.pendingDataFile === 'object' ? body.pendingDataFile : null;
        if (pending && typeof pending.dataBase64 === 'string' && pending.dataBase64.trim()) {
          const { name, ext, buffer, parsed } = decodeDataFile({
            name: pending.name,
            dataBase64: pending.dataBase64,
            sheet: pending.sheet,
          });
          tableData = { columns: parsed.columns || [], rows: parsed.rows || [] };
          temp.dataFile = {
            id: 'preview',
            name,
            ext,
            size: buffer.length,
            sheet: parsed.sheet ?? null,
            sheetNames: parsed.sheetNames || [],
            columns: parsed.columns || [],
            rowCount: parsed.rows.length,
            uploadedAt: '',
          };
        } else if (!body.dataFileRemoved && body.reminderId) {
          const existing = reminders.find((r) => r.id === body.reminderId && r.type === 'general' && r.dataFile);
          if (existing && existing.dataFile) {
            const df = existing.dataFile;
            let buf;
            try {
              const enc = await store.readDataFile(existing.id, df.id);
              buf = decryptBuffer(store.key, enc);
            } catch {
              throw new HttpError(400, '数据文件解析失败：数据文件无法读取或解密');
            }
            let parsed;
            try {
              parsed = table.parseTableBuffer(buf, {
                ext: df.ext,
                sheet: df.sheet,
                jsonPath: df.jsonPath || (existing.dataSource && existing.dataSource.jsonPath) || undefined,
              });
            } catch (err) {
              throw new HttpError(400, `数据文件解析失败：${err?.message || err}`);
            }
            tableData = { columns: parsed.columns || [], rows: parsed.rows || [] };
            temp.dataFile = df;
            // dataStartRow 保留 body 归一化后的值（本次表单），不用旧提醒里的历史值覆盖
          }
        }
        if (temp.dataFile && tableData) {
          temp.dataRowAnchor = engine.effectiveDueDate(temp, today) || '';
        } else {
          temp.dataFile = null;
          temp.dataRowAnchor = '';
        }
      }
      const index = engine.buildHolidayIndex(holidays, { weekendDays: settings.weekendDays });
      const cycleLimit = assertGeneralCycleLimit(temp, holidays, settings, today);
      const instances = engine.buildReminderInstances(temp, {
        today,
        holidayIndex: index,
        defaultPolicy: settings.defaultPolicy || 'advance',
        settings,
      });
      let dueDate = null;
      let adjustedDueDate = null;
      let dueAdjustment = null;
      let maxDaysBefore = null;
      if (temp.type === 'general') {
        if (temp.dueMode === 'cycle' && cycleLimit && cycleLimit.dueDate) {
          dueDate = cycleLimit.dueDate;
          adjustedDueDate = cycleLimit.adjustedDueDate;
          dueAdjustment = cycleLimit.dueAdjustment;
          maxDaysBefore = cycleLimit.maxDaysBefore;
        } else {
          dueDate = engine.effectiveDueDate(temp, today);
          if (dueDate) {
            const g = generalDueAdjustment(temp, dueDate, index, settings);
            adjustedDueDate = g.adjustedDueDate;
            dueAdjustment = g.dueAdjustment;
          }
        }
      }
      const csv = Math.max(0, Math.min(7, Number(settings.catchupDays) || 0));
      const filtered = instances
        .filter((inst) => {
          const planned = engine.localDateTime(inst.finalDate, inst.time);
          return planned.getTime() >= now.getTime() || engine.isInstanceDue(inst, now, csv);
        })
        .sort((a, b) => {
          const ta = engine.localDateTime(a.finalDate, a.time).getTime();
          const tb = engine.localDateTime(b.finalDate, b.time).getTime();
          return ta - tb;
        });
      const total = filtered.length;
      const list = filtered.slice(0, 12).map((inst) => {
        const enriched = enrichInstance(inst, temp, today);
        if (temp.type === 'general' && temp.dataFile && tableData) {
          enriched.noteText = engine.renderReminderNote(temp, inst, tableData);
        } else {
          enriched.noteText = null;
        }
        return enriched;
      });
      return json(res, 200, { ok: true, dueDate, adjustedDueDate, dueAdjustment, maxDaysBefore, instances: list, total, shown: list.length });
    }

    // ---------- 备注预览（第一次提醒时的备注内容，轻量只校验周期规则/表格） ----------
    if (method === 'POST' && pathname === '/api/note-preview') {
      const body = await jsonBody(req, MAX_UPLOAD_JSON);
      const { reminders } = await store.loadAll();
      const temp = {
        type: 'general',
        note: String(body.note ?? '').slice(0, 1000),
        dueMode: body.dueMode === 'cycle' ? 'cycle' : 'fixed',
        dueCycle: null,
        longTerm: false,
        expiryDate: '',
        repeatYearly: false,
        dataStartRow: Math.max(1, Math.trunc(Number(body.dataStartRow) || 1)),
        dataFile: null,
      };
      if (temp.dueMode === 'cycle') {
        if (!engine.isValidDueCycle(body.dueCycle)) throw new HttpError(400, dueCycleInvalidMessage(body.dueCycle));
        temp.dueCycle = normalizeDueCycleInput(body.dueCycle);
      } else {
        temp.longTerm = !!body.longTerm;
        temp.expiryDate = temp.longTerm ? '' : String(body.expiryDate || '').trim();
        temp.repeatYearly = !temp.longTerm && !!body.repeatYearly;
      }
      let tableData = null;
      const pending = body.pendingDataFile && typeof body.pendingDataFile === 'object' ? body.pendingDataFile : null;
      if (pending && typeof pending.dataBase64 === 'string' && pending.dataBase64.trim()) {
        const { name, ext, buffer, parsed } = decodeDataFile({
          name: pending.name,
          dataBase64: pending.dataBase64,
          sheet: pending.sheet,
        });
        tableData = { columns: parsed.columns || [], rows: parsed.rows || [] };
        temp.dataFile = {
          id: 'preview',
          name,
          ext,
          size: buffer.length,
          sheet: parsed.sheet ?? null,
          sheetNames: parsed.sheetNames || [],
          columns: parsed.columns || [],
          rowCount: parsed.rows.length,
          uploadedAt: '',
        };
      } else if (!body.dataFileRemoved) {
        // 记录 #13：已有提醒的 dataSource（或请求体显式 dataSource）参与实时解析，快照仅作回退
        const existing = body.reminderId
          ? reminders.find((r) => r.id === body.reminderId && r.type === 'general')
          : null;
        const bodyDs = body.dataSource !== undefined ? engine.normalizeDataSource(body.dataSource) : null;
        const existingDs = existing ? engine.normalizeDataSource(existing.dataSource) : null;
        const ds = bodyDs || existingDs;
        if (existing && existing.dataFile) {
          const df = existing.dataFile;
          let buf;
          try {
            const enc = await store.readDataFile(existing.id, df.id);
            buf = decryptBuffer(store.key, enc);
          } catch {
            if (!ds) throw new HttpError(400, '数据文件解析失败：数据文件无法读取或解密');
          }
          if (buf) {
            let parsed;
            try {
              parsed = table.parseTableBuffer(buf, {
                ext: df.ext,
                sheet: df.sheet,
                jsonPath: df.jsonPath || (ds && ds.jsonPath) || undefined,
              });
            } catch (err) {
              if (!ds) throw new HttpError(400, `数据文件解析失败：${err?.message || err}`);
            }
            if (parsed) {
              tableData = { columns: parsed.columns || [], rows: parsed.rows || [] };
              temp.dataFile = df;
            }
          }
        }
        if (ds) temp.dataSource = ds;
      }
      const resolved = temp.dataSource
        ? engine.resolveNoteTable(temp, tableData)
        : { table: tableData, source: tableData ? 'snapshot' : 'none', notice: '' };
      const resolvedTable = resolved.table;
      const dsExtra = temp.dataSource ? { source: resolved.source, notice: resolved.notice } : {};
      const today = engine.localToday();
      const due = engine.effectiveDueDate(temp, today);
      if (!due) {
        return json(res, 200, {
          ok: true,
          dueDate: null,
          row: null,
          total: resolvedTable ? resolvedTable.rows.length : null,
          noteText: temp.note,
          ...dsExtra,
        });
      }
      if (!resolvedTable) {
        if (temp.dataSource) {
          return json(res, 200, {
            ok: true,
            dueDate: due,
            row: null,
            total: null,
            noteText: resolved.notice || temp.note,
            ...dsExtra,
          });
        }
        return json(res, 200, { ok: true, dueDate: due, row: null, total: null, noteText: temp.note });
      }
      temp.dataRowAnchor = due;
      const inst = { dueDate: due };
      const row = engine.noteRowNumber(temp, inst);
      const total = resolvedTable.rows.length;
      const noteText = engine.renderReminderNote(temp, inst, tableData);
      return json(res, 200, { ok: true, dueDate: due, row, total, noteText, ...dsExtra });
    }

    // ---------- 到期日预览（周期规则） ----------
    if (method === 'POST' && pathname === '/api/due-preview') {
      const body = await jsonBody(req, MAX_JSON);
      const { holidays, settings } = await store.loadAll();
      const wantsCycle = body.dueMode === 'cycle' || (body.dueCycle !== undefined && body.dueCycle !== null);
      if (!wantsCycle) {
        return json(res, 200, { ok: true, dueDate: null, adjustedDueDate: null, dueAdjustment: null, maxDaysBefore: null });
      }
      if (!engine.isValidDueCycle(body.dueCycle)) throw new HttpError(400, dueCycleInvalidMessage(body.dueCycle));
      let weekendPolicy = String(body.weekendPolicy ?? 'inherit');
      if (!engine.WEEKEND_POLICIES.includes(weekendPolicy)) weekendPolicy = 'inherit';
      let holidayPolicy = String(body.holidayPolicy ?? 'inherit');
      if (!engine.HOLIDAY_POLICIES.includes(holidayPolicy)) holidayPolicy = 'inherit';
      const reminder = {
        type: 'general',
        dueMode: 'cycle',
        dueCycle: normalizeDueCycleInput(body.dueCycle),
        weekendPolicy,
        holidayPolicy,
      };
      const lim = engine.computeCycleLimit(reminder, holidays, settings, engine.localToday());
      if (!lim || !lim.dueDate) throw new HttpError(400, '周期规则设置无效');
      return json(res, 200, {
        ok: true,
        dueDate: lim.dueDate,
        adjustedDueDate: lim.adjustedDueDate,
        dueAdjustment: lim.dueAdjustment,
        maxDaysBefore: lim.maxDaysBefore,
      });
    }

    // ---------- 记录 #9：提醒点晚于避让后到期日的告警预览（弹窗实时提示，未保存的规则也能看；不抛 400） ----------
    if (method === 'POST' && pathname === '/api/rule-warnings') {
      const body = (await jsonBody(req, MAX_JSON)) || {};
      const emptyOut = { ok: true, warnings: [], dueDate: null, adjustedDueDate: null, dueAdjustment: null };
      try {
        const { reminders, holidays, settings } = await store.loadAll();
        const today = engine.localToday();
        const index = engine.buildHolidayIndex(holidays, { weekendDays: settings.weekendDays });
        const existing = body.reminderId ? reminders.find((r) => r.id === body.reminderId) || null : null;
        const base = existing || {};
        const pick = (k, fb) => (body[k] !== undefined ? body[k] : base[k] !== undefined ? base[k] : fb);
        const rulesRaw = pick('rules', []);
        // 规则不完整时跳过非法项（不报错）；缺时刻默认 09:00
        const rules = (Array.isArray(rulesRaw) ? rulesRaw : [])
          .map((rule) => {
            if (!rule || typeof rule !== 'object') return null;
            if (rule.daysBefore === '' || rule.daysBefore === null || rule.daysBefore === undefined) return null;
            const daysBefore = Number(rule.daysBefore);
            if (!Number.isFinite(daysBefore) || daysBefore < 0) return null;
            const repeat = ['daily', 'interval'].includes(rule.repeat) ? rule.repeat : 'once';
            const out = {
              daysBefore: Math.trunc(daysBefore),
              time: engine.isValidTime(rule.time) ? rule.time : '09:00',
              repeat,
              enabled: rule.enabled !== false,
            };
            if (repeat === 'interval') {
              const iv = Math.trunc(Number(rule.intervalDays));
              if (Number.isFinite(iv) && iv >= 1) out.intervalDays = iv;
              else out.repeat = 'once';
            }
            return out;
          })
          .filter(Boolean);
        const expiryRaw = body.expiryDate !== undefined ? body.expiryDate : body.dueDate !== undefined ? body.dueDate : base.expiryDate;
        const reminder = {
          id: base.id || 'preview',
          type: 'general',
          dueMode: pick('dueMode', 'fixed'),
          dueCycle: pick('dueCycle', null),
          expiryDate: expiryRaw === undefined || expiryRaw === null ? '' : String(expiryRaw),
          longTerm: !!pick('longTerm', false),
          repeatYearly: !!pick('repeatYearly', false),
          weekendPolicy: pick('weekendPolicy', 'inherit'),
          holidayPolicy: pick('holidayPolicy', 'inherit'),
          pointPolicy: pick('pointPolicy', 'none'),
          rules,
        };
        const due = engine.effectiveDueDate(reminder, today);
        if (!due) return json(res, 200, emptyOut);
        const g = generalDueAdjustment(reminder, due, index, settings);
        const warnings = engine.rulePointWarnings(reminder, { today, holidayIndex: index, settings });
        return json(res, 200, {
          ok: true,
          warnings: Array.isArray(warnings) ? warnings : [],
          dueDate: due,
          adjustedDueDate: g.adjustedDueDate,
          dueAdjustment: g.dueAdjustment,
        });
      } catch {
        return json(res, 200, emptyOut);
      }
    }

    // ---------- 健康打卡与进度（记录 #2 / #5：统计口径统一走 node/health.mjs 共享层） ----------
    if (method === 'POST' && pathname === '/api/checkins') {
      const body = await jsonBody(req, MAX_JSON);
      const healthId = typeof body.healthId === 'string' ? body.healthId.trim() : '';
      if (!healthId) throw new HttpError(400, '缺少健康提醒 ID');
      const { reminders } = await store.loadAll();
      const healthReminder = reminders.find((r) => r.id === healthId);
      if (!healthReminder) throw new HttpError(404, `健康提醒不存在：${healthId}`);
      if (healthReminder.type !== 'health') throw new HttpError(400, '该提醒不是健康提醒，不能打卡');
      let count = 1;
      if (body.count !== undefined && body.count !== null && body.count !== '') {
        const n = Number(body.count);
        if (!Number.isInteger(n) || n < 1 || n > 99) throw new HttpError(400, '打卡次数需为 1–99 的整数');
        count = n;
      }
      const note = typeof body.note === 'string' ? body.note.trim().slice(0, 200) : '';
      const now = new Date();
      const { record, records } = await health.recordCheckin(store, { healthId, count, note, source: 'ui', now });
      const progress = health.computeProgress(healthReminder, records, 'day', engine.localToday(now));
      broadcast();
      return json(res, 200, { ok: true, checkin: record, progress });
    }

    // C12 撤销打卡：不给 checkinId 时撤销该健康提醒最近一条打卡记录
    if (method === 'POST' && pathname === '/api/checkins/undo') {
      const body = await jsonBody(req, MAX_JSON);
      const healthId = typeof body.healthId === 'string' ? body.healthId.trim() : '';
      if (!healthId) throw new HttpError(400, '缺少健康提醒 ID');
      const { reminders } = await store.loadAll();
      const healthReminder = reminders.find((r) => r.id === healthId);
      if (!healthReminder) throw new HttpError(404, `健康提醒不存在：${healthId}`);
      if (healthReminder.type !== 'health') throw new HttpError(400, '该提醒不是健康提醒，不能打卡');
      const checkinId = typeof body.checkinId === 'string' && body.checkinId.trim() ? body.checkinId.trim() : undefined;
      const { removed, records } = await health.undoCheckin(store, { healthId, checkinId });
      if (!removed) {
        throw new HttpError(404, checkinId ? `打卡记录不存在：${checkinId}` : '该健康提醒没有可撤销的打卡记录');
      }
      const progress = health.computeProgress(healthReminder, records, 'day', engine.localToday());
      broadcast();
      return json(res, 200, { ok: true, undone: removed, progress });
    }

    if (method === 'GET' && pathname === '/api/health-progress') {
      const url = new URL(req.url || '/', 'http://miniapp.local');
      const period = url.searchParams.get('period') === 'week' ? 'week' : 'day';
      const healthId = String(url.searchParams.get('healthId') || '').trim();
      const { reminders } = await store.loadAll();
      const checkins = await store.readJson('checkins.json', { version: 1, records: [] });
      const records = Array.isArray(checkins?.records) ? checkins.records : [];
      const today = engine.localToday();
      const list = reminders.filter((r) => r && r.type === 'health' && (!healthId || r.id === healthId));
      // C12：每条进度附带最近一条打卡记录（撤回按钮据此显示），不改 computeProgress 本身
      const items = list.map((h) => {
        const prog = health.computeProgress(h, records, period, today);
        const last = health.lastCheckinOf(records, h.id);
        prog.lastCheckin = last
          ? { id: last.id, at: last.at, date: last.date, count: last.count, source: last.source }
          : null;
        return prog;
      });
      return json(res, 200, { ok: true, period, today, items });
    }

    throw new HttpError(404, '接口不存在');
  }

  // ---------- 托管 MCP：工具实现（业务初始化都在工具调用里，tools/list 不读数据） ----------
  // 批次 C35：MCP 输出英文兜底 —— 提醒对象里的 engine 生成文案（warnings / nextInstances）换成英文版
  function mcpEnglishInstance(it) {
    if (!it || typeof it !== 'object') return it;
    const { nameEn, summaryEn, ...rest } = it;
    const out = { ...rest, name: nameEn || it.name, summary: summaryEn || it.summary };
    if (Array.isArray(it.hits)) {
      out.hits = it.hits.map((h) => {
        if (!h || typeof h !== 'object') return h;
        const { textEn, ...hr } = h;
        return { ...hr, text: textEn || h.text };
      });
    }
    return out;
  }
  function mcpEnglishReminder(rem) {
    if (!rem || typeof rem !== 'object') return rem;
    const { warnings, nextInstances, ...rest } = rem;
    const out = { ...rest, warnings: engine.localizeWarnings(warnings) };
    if (Array.isArray(nextInstances)) out.nextInstances = nextInstances.map(mcpEnglishInstance);
    return out;
  }
  async function mcpListReminders(args) {
    const st = await buildState();
    const validTypes = ['general', 'document', 'health', 'countdown'];
    if (args.type !== undefined && args.type !== null && args.type !== '' && !validTypes.includes(args.type)) {
      throw new HttpError(400, '参数 type 无效：只能是 general、document、health 或 countdown');
    }
    const typeFilter = validTypes.includes(args.type) ? args.type : null;
    const rawStatus = args.status === undefined || args.status === null || args.status === '' ? 'active' : args.status;
    if (!['active', 'archived', 'all'].includes(rawStatus)) {
      throw new HttpError(400, '参数 status 无效：只能是 active、archived 或 all');
    }
    const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
    const list = st.reminders
      .filter((r) => {
        if (typeFilter && r.type !== typeFilter) return false;
        if (rawStatus !== 'all' && (r.status || 'active') !== rawStatus) return false;
        if (query) {
          const hay = `${r.name || ''}\n${r.category || ''}\n${r.note || ''}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      })
      .map((r) => {
        // 批次 C35：MCP 输出英文兜底（warnings / nextInstances 的 engine 文案）
        const rWarnings = engine.localizeWarnings(r.warnings || []);
        return {
          id: r.id,
          type: r.type,
          name: r.name,
          category: r.category,
          status: r.status,
          dueMode: r.dueMode,
          dueCycle: r.dueCycle,
          expiryDate: r.expiryDate,
          longTerm: r.longTerm,
          repeatYearly: r.repeatYearly,
          dueDate: r.dueDate,
          adjustedDueDate: r.adjustedDueDate,
          dueAdjustment: r.dueAdjustment,
          daysLeft: r.daysLeft,
          expired: r.expired,
          weekendPolicy: r.weekendPolicy,
          holidayPolicy: r.holidayPolicy,
          pointPolicy: r.pointPolicy,
          // 记录 #9：提醒点晚于避让后到期日的告警（agent 扫列表即可发现）
          warning: rWarnings.length > 0,
          warnings: rWarnings,
          ...(rWarnings.length ? { warningText: rWarnings[0].message } : {}),
          // 批次 C17：该提醒涉及的「节假日未录入/未确认」年份（升序；无缺失为 []）
          missingHolidayYears: r.missingHolidayYears || [],
          holidayMissing: (r.missingHolidayYears || []).length > 0,
          rules: r.rules,
          cadence: r.cadence,
          quota: r.quota,
          completion: r.completion,
          weeklySummary: r.weeklySummary,
          countdown: r.countdown,
          note: r.note,
          dataFile: r.dataFile,
          dataStartRow: r.dataStartRow,
          dataRowAnchor: r.dataRowAnchor,
          photos: (r.photos || []).map((p) => ({ id: p.id, name: p.name, label: p.label, mime: p.mime, size: p.size })),
          nextInstances: (r.nextInstances || []).map((it) => ({
            finalDate: it.finalDate,
            time: it.time,
            summary: it.summaryEn || it.summary,
          })),
        };
      });
    return JSON.stringify({
      count: list.length,
      categories: { document: st.settings.docCategories, general: st.settings.genCategories, health: st.settings.healthCategories },
      defaultTime: st.settings.defaultTime,
      reminders: list,
    });
  }

  async function mcpGetReminder(args) {
    const id = mcpStringArg(args, 'id');
    const st = await buildState();
    const rem = st.reminders.find((r) => r.id === id);
    if (!rem) throw new HttpError(404, `提醒不存在：${id}`);
    return JSON.stringify(mcpEnglishReminder(rem));
  }

  async function mcpCreateReminder(args) {
    const { reminders, holidays, settings } = await store.loadAll();
    const normalized = normalizeReminderInput(args, null, store.key, settings.defaultTime || '09:00');
    assertGeneralCycleLimit(normalized, holidays, settings, engine.localToday());
    const nowIso = new Date().toISOString();
    const reminder = {
      id: newId('r'),
      ...normalized,
      photos: [],
      status: 'active',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    if (reminder.type === 'general') {
      reminder.dataFile = null;
      reminder.dataRowAnchor = '';
      applyDataFileState(reminder);
    }
    reminders.push(reminder);
    await store.writeJson('reminders.json', { version: 1, reminders });
    broadcast();
    const st = await buildState();
    const created = st.reminders.find((r) => r.id === reminder.id) || null;
    const createdOut = mcpEnglishReminder(created);
    return JSON.stringify({ ok: true, id: reminder.id, reminder: createdOut, warnings: createdOut?.warnings || [] });
  }

  const MCP_UPDATE_FIELDS = [
    'type',
    'name',
    'category',
    'note',
    'expiryDate',
    'longTerm',
    'repeatYearly',
    'dueMode',
    'dueCycle',
    'weekendPolicy',
    'holidayPolicy',
    'pointPolicy',
    'rules',
    'dataStartRow',
    'cadence',
    'quota',
    'completion',
    'weeklySummary',
    'countdown',
  ];

  async function mcpUpdateReminder(args) {
    const id = mcpStringArg(args, 'id');
    const { reminders, holidays, settings } = await store.loadAll();
    const idx = reminders.findIndex((r) => r.id === id);
    if (idx < 0) throw new HttpError(404, `提醒不存在：${id}`);
    const existing = reminders[idx];
    const body = {};
    for (const k of MCP_UPDATE_FIELDS) body[k] = has(args, k) ? args[k] : existing[k];
    if (existing.type === 'document' && has(args, 'idNumber')) body.idNumber = args.idNumber;
    const normalized = normalizeReminderInput(body, existing, store.key, settings.defaultTime || '09:00');
    assertGeneralCycleLimit(normalized, holidays, settings, engine.localToday());
    const merged = { ...existing, ...normalized, updatedAt: new Date().toISOString() };
    if (merged.type === 'general') applyDataFileState(merged);
    reminders[idx] = merged;
    await store.writeJson('reminders.json', { version: 1, reminders });
    broadcast();
    const st = await buildState();
    const updated = st.reminders.find((r) => r.id === existing.id) || null;
    const updatedOut = mcpEnglishReminder(updated);
    return JSON.stringify({ ok: true, id: existing.id, reminder: updatedOut, warnings: updatedOut?.warnings || [] });
  }

  // 读取提醒已导入的快照表格（解密 + 解析）；失败抛错，由调用方决定降级
  async function readSnapshotTable(existing) {
    if (!existing || !existing.dataFile) return null;
    const df = existing.dataFile;
    const enc = await store.readDataFile(existing.id, df.id);
    const buf = decryptBuffer(store.key, enc);
    const parsed = table.parseTableBuffer(buf, {
      ext: df.ext,
      sheet: df.sheet,
      jsonPath: df.jsonPath || (existing.dataSource && existing.dataSource.jsonPath) || undefined,
    });
    return { columns: parsed.columns || [], rows: parsed.rows || [] };
  }

  // 渲染某条提醒本次实例的备注：设了 dataSource 则实时读盘、失败回退快照；缺列/末行带提示
  async function renderNoteForInstance(reminder, inst) {
    if (!reminder) return '';
    const template = typeof reminder.note === 'string' ? reminder.note : '';
    const hasDs = !!engine.normalizeDataSource(reminder.dataSource);
    if (!hasDs && !reminder.dataFile) return template;
    let snapshot = null;
    if (reminder.dataFile) {
      try {
        snapshot = await readSnapshotTable(reminder);
      } catch {
        snapshot = null;
      }
    }
    if (!hasDs && !snapshot) return template;
    return engine.renderReminderNote(reminder, inst, snapshot);
  }

  async function mcpPreviewNote(args) {
    const reminderId = mcpStringArg(args, 'reminderId');
    const { reminders } = await store.loadAll();
    const existing = reminders.find((r) => r.id === reminderId);
    if (!existing) throw new HttpError(404, `提醒不存在：${reminderId}`);
    if (existing.type === 'document') {
      return JSON.stringify({ ok: true, dueDate: null, row: null, total: null, noteText: existing.note || '' });
    }
    let tableData = null;
    // 记录 #13：有 dataSource 时快照仅作回退（读取失败不直接报错，交给 engine 实时读盘/提示）
    const hasDs = !!engine.normalizeDataSource(existing.dataSource);
    if (existing.dataFile) {
      try {
        tableData = await readSnapshotTable(existing);
      } catch (err) {
        if (!hasDs) throw new HttpError(400, `数据文件解析失败：${err?.message || err}`);
        tableData = null;
      }
    }
    const resolved = hasDs
      ? engine.resolveNoteTable(existing, tableData)
      : { table: tableData, source: tableData ? 'snapshot' : 'none', notice: '' };
    const resolvedTable = resolved.table;
    const dsExtra = hasDs ? { source: resolved.source, notice: resolved.notice } : {};
    // 可选的指定到期日：用于预览周期提醒未来第 2/3 次到期对应的备注；不传则按当前到期日
    const rawDue =
      args && args.dueDate !== undefined && args.dueDate !== null && args.dueDate !== ''
        ? String(args.dueDate).trim()
        : '';
    let due;
    if (rawDue) {
      if (!engine.isValidYmd(rawDue)) throw new HttpError(400, 'dueDate 需为 YYYY-MM-DD 格式的日期');
      due = rawDue;
    } else {
      due = engine.effectiveDueDate(existing, engine.localToday());
    }
    if (!due) {
      return JSON.stringify({
        ok: true,
        dueDate: null,
        row: null,
        total: resolvedTable ? resolvedTable.rows.length : null,
        noteText: existing.note || '',
        ...dsExtra,
      });
    }
    if (!resolvedTable) {
      if (hasDs) {
        return JSON.stringify({ ok: true, dueDate: due, row: null, total: null, noteText: resolved.notice || existing.note || '', ...dsExtra });
      }
      return JSON.stringify({ ok: true, dueDate: due, row: null, total: null, noteText: existing.note || '' });
    }
    // dataRowAnchor 必须沿用提醒里存的那个（起始行所对应的到期日）：
    // 若用当前 due 覆盖，周期偏移恒为 0，周期型提醒永远只能预览到起始行那一行。
    const tmp = { ...existing };
    const inst = { dueDate: due };
    const row = engine.noteRowNumber(tmp, inst);
    const total = resolvedTable.rows.length;
    const noteText = engine.renderReminderNote(tmp, inst, tableData);
    return JSON.stringify({ ok: true, dueDate: due, row, total, noteText, ...dsExtra });
  }

  async function mcpListReminderPhotos(args) {
    const reminderId = mcpStringArg(args, 'reminderId');
    const { reminders } = await store.loadAll();
    const existing = reminders.find((r) => r.id === reminderId);
    if (!existing) throw new HttpError(404, `提醒不存在：${reminderId}`);
    const photos = (existing.photos || []).map(({ id, name, label, mime, size, addedAt }) => ({
      id,
      name,
      label,
      mime,
      size,
      addedAt,
    }));
    return JSON.stringify({ reminderId: existing.id, name: existing.name, photos });
  }

  async function mcpGetReminderPhoto(args) {
    const reminderId = mcpStringArg(args, 'reminderId');
    const photoId = mcpStringArg(args, 'photoId');
    const { reminders } = await store.loadAll();
    const existing = reminders.find((r) => r.id === reminderId);
    if (!existing) throw new HttpError(404, `提醒不存在：${reminderId}`);
    const photo = (existing.photos || []).find((p) => p.id === photoId);
    if (!photo) throw new HttpError(404, `照片不存在：${photoId}`);
    const enc = await store.readPhotoFile(existing.id, photo.id);
    if (args.exportToFile === true) {
      // 导出明文文件（部分对话界面不渲染 image 内容项，需以文件形式交付）
      const out = exportPhotoToFile({
        key: store.key,
        blob: enc,
        reminderName: existing.name,
        label: photo.label,
        mime: photo.mime,
        photoId: photo.id,
      });
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ok: true,
              filePath: out.filePath,
              name: photo.name,
              label: photo.label || '照片',
              mime: photo.mime || 'image/jpeg',
              bytes: out.bytes,
              reminder: existing.name,
              notice:
                '已导出为本机明文文件（本次不返回图片内容）。请用 filePath 以文件形式交付给用户。该文件是明文证件照，用完请删除这个文件与相关对话。照片上可能含证件号、姓名、出生日期等敏感信息，不要把图上的字段值转述成文字，只描述证件类型与提醒相关的信息。',
            }),
          },
        ],
        isError: false,
      };
    }
    const buf = decryptBuffer(store.key, enc);
    return {
      content: [
        { type: 'image', data: buf.toString('base64'), mimeType: photo.mime || 'image/png' },
        { type: 'text', text: `提醒「${existing.name}」的照片 ${photo.id}（${photo.label || '照片'} / ${photo.name}）` },
        {
          type: 'text',
          text: '隐私提醒：原图已随本条消息返回（部分对话界面可能不直接渲染图片，此时可改用 exportToFile: true 取得本机文件路径后再交付）。下载或使用后请及时删除这条对话（手机端和电脑端都能看到这条对话的话，两端都要删）；不需要时把手机里下载的那张也删掉。照片上可能含证件号、姓名、出生日期等敏感信息，不要把图上的字段值转述成文字，只描述证件类型与提醒相关的信息。',
        },
      ],
      isError: false,
    };
  }

  async function mcpSetReminderDataFile(args) {
    const reminderId = mcpStringArg(args, 'reminderId');
    const filePath = mcpStringArg(args, 'filePath');
    const sheet = typeof args.sheet === 'string' && args.sheet.trim() ? args.sheet.trim() : undefined;
    const { reminders } = await store.loadAll();
    const existing = reminders.find((r) => r.id === reminderId);
    if (!existing) throw new HttpError(404, `提醒不存在：${reminderId}`);
    if (existing.type !== 'general') throw new HttpError(400, '仅常规提醒支持数据表格');
    const ext = table.extOf(basename(filePath));
    if (!ext) throw new HttpError(400, '仅支持 xlsx / csv / json 数据文件');
    let st;
    try {
      st = statSync(filePath);
    } catch {
      throw new HttpError(400, `文件不存在：${filePath}`);
    }
    if (!st.isFile()) throw new HttpError(400, `文件不存在：${filePath}`);
    if (st.size > table.TABLE_MAX_BYTES) throw new HttpError(400, '数据文件不能超过 5MB');
    let buffer;
    try {
      buffer = readFileSync(filePath);
    } catch (err) {
      throw new HttpError(400, `文件无法读取：${err?.message || err}`);
    }
    if (buffer.length > table.TABLE_MAX_BYTES) throw new HttpError(400, '数据文件不能超过 5MB');
    let parsed;
    try {
      parsed = table.parseTableBuffer(buffer, { ext, sheet });
    } catch (err) {
      throw new HttpError(400, err?.message || '数据文件解析失败');
    }
    const fileId = newId('f');
    const enc = encryptBuffer(store.key, buffer);
    await store.writeDataFile(existing.id, fileId, enc);
    const oldId = existing.dataFile && existing.dataFile.id;
    if (oldId && oldId !== fileId) await store.deleteDataFile(existing.id, oldId);
    const nowIso = new Date().toISOString();
    const name = basename(filePath).replace(/[\\/]/g, '_').trim().slice(0, 120) || `data.${ext}`;
    existing.dataFile = {
      id: fileId,
      name,
      ext,
      size: buffer.length,
      sheet: parsed.sheet ?? null,
      sheetNames: parsed.sheetNames || [],
      columns: parsed.columns || [],
      rowCount: parsed.rows.length,
      uploadedAt: nowIso,
    };
    const rowCount = parsed.rows.length;
    syncDataRowAnchor(existing, rowCount, { clampWhenUnchanged: true });
    existing.updatedAt = nowIso;
    await store.writeJson('reminders.json', { version: 1, reminders });
    broadcast();
    return JSON.stringify({
      ok: true,
      reminderId: existing.id,
      dataFile: existing.dataFile,
      dataStartRow: existing.dataStartRow,
      dataRowAnchor: existing.dataRowAnchor,
      dataStartRowClamped: !!existing.dataStartRowClamped,
    });
  }

  // ---------- MCP 交互工具（供 agent 取件 / 打卡 / 确认） ----------
  // 记录 #5：健康统计口径统一在 node/health.mjs（REST / UI / MCP 共用一份），此处不再留第二套实现

  function readCheckins() {
    return store.readJson('checkins.json', { version: 1, records: [] });
  }

  function readCompletions() {
    return store.readJson('completions.json', { version: 1, items: [] });
  }

  async function mcpSetReminderDataSource(args) {
    const reminderId = mcpStringArg(args, 'reminderId');
    const { reminders } = await store.loadAll();
    const existing = reminders.find((r) => r.id === reminderId);
    if (!existing) throw new HttpError(404, `提醒不存在：${reminderId}`);
    if (existing.type !== 'general') throw new HttpError(400, '仅常规提醒支持数据表格');
    const nowIso = new Date().toISOString();
    const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
    const clear = args.clear === true || !rawPath;
    if (clear) {
      // 只解除实时链接，已导入的快照保留（与 REST DELETE /api/reminders/:id/datasource 一致）
      existing.dataSource = null;
      existing.updatedAt = nowIso;
      await store.writeJson('reminders.json', { version: 1, reminders });
      broadcast();
      return JSON.stringify({
        ok: true,
        reminderId: existing.id,
        cleared: true,
        dataSource: null,
        dataFile: existing.dataFile || null,
        dataStartRow: existing.dataStartRow,
        dataRowAnchor: existing.dataRowAnchor,
      });
    }
    // 复用服务端同一套校验/快照/锚点逻辑（不写第二套）
    await linkReminderDataSource(existing, {
      path: rawPath,
      sheet: typeof args.sheet === 'string' && args.sheet.trim() ? args.sheet.trim() : undefined,
      jsonPath: typeof args.jsonPath === 'string' && args.jsonPath.trim() ? args.jsonPath.trim() : undefined,
      startRow: args.startRow,
    });
    await store.writeJson('reminders.json', { version: 1, reminders });
    broadcast();
    return JSON.stringify({
      ok: true,
      reminderId: existing.id,
      cleared: false,
      dataSource: existing.dataSource || null,
      dataFile: existing.dataFile || null,
      dataStartRow: existing.dataStartRow,
      dataRowAnchor: existing.dataRowAnchor,
      dataStartRowClamped: !!existing.dataStartRowClamped,
    });
  }

  async function mcpListDueReminders(args) {
    const all = await store.loadAll();
    const today = engine.localToday();
    const now = new Date();
    const channel = typeof args.channel === 'string' && args.channel.trim() ? args.channel.trim() : 'agent';
    // 记录 #6：每周健康汇总实例需要打卡记录
    const checkinsData = await readCheckins();
    const checkinRecords = Array.isArray(checkinsData?.records) ? checkinsData.records : [];
    const due = engine.collectDueReminders({
      reminders: all.reminders,
      holidays: all.holidays,
      settings: all.settings,
      today,
      now,
      catchupDays: Math.max(0, Math.min(7, Number(all.settings.catchupDays) || 0)),
      deliveries: all.deliveries,
      channel,
      checkins: checkinRecords,
    });
    const remMap = new Map(all.reminders.map((r) => [r.id, r]));
    const includeHealth = args.includeHealth !== false;
    const items = [];
    for (const d of due) {
      const reminder = remMap.get(d.reminderId);
      if (!includeHealth && reminder?.type === 'health') continue;
      // 记录 #6：每周健康汇总 —— 成稿由 app 生成，agent 原样送达
      if (d.kind === 'healthSummary') {
        items.push({
          key: d.key,
          kind: d.kind,
          reminderId: d.reminderId,
          title: 'Weekly health summary',
          body: d.inst.summaryTextEn || d.inst.summaryText || '',
          replyHint: 'Send this weekly health summary to the user as-is (translate system-generated text into the reply language per the language rules).',
        });
        continue;
      }
      const isAnnual = d.kind === 'annual';
      // 批次 C17：年度节假日提醒的回复引导 —— 引导 agent 主动询问用户是否要联网搜索官方公告并代为录入
      const annualReplyHint = isAnnual
        ? `${d.inst && d.inst.targetYear ? `Ask the user to fill in the ${d.inst.targetYear} holiday schedule` : "Ask the user to fill in next year's holiday schedule"}; you may first ask where the user lives (country/region; skip if the user already said), then ask whether you should search online for the official holiday schedule published for that country/region${d.inst && d.inst.targetYear ? ` for ${d.inst.targetYear}` : ''} (for mainland China, the notice published by the General Office of the State Council) and enter it for the user (search and enter only after the user agrees; never guess or fill in dates on your own).`
        : '';
      const title = reminder?.name || (isAnnual ? `Please provide the ${d.inst.targetYear} holiday schedule` : d.reminderId);
      const lines = [`**${title}**`];
      if (!isAnnual && d.inst.dueDate) {
        const left = engine.diffDays(d.inst.dueDate, today);
        lines.push(
          left === 0
            ? 'Due date: today'
            : left > 0
              ? `Due date: ${d.inst.dueDate} (in ${left} day${left === 1 ? '' : 's'})`
              : `Due date: ${d.inst.dueDate} (${-left} day${-left === 1 ? '' : 's'} ago)`,
        );
      }
      // 批次 C35：MCP 正文里的提醒说明用英文版（由 inst 现算，不依赖 collectDueReminders 的中文 description）
      const descEn = !isAnnual ? engine.describeInstance(d.inst, 'en') : '';
      if (descEn) lines.push(`Reminder: ${descEn}`);
      // 记录 #13/#14：备注按数据表格渲染（[列名] 占位符、{算式} 已算好；实时数据源读当前磁盘文件）
      const note = await renderNoteForInstance(reminder, d.inst);
      if (note) lines.push(`Note: ${note.length > 4000 ? note.slice(0, 4000) + '… (truncated)' : note}`);
      const item = {
        key: d.key,
        kind: d.kind,
        reminderId: d.reminderId,
        title,
        body: lines.join('\n'),
        replyHint: isAnnual ? annualReplyHint : 'Reply "Done" or "Not done" to confirm the result of this reminder.',
      };
      // 记录 #9：提醒点晚于避让后到期日 → 结构化告警字段（不污染正文 body）
      const instWarnings = Array.isArray(d.inst?.warnings) ? d.inst.warnings : [];
      const warnList = instWarnings.length ? instWarnings : Array.isArray(reminder?.warnings) ? reminder.warnings : [];
      if (warnList.length) {
        item.warning = true;
        item.warnings = engine.localizeWarnings(warnList);
      }
      items.push(item);
    }
    return JSON.stringify({ items });
  }

  async function mcpAckDelivery(args) {
    const key = mcpStringArg(args, 'key');
    const deliveries = await store.readJson('deliveries.json', { version: 1, records: [] });
    const records = Array.isArray(deliveries.records) ? deliveries.records : [];
    const nowIso = new Date().toISOString();
    const existing = records.find((r) => r && r.key === key);
    if (existing) {
      existing.status = 'sent';
      existing.sentAt = nowIso;
      existing.lastAttemptAt = nowIso;
      existing.attempts = (Number(existing.attempts) || 0) + 1;
    } else {
      records.push({
        key,
        kind: key.startsWith('healthSummary|') ? 'healthSummary' : key.startsWith('annual|') ? 'annual' : 'reminder',
        reminderId: String(key).split('|')[0] || '',
        title: '',
        summary: '',
        attempts: 1,
        lastAttemptAt: nowIso,
        status: 'sent',
        sentAt: nowIso,
        error: null,
      });
    }
    await store.writeJson('deliveries.json', { version: 1, records: records.slice(0, 1000) });
    // 剩余数按该 key 所属通道重新计算
    const tail = key.split('|').pop() || '';
    const channel = tail && !tail.includes(':') && !/^\d{4}-\d{2}-\d{2}$/.test(tail) ? tail : 'agent';
    const all = await store.loadAll();
    const checkinsData = await readCheckins();
    const checkinRecords = Array.isArray(checkinsData?.records) ? checkinsData.records : [];
    const remaining = engine.collectDueReminders({
      reminders: all.reminders,
      holidays: all.holidays,
      settings: all.settings,
      today: engine.localToday(),
      now: new Date(),
      catchupDays: Math.max(0, Math.min(7, Number(all.settings.catchupDays) || 0)),
      deliveries: { version: 1, records },
      channel,
      checkins: checkinRecords,
    }).length;
    return JSON.stringify({ ok: true, remaining });
  }

  async function mcpCheckIn(args) {
    const healthId = mcpStringArg(args, 'healthId');
    const checkinId = typeof args.checkinId === 'string' && args.checkinId.trim() ? args.checkinId.trim() : '';
    // C12 撤销：undo:true 或给了 checkinId 都走撤销分支（不新增打卡）
    const undoFlag = args.undo === true || !!checkinId;
    const count = Math.max(1, Math.trunc(Number(args.count) || 1));
    const note = typeof args.note === 'string' ? args.note : '';
    const now = new Date();
    const { reminders } = await store.loadAll();
    const healthReminder = reminders.find((r) => r.id === healthId);
    if (!healthReminder) throw new HttpError(404, `健康提醒不存在：${healthId}`);
    if (healthReminder.type !== 'health') throw new HttpError(400, '只能给健康提醒打卡');
    if (undoFlag) {
      const { removed, records } = await health.undoCheckin(store, {
        healthId,
        checkinId: checkinId || undefined,
      });
      if (!removed) {
        throw new HttpError(404, checkinId ? `打卡记录不存在：${checkinId}` : '该健康提醒没有可撤销的打卡记录');
      }
      const today = engine.localToday(now);
      const progress = health.computeProgress(healthReminder, records, undefined, today);
      const period = progress.period;
      const done = period === 'week' ? progress.week.done : progress.today.done;
      const target = period === 'week' ? progress.week.target : progress.today.target;
      // 批次 C35：MCP 输出英文兜底（撤销提示）
      const periodEn = period === 'week' ? 'this week' : 'today';
      return JSON.stringify({
        ok: true,
        undo: true,
        undone: removed,
        progress: {
          period,
          today: progress.today,
          week: progress.week,
          pct: progress.pct,
          streak: progress.streak,
        },
        streak: progress.streak,
        praiseText: `Check-in undone (${periodEn} ${done}/${target})`,
      });
    }
    // 记录 #5：统计口径统一走 node/health.mjs（REST / UI / MCP 同一份）
    const { record, records } = await health.recordCheckin(store, { healthId, count, note, source: 'mcp', now });
    const today = engine.localToday(now);
    const progress = health.computeProgress(healthReminder, records, undefined, today);
    const period = progress.period;
    const done = period === 'week' ? progress.week.done : progress.today.done;
    const target = period === 'week' ? progress.week.target : progress.today.target;
    // 批次 C35：MCP 输出英文兜底（healthReminder.name 是用户数据，原样保留）
    const periodEn = period === 'week' ? 'this week' : 'today';
    const praise =
      done >= target
        ? `🎉 ${healthReminder.name || 'Target'} reached its ${periodEn} target (${done}/${target}) — keep it up!`
        : `✅ ${healthReminder.name || 'Target'} +${count} (${periodEn} ${done}/${target})`;
    return JSON.stringify({
      ok: true,
      checkin: record,
      progress: {
        period,
        today: progress.today,
        week: progress.week,
        pct: progress.pct,
        streak: progress.streak,
      },
      streak: progress.streak,
      praiseText: praise,
    });
  }

  async function mcpCompleteReminder(args) {
    const reminderId = mcpStringArg(args, 'reminderId');
    const done = args.done === true;
    const note = typeof args.note === 'string' ? args.note : '';
    const completions = await readCompletions();
    const items = Array.isArray(completions.items) ? completions.items : [];
    const all = await store.loadAll();
    const reminder = all.reminders.find((r) => r.id === reminderId);
    const dueDate = reminder?.expiryDate || '';
    const existing = items.find((i) => i && i.reminderId === reminderId && i.state === 'pending');
    const nowIso = new Date().toISOString();
    const entry = existing || {
      id: newId('m'),
      reminderId,
      dueDate,
      state: 'pending',
      askedAt: nowIso,
      resolvedAt: null,
      resolvedBy: null,
      messageId: null,
      note: '',
    };
    entry.state = done ? 'done' : 'missed';
    entry.resolvedAt = nowIso;
    entry.resolvedBy = 'mcp';
    if (note) entry.note = note;
    if (!existing) items.push(entry);
    await store.writeJson('completions.json', { version: 1, items });
    return JSON.stringify({
      ok: true,
      state: entry.state,
      inIncompleteQueue: entry.state === 'missed',
    });
  }

  async function mcpGetHealthProgress(args) {
    const { reminders } = await store.loadAll();
    const checkins = await readCheckins();
    const records = Array.isArray(checkins?.records) ? checkins.records : [];
    const today = engine.localToday();
    const healthList = reminders.filter((r) => r.type === 'health' && (!args.healthId || r.id === args.healthId));
    // 记录 #5：period 缺省按该提醒自己的 quota.period；week 查询按 weekKey 匹配（修掉原来恒为 0 的 bug）
    const items = health.progressList(healthList, records, args.period, today);
    return JSON.stringify({ items });
  }

  async function mcpListIncomplete() {
    const completions = await readCompletions();
    const items = Array.isArray(completions.items) ? completions.items : [];
    const all = await store.loadAll();
    const remMap = new Map(all.reminders.map((r) => [r.id, r]));
    const today = engine.localToday();
    const out = items
      .filter((i) => i && i.state === 'missed')
      .map((i) => ({
        reminderId: i.reminderId,
        name: remMap.get(i.reminderId)?.name || i.reminderId,
        dueDate: i.dueDate || '',
        state: i.state,
        daysOverdue: i.dueDate ? Math.max(0, engine.diffDays(today, i.dueDate)) : 0,
      }));
    return JSON.stringify({ items: out });
  }

  // 批次 C15：支持 filePath（本机图片绝对路径，服务端直接读文件，快且不占模型上下文）；dataBase64 兜底保留
  async function mcpAttachReminderPhoto(args) {
    const reminderId = mcpStringArg(args, 'reminderId');
    const { reminders } = await store.loadAll();
    const reminder = reminders.find((r) => r.id === reminderId);
    if (!reminder) throw new HttpError(404, `提醒不存在：${reminderId}`);
    const filePath = typeof args.filePath === 'string' ? args.filePath.trim() : '';
    let buffer;
    let mime;
    let name;
    if (filePath) {
      // filePath 优先：只接受绝对路径（Windows 盘符 / UNC / POSIX），同时传了 dataBase64 也忽略
      if (!/^[A-Za-z]:[\\/]/.test(filePath) && !/^\\\\/.test(filePath) && !filePath.startsWith('/')) {
        throw new HttpError(400, '请填写本机图片文件的完整路径（filePath）；如果图片不在本机或读不到，请改用 dataBase64 上传');
      }
      const inferredMime = photoMimeFromPath(filePath);
      if (!inferredMime) throw new HttpError(400, '仅支持 JPG / PNG / WebP / GIF / BMP 图片');
      const explicitMime = String(args.mime || '').trim().toLowerCase();
      if (explicitMime && !ALLOWED_MIME.includes(explicitMime)) {
        throw new HttpError(400, '仅支持 JPG / PNG / WebP / GIF / BMP 图片');
      }
      // 显式传了合法 mime 就用显式值，省略/空则用扩展名推断值
      mime = explicitMime || inferredMime;
      let st;
      try {
        st = statSync(filePath);
      } catch {
        throw new HttpError(400, `文件不存在：${filePath}（若图片不在本服务所在电脑上，请改用 dataBase64 上传）`);
      }
      if (!st.isFile()) throw new HttpError(400, `不是文件：${filePath}（请传图片文件本身的路径，或改用 dataBase64 上传）`);
      if (st.size > MAX_PHOTO_BYTES) throw new HttpError(400, '单张照片不能超过 8 MB');
      if (st.size === 0) throw new HttpError(400, '图片内容为空');
      try {
        buffer = readFileSync(filePath);
      } catch (err) {
        throw new HttpError(400, `文件无法读取：${err?.message || err}（请检查路径与权限，或改用 dataBase64 上传）`);
      }
      if (!buffer.length) throw new HttpError(400, '图片内容为空');
      if (buffer.length > MAX_PHOTO_BYTES) throw new HttpError(400, '单张照片不能超过 8 MB');
      // 批次 C15/C16：显式传了 name 就用它；不传时取干净的附件名（去掉随机前缀，普通长文件名截短）
      const explicitName = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : '';
      name = (explicitName || photoDisplayNameFromPath(filePath)).slice(0, 80) || '照片';
    } else {
      let b64 = String(args.dataBase64 || '');
      const comma = b64.indexOf(',');
      if (b64.startsWith('data:') && comma > 0) b64 = b64.slice(comma + 1);
      b64 = b64.replace(/\s+/g, '');
      if (!b64) throw new HttpError(400, '请提供本机图片文件路径 filePath，或图片 base64（dataBase64）');
      mime = String(args.mime || '').toLowerCase();
      if (!ALLOWED_MIME.includes(mime)) throw new HttpError(400, '仅支持 JPG / PNG / WebP / GIF / BMP 图片');
      if (!/^[A-Za-z0-9+/=_-]+$/.test(b64)) throw new HttpError(400, '图片内容不是有效的 base64');
      try {
        buffer = Buffer.from(b64, 'base64');
      } catch {
        throw new HttpError(400, '图片内容不是有效的 base64');
      }
      if (!buffer.length) throw new HttpError(400, '图片内容为空');
      if (buffer.length > MAX_PHOTO_BYTES) throw new HttpError(400, '单张照片不能超过 8 MB');
      name = args.name;
    }
    // 数量上限 / 标签归一 / 加密写盘 / 写入 reminders.json / 广播，统一走共享 helper
    const meta = await saveReminderPhoto(reminders, reminder, {
      buffer,
      mime,
      label: args.label,
      name,
    });
    return JSON.stringify({
      ok: true,
      reminderId: reminder.id,
      photoId: meta.id,
      name: meta.name,
      size: meta.size,
    });
  }

  async function mcpCreateRemindersBatch(args) {
    const items = Array.isArray(args.items) ? args.items : [];
    if (!items.length) throw new HttpError(400, '参数 items 为空');
    if (items.length > 200) throw new HttpError(400, '单次最多创建 200 条提醒');
    const created = [];
    const failed = [];
    for (const item of items) {
      const name = String(item?.name || '').trim() || '(unnamed)';
      try {
        const out = await mcpCreateReminder(item);
        const parsed = JSON.parse(out);
        created.push({ name, id: parsed.id || parsed.reminderId });
      } catch (err) {
        failed.push({ name, error: translateServerErrorToEn(String(err?.message || err)).slice(0, 200) });
      }
    }
    return JSON.stringify({ ok: failed.length === 0, created, failed });
  }

  // 记录 #7：读取已录入的节假日现状（只读，不修改数据）
  async function mcpGetHolidays(args) {
    const { holidays } = await store.loadAll();
    const allYears = holidays && holidays.years && typeof holidays.years === 'object' ? holidays.years : {};
    const hasYear = args.year !== undefined && args.year !== null && args.year !== '';
    if (hasYear && !Number.isInteger(args.year)) throw new HttpError(400, '参数 year 必须是整数年份，如 2026');
    const years = {};
    for (const [key, entry] of Object.entries(allYears)) {
      if (!entry || typeof entry !== 'object') continue;
      if (hasYear && Number(key) !== args.year) continue;
      years[key] = {
        year: Number.isInteger(entry.year) ? entry.year : Number(key),
        holidays: Array.isArray(entry.holidays) ? entry.holidays : [],
        workdays: Array.isArray(entry.workdays) ? entry.workdays : [],
        confirmed: entry.confirmed === true,
        updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : '',
        sourceUrl: typeof entry.sourceUrl === 'string' ? entry.sourceUrl : '',
        // 批次 C18：国家/地区（旧数据无该字段 → 默认「中国」）
        country: typeof entry.country === 'string' && entry.country.trim() ? entry.country : '中国',
      };
    }
    const today = engine.localToday();
    const currentYear = Number(today.slice(0, 4));
    const nextYear = currentYear + 1;
    const missingStatutory = {};
    for (const [key, entry] of Object.entries(years)) {
      // 批次 C18：缺失 7 类法定假日只对中国大陆年份计算，非中国年份不放
      if (!isChinaCountry(entry.country)) continue;
      const names = new Set(entry.holidays.map((h) => (h && typeof h.name === 'string' ? h.name : '')).filter(Boolean));
      const missing = engine.STATUTORY_HOLIDAY_NAMES.filter((n) => !names.has(n));
      if (missing.length) missingStatutory[key] = missing;
    }
    return JSON.stringify({
      ok: true,
      years,
      currentYear,
      nextYear,
      currentConfirmed: allYears[String(currentYear)]?.confirmed === true,
      nextConfirmed: allYears[String(nextYear)]?.confirmed === true,
      missingStatutory,
    });
  }

  // 记录 #7：录入某一年的节假日安排（整年覆盖；校验与 REST PUT /api/holidays/:year 共用 applyHolidayYear）
  async function mcpImportHolidays(args) {
    const year = args.year;
    if (!Number.isInteger(year)) throw new HttpError(400, '参数 year 必填，且必须是整数年份，如 2026');
    const { yearData, missingStatutory } = await applyHolidayYear(year, args);
    return JSON.stringify({
      ok: true,
      year: yearData.year,
      holidays: yearData.holidays.length,
      workdays: yearData.workdays.length,
      confirmed: yearData.confirmed,
      missingStatutory,
      sourceUrl: yearData.sourceUrl,
      // 批次 C18：国家/地区（未指定/旧数据默认「中国」）
      country: yearData.country || '中国',
    });
  }

  // 记录 #15：归档 / 取消归档提醒（不提供删除；彻底删除请引导用户在界面自行操作）
  async function mcpArchiveReminder(args) {
    const id = typeof args.id === 'string' ? args.id.trim() : '';
    if (!id) throw new HttpError(400, '参数 id 必填（提醒 id 可从 list_reminders 获取）');
    const archived = args.archived === undefined || args.archived === null ? true : !!args.archived;
    const out = await applyReminderArchive(id, archived);
    return JSON.stringify({ ok: true, id: out.id, status: out.status });
  }

  // 记录 #16：返回打开 UI 所需连接信息与两套启动步骤（只读：不写文件、不启动隧道、不输出令牌值）
  async function mcpGetUiLaunchInfo() {
    const { settings } = await store.loadAll();
    const eff = effectiveRemoteConfig(settings);
    const actualPort = portOr(listeningPort, 8787);
    const tokenRequired = !!API_TOKEN;
    const tokenHint = '从环境变量 WANNENG_API_TOKEN 读取的值';
    const launchPlatforms = buildLaunchPlatforms({ actualPort, eff, tokenRequired });
    const localSteps = [
      `1. 确保万能提醒服务正在本机运行（当前监听端口 ${actualPort}）。`,
      '2. 直接在浏览器打开下面的地址（uiUrlTemplate 中的 {query} 留空）。',
    ];
    if (tokenRequired) {
      localSteps.push(
        `3. 访问令牌：在地址后追加 ?token=<${tokenHint}>（由脚本运行时读取并拼接，不要把令牌值写死在脚本里；bat 里写 set "T=%WANNENG_API_TOKEN%"）。`,
      );
    }
    const cloudConfigured = !!(eff.host && eff.user);
    const localForward = `${eff.localPort}:127.0.0.1:${actualPort}`;
    const sshCommand = `ssh -N -p ${eff.sshPort} -L ${localForward} ${
      cloudConfigured ? `${eff.user}@${eff.host}` : '<用户>@<主机>'
    }`;
    const cloudSteps = [];
    if (!cloudConfigured) {
      cloudSteps.push(
        '尚未配置云端连接：请让用户在万能提醒设置页的「云端连接」里填写主机与 ssh 用户（或设置本机 remote.json / 环境变量 WANNENG_REMOTE_HOST、WANNENG_REMOTE_USER）。',
      );
    }
    cloudSteps.push(
      `1. 起 SSH 隧道：${sshCommand}`,
      `2. 等本地端口 ${eff.localPort} 进入 LISTENING（bat 里可用 netstat 轮询）。`,
      `3. 在浏览器打开下面的地址：http://127.0.0.1:${eff.localPort}/dashboard${
        tokenRequired ? `?token=<${tokenHint}>` : ''
      }。`,
      tokenRequired
        ? '4. 令牌按 tokenSource 在运行时读取环境变量 WANNENG_API_TOKEN，不要写死在脚本里（bat 里写 set "T=%WANNENG_API_TOKEN%"）。'
        : '4. 当前未启用访问令牌（未设置 WANNENG_API_TOKEN），无需在脚本里放令牌；日后启用时应在运行时读取环境变量 WANNENG_API_TOKEN，不要写死在脚本里。',
      '5. 本工具不写任何文件：请由 agent 用本地文件能力按以上步骤生成启动脚本（.bat）。',
    );
    return JSON.stringify({
      ok: true,
      uiPath: '/dashboard',
      // 批次 C27：用户界面语言（en 英文界面 / zh 中文界面），用于决定给中文还是英文批量模板
      uiLang: settings.uiLang === 'zh' ? 'zh' : 'en',
      recommended: eff.deployment.mode,
      tokenRequired,
      ...(tokenRequired ? { tokenSource: { kind: 'env', name: 'WANNENG_API_TOKEN' } } : {}),
      platformSupport: launchPlatforms.platformSupport,
      dataRoot: store.dataRoot,
      listenPort: actualPort,
      localPort: eff.localPort,
      modes: [
        {
          id: 'local',
          when: '服务就运行在本机时',
          uiUrlTemplate: `http://127.0.0.1:${actualPort}/dashboard{query}`,
          needsTunnel: false,
          steps: localSteps,
          platforms: launchPlatforms.local,
        },
        {
          id: 'cloud',
          when: '服务运行在云端时（推荐）',
          uiUrlTemplate: `http://127.0.0.1:${eff.localPort}/dashboard{query}`,
          needsTunnel: true,
          tunnel: {
            host: eff.host || null,
            user: eff.user || null,
            sshPort: eff.sshPort,
            localPort: eff.localPort,
            remotePort: actualPort,
            localForward,
          },
          steps: cloudSteps,
          platforms: launchPlatforms.cloud,
        },
      ],
    });
  }

  // 批次 C21：写入云端连接参数（等同设置页「云端连接」卡片的保存；与 REST PUT /api/remote 共用 applyRemoteConnection）
  async function mcpSetRemoteConnection(args) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw new HttpError(400, '参数需为一个对象');
    }
    const fields = ['mode', 'host', 'user', 'sshPort', 'localPort', 'remotePort'];
    if (!fields.some((k) => has(args, k))) {
      throw new HttpError(400, '至少提供一个要修改的字段：mode / host / user / sshPort / localPort / remotePort');
    }
    const out = await applyRemoteConnection(args);
    const { settings } = await store.loadAll();
    const eff = effectiveRemoteConfig(settings);
    return JSON.stringify({
      ok: true,
      remote: out.remote,
      deployment: out.deployment,
      envOverride: eff.envOverride,
    });
  }

  const mcpToolHandlers = {
    list_reminders: mcpListReminders,
    get_reminder: mcpGetReminder,
    create_reminder: mcpCreateReminder,
    update_reminder: mcpUpdateReminder,
    preview_note: mcpPreviewNote,
    list_reminder_photos: mcpListReminderPhotos,
    get_reminder_photo: mcpGetReminderPhoto,
    set_reminder_data_file: mcpSetReminderDataFile,
    set_reminder_data_source: mcpSetReminderDataSource,
    list_due_reminders: mcpListDueReminders,
    ack_delivery: mcpAckDelivery,
    check_in: mcpCheckIn,
    complete_reminder: mcpCompleteReminder,
    get_health_progress: mcpGetHealthProgress,
    list_incomplete: mcpListIncomplete,
    attach_reminder_photo: mcpAttachReminderPhoto,
    create_reminders_batch: mcpCreateRemindersBatch,
    get_holidays: mcpGetHolidays,
    import_holidays: mcpImportHolidays,
    archive_reminder: mcpArchiveReminder,
    get_ui_launch_info: mcpGetUiLaunchInfo,
    set_remote_connection: mcpSetRemoteConnection,
  };

  async function dispatchMcpMethod(method, params) {
    if (method === 'initialize') {
      const protocolVersion =
        typeof params.protocolVersion === 'string' && params.protocolVersion ? params.protocolVersion : '2025-03-26';
      return {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
        instructions: MCP_INSTRUCTIONS,
      };
    }
    if (method === 'ping') return {};
    if (method === 'tools/list')
      return {
        tools: MCP_TOOL_DEFINITIONS.map((t) => ({
          ...t,
          description: `${t.description || ''}${MCP_LANGUAGE_RULE}`,
        })),
      };
    if (method === 'tools/call') {
      const name = typeof params.name === 'string' ? params.name : '';
      const handler = has(mcpToolHandlers, name) ? mcpToolHandlers[name] : null;
      if (!handler) throw new McpRpcError(-32602, `未知工具：${name}`);
      const args =
        params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {};
      try {
        const out = await handler(args);
        if (out && typeof out === 'object' && Array.isArray(out.content)) {
          return { content: out.content, isError: out.isError === true };
        }
        return { content: [{ type: 'text', text: String(out) }], isError: false };
      } catch (err) {
        // 批次 C35：MCP 路径报错统一转英文（REST 路径文案保持中文不动）
        const raw = err instanceof HttpError ? err.message : `工具执行失败：${err?.message || err}`;
        return { content: [{ type: 'text', text: translateServerErrorToEn(raw) }], isError: true };
      }
    }
    throw new McpRpcError(-32601, `未知方法：${method}`);
  }

  // 处理单条 JSON-RPC 消息；无 id 的通知返回 null（不响应）
  async function handleMcpMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: translateServerErrorToEn('无效请求') } };
    }
    if (!has(msg, 'id')) return null;
    const id = msg.id;
    if (typeof msg.method !== 'string' || !msg.method) {
      return { jsonrpc: '2.0', id, error: { code: -32600, message: translateServerErrorToEn('无效请求：缺少 method') } };
    }
    const params = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? msg.params : {};
    try {
      const result = await dispatchMcpMethod(msg.method, params);
      return { jsonrpc: '2.0', id, result };
    } catch (err) {
      if (err instanceof McpRpcError) {
        return { jsonrpc: '2.0', id, error: { code: err.code, message: translateServerErrorToEn(err.message) } };
      }
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: translateServerErrorToEn(`内部错误：${err?.message || err}`) },
      };
    }
  }

  async function handleMcp(req, res, method) {
    if (method !== 'POST') {
      const body = JSON.stringify({ error: 'method_not_allowed' });
      res.writeHead(405, {
        allow: 'POST',
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(body),
      });
      res.end(body);
      return;
    }
    let payload;
    try {
      // 用较大上限：attach_reminder_photo 的图片 base64 可达 ~11MB（8MB 原图），与 REST 上传保持一致
      payload = await jsonBody(req, MAX_UPLOAD_JSON);
    } catch (err) {
      if (err instanceof HttpError && err.status === 400) {
        json(res, 200, { jsonrpc: '2.0', id: null, error: { code: -32700, message: '解析错误' } });
        return;
      }
      throw err;
    }
    const isBatch = Array.isArray(payload);
    const messages = isBatch ? payload : [payload];
    const responses = [];
    for (const msg of messages) {
      const response = await handleMcpMessage(msg);
      if (response) responses.push(response);
    }
    if (!responses.length) {
      res.writeHead(202, { 'cache-control': 'no-store', 'content-length': 0 });
      res.end();
      return;
    }
    json(res, 200, isBatch ? responses : responses[0]);
  }

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://miniapp.local');
    const pathname = url.pathname;
    const method = req.method || 'GET';

    // 令牌模式：/dashboard?token=xx 换成 HttpOnly cookie 后跳回 /dashboard
    const qt = String(url.searchParams.get('token') || '').trim();
    if (API_TOKEN && qt && (pathname === '/' || pathname === '/dashboard')) {
      res.writeHead(302, {
        'set-cookie': `wn_token=${API_TOKEN}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`,
        location: '/dashboard',
        'cache-control': 'no-store',
      });
      res.end();
      return;
    }
    if (API_TOKEN && (pathname === MCP_PATH || pathname.startsWith('/api/')) && !tokenAuthorized(req)) {
      throw new HttpError(401, '缺少或无效的访问令牌');
    }
    if (pathname === MCP_PATH) {
      await handleMcp(req, res, method);
      return;
    }
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, method, pathname);
      return;
    }
    if (method === 'GET' || method === 'HEAD') {
      await serveStatic(res, pathname, method);
      return;
    }
    throw new HttpError(405, '不支持的请求方法');
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      const status = err instanceof HttpError ? err.status : 500;
      if (status >= 500 && !(err instanceof HttpError)) {
        context.logger?.error?.('miniapp.request.failed', { message: String(err?.message || err) });
      }
      if (res.headersSent) {
        try {
          res.end();
        } catch {
          /* ignore */
        }
        return;
      }
      if (status === 413) {
        res.writeHead(413, { 'content-type': 'application/json; charset=utf-8', connection: 'close' });
        res.end(JSON.stringify({ error: err.message }));
        return;
      }
      json(res, status, { error: status >= 500 && !(err instanceof HttpError) ? '服务器内部错误' : err.message });
    });
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(context.listen.port, context.listen.host, () => {
      server.off('error', onError);
      resolve();
    });
  });
  const actualPort = server.address()?.port ?? context.listen.port;
  listeningPort = actualPort;
  context.logger?.info?.('miniapp.runtime.listening', { port: actualPort });

  let disposal;
  const dispose = () => {
    if (disposal) return disposal;
    for (const res of sseClients) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
    sseClients.clear();
    disposal = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
    return disposal;
  };
  const onAbort = () => {
    void dispose().catch(() => undefined);
  };
  context.signal?.addEventListener('abort', onAbort, { once: true });
  if (context.signal?.aborted) await dispose();

  return { dispose, port: actualPort };
}
