// config-backup.mjs：配置备份的唯一事实源（字段白名单 / schemaVersion / 校验 / 序列化）。
//
// 口径：只备份「配置」，不备份 cookie / 登录态 / 令牌 / 账号凭据 / 本机路径 /
// 运行态（绑定、任务、日志）。
//
// 因此 state.json 里每个可持久化字段都必须在下表归类，导出只取 kind === 'preference' 的字段：
// 漏归类的字段不会被静默带出（fail-closed），并会在 tests/config-backup.test.mjs 里变红。
// 白名单、校验与 schemaVersion 只有这一份：导出、导入、测试都从这里取，server 与 client
// 不各写一套。校验尽量复用既有实现（normalizeKeywordReply / normalizeModelSelection /
// prepareMessages），不另写一套规则。
import { IDENTITY_DEFS, isKnownIdentity } from './identity.mjs';
import { normalizeKeywordReply } from './keyword-reply.mjs';
import { normalizeModelSelection } from './ai-reply.mjs';
import { prepareMessages } from './tasks.mjs';
import { isOk } from './result.mjs';

// 备份格式版本：常量单点定义。任何字段增删都要递增它，并让旧版本文件被明确拒绝。
export const BACKUP_SCHEMA_VERSION = 1;

// 字段归类：只有 preference 进备份；其余四类永远不导出、也不接受导入。
// credential 当前在 state.json 里为空（登录态存在浏览器分区，不落 state），但保留这一类，
// 并让测试断言「凭据键零导出」，防止以后有人把 token 写进配置。
export const FIELD_KIND = Object.freeze({
  PREFERENCE: 'preference',
  CREDENTIAL: 'credential',
  RUNTIME: 'runtime',
  SESSION: 'session',
  INTERNAL: 'internal',
  IDENTITY: 'identity',
});

export const KIND_LABELS = Object.freeze({
  preference: '用户偏好',
  credential: '凭据',
  runtime: '运行态',
  session: '场次数据',
  internal: '内部开关',
  identity: '账号标识',
});

// 持久化字段分类表。scope=ai 指 configs.ai；scope=account 指 configs['身份::账号'] 下的子对象。
// path 用点号表示嵌套（如 comment.scheduler.interval）。
export const CONFIG_FIELDS = Object.freeze([
  // ===== AI 自动回复：configs.ai =====
  { scope: 'ai', path: 'autoSend', kind: 'preference', type: 'boolean', label: '自动发送' },
  { scope: 'ai', path: 'model', kind: 'preference', type: 'model', label: '模型选择' },
  { scope: 'ai', path: 'prompt', kind: 'preference', type: 'string', max: 4000, label: '回复提示词' },
  { scope: 'ai', path: 'triggerKeywords', kind: 'preference', type: 'stringList', label: '触发关键词' },
  { scope: 'ai', path: 'excludeKeywords', kind: 'preference', type: 'stringList', label: '排除关键词' },
  { scope: 'ai', path: 'keywordReply', kind: 'preference', type: 'keywordReply', label: '关键词固定话术' },
  { scope: 'ai', path: 'perMinute', kind: 'preference', type: 'integer', min: 1, max: 30, label: '每分钟回复条数' },
  { scope: 'ai', path: 'maxConcurrent', kind: 'preference', type: 'integer', min: 1, max: 10, label: '并发生成数' },
  // AI 是否正在运行属于运行态：导出它等于把「上次是否开着」当配置，导入它等于绕过启停授权。
  { scope: 'ai', path: 'enabled', kind: 'runtime', label: 'AI 是否已启动' },
  // 绑定的是「哪一条中控台会话」：换机/换号必然失效，且属于运行态。
  { scope: 'ai', path: 'bind', kind: 'runtime', label: 'AI 绑定的中控台会话' },
  // 生成用的会话 id 只在内存（ai-reply 的 this.sessionId），不落 state；列在此处说明边界。
  { scope: 'ai', path: 'sessionId', kind: 'runtime', label: 'AI 生成会话 id（仅内存）' },

  // ===== 账号作用域：configs['身份::账号'] =====
  { scope: 'account', path: 'popup.loopMode', kind: 'preference', type: 'enum', values: ['sequential', 'single', 'random'], label: '轮播模式' },
  { scope: 'account', path: 'popup.displayMs', kind: 'preference', type: 'integer', min: 300, max: 3600000, label: '讲解时长（毫秒）' },
  { scope: 'account', path: 'popup.gapMs', kind: 'preference', type: 'integer', min: 0, max: 3600000, label: '讲解空档（毫秒）' },
  // 商品队列只对「同一场直播」的序号有效，且带商品名/商品 ID：属于场次数据，不进备份。
  { scope: 'account', path: 'popup.goodsItems', kind: 'session', label: '商品队列（含商品名）' },
  { scope: 'account', path: 'popup.goodsSequences', kind: 'session', label: '商品序号表（仅同场有效）' },

  { scope: 'account', path: 'comment.messages', kind: 'preference', type: 'messages', label: '自动发言话术' },
  { scope: 'account', path: 'comment.scheduler.interval', kind: 'preference', type: 'integer', min: 1, max: 86400000, label: '发言间隔（毫秒）' },
  { scope: 'account', path: 'comment.random', kind: 'preference', type: 'boolean', label: '随机顺序' },
  { scope: 'account', path: 'comment.extraSpaces', kind: 'preference', type: 'boolean', label: '随机空格' },

  // 绕过长度的内部开关：界面不提供，属于内部调试口，不进备份。
  { scope: 'account', path: 'comment.unlimitedLength', kind: 'internal', label: '跳过长度校验（内部开关）' },

  { scope: 'account', path: 'autoStart.enabled', kind: 'preference', type: 'boolean', label: '开播自动编排开关' },
  { scope: 'account', path: 'autoStart.autoMessage', kind: 'preference', type: 'boolean', label: '开播自动发言' },
  { scope: 'account', path: 'autoStart.autoPopup', kind: 'preference', type: 'boolean', label: '开播自动弹窗' },
  { scope: 'account', path: 'autoStart.autoReply', kind: 'preference', type: 'boolean', label: '开播自动监听' },
  { scope: 'account', path: 'autoStart.replySource', kind: 'preference', type: 'enum', values: ['control', 'compass'], label: '监听来源' },
]);

// state.json 顶层的分类：新增顶层区块必须在这里登记，否则完整性测试变红。
export const STATE_SECTIONS = Object.freeze([
  { key: 'configs', kind: 'preference', label: '配置（按字段细分，见 CONFIG_FIELDS）' },
  // 账号标识（平台账号 ID / 店铺或主播名）：不是凭据，但携带账号信息；且导入它会造出
  // 「没有登录态的账号记录」。配置键本身已带 identity::accountId，不靠它也能恢复配置。
  { key: 'accounts', kind: 'identity', label: '账号标识（平台账号 ID / 店铺或主播名）' },
  { key: 'runtime', kind: 'runtime', label: '运行态（连接 / 任务 / 绑定 / 不可逆标记 / 最近错误）' },
  { key: 'listenerState', kind: 'runtime', label: '运行态（评论流，含观众昵称与内容）' },
]);

const ACCOUNT_GROUPS = Object.freeze(['popup', 'comment', 'autoStart']);
const MAX_ACCOUNT_ID = 64;
const MAX_KEYWORD_LIST = 50;
const MAX_KEYWORD_LEN = 50;

const plainObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const trimmed = (v) => (typeof v === 'string' ? v.trim() : '');
const codePointLen = (s) => Array.from(String(s ?? '')).length;

export function fieldsOf(scope) {
  return CONFIG_FIELDS.filter((f) => f.scope === scope);
}
export function preferenceFields(scope) {
  return fieldsOf(scope).filter((f) => f.kind === FIELD_KIND.PREFERENCE);
}
export function fieldByPath(scope, path) {
  return CONFIG_FIELDS.find((f) => f.scope === scope && f.path === path);
}
function hasDeeperPath(scope, prefix) {
  return CONFIG_FIELDS.some((f) => f.scope === scope && f.path.startsWith(prefix + '.'));
}

export function getPath(obj, path) {
  let cur = obj;
  for (const k of String(path).split('.')) {
    if (!plainObject(cur) || !(k in cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}
function setPath(obj, path, value) {
  const keys = String(path).split('.');
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i];
    if (!plainObject(cur[k])) cur[k] = {};
    cur = cur[k];
  }
  cur[keys[keys.length - 1]] = value;
}
// ---- 校验：非法一律给字段级错误（带路径），绝不静默修正成「看起来能用」的值 ----
function validateValue(entry, raw, displayPath, errors) {
  const push = (msg) => { errors.push(displayPath + '：' + msg); return { ok: false }; };
  switch (entry.type) {
    case 'boolean':
      if (typeof raw !== 'boolean') return push('必须是 true / false');
      return { ok: true, value: raw };
    case 'integer':
      if (!Number.isInteger(raw)) return push('必须是整数');
      if (raw < entry.min || raw > entry.max) return push('必须是 ' + entry.min + '–' + entry.max + ' 的整数（当前 ' + raw + '）');
      return { ok: true, value: raw };
    case 'string': {
      if (typeof raw !== 'string') return push('必须是字符串');
      const v = raw.trim();
      if (codePointLen(v) > entry.max) return push('超过 ' + entry.max + ' 字（当前 ' + codePointLen(v) + ' 字）');
      return { ok: true, value: v };
    }
    case 'stringList': {
      if (!Array.isArray(raw)) return push('必须是字符串数组');
      if (raw.length > MAX_KEYWORD_LIST) return push('最多 ' + MAX_KEYWORD_LIST + ' 个（当前 ' + raw.length + ' 个）');
      const out = [];
      for (let i = 0; i < raw.length; i++) {
        if (typeof raw[i] !== 'string') return push('第 ' + (i + 1) + ' 项必须是字符串');
        const v = raw[i].trim();
        if (!v) return push('第 ' + (i + 1) + ' 项为空');
        if (codePointLen(v) > MAX_KEYWORD_LEN) return push('第 ' + (i + 1) + ' 项超过 ' + MAX_KEYWORD_LEN + ' 字');
        if (!out.includes(v)) out.push(v);
      }
      return { ok: true, value: out };
    }
    case 'enum':
      if (typeof raw !== 'string' || !entry.values.includes(raw)) return push('只接受 ' + entry.values.join(' / '));
      return { ok: true, value: raw };
    case 'model': {
      // 复用 AI 引擎自己的模型选择校验：字符串/缺字段一律拒绝，与保存配置同一口径
      const checked = normalizeModelSelection(raw);
      if (!checked.ok) return push(checked.error);
      return { ok: true, value: checked.value };
    }
    case 'keywordReply': {
      // 复用关键词固定话术的既有校验（上限 / 空值 / 归一化）
      const checked = normalizeKeywordReply(raw);
      if (!checked.ok) return push(checked.error);
      return { ok: true, value: checked.value };
    }
    case 'messages': {
      if (!Array.isArray(raw)) return push('必须是数组');
      const list = [];
      let structuralError = false;
      for (let i = 0; i < raw.length; i++) {
        const item = raw[i];
        const itemPath = displayPath + '[' + (i + 1) + ']';
        if (!plainObject(item)) { errors.push(itemPath + '：必须是对象（{ content, pinTop }）'); structuralError = true; continue; }
        const content = trimmed(item.content);
        if (!content) { errors.push(itemPath + '：content 不能为空'); structuralError = true; continue; }
        if (item.pinTop !== undefined && typeof item.pinTop !== 'boolean') { errors.push(itemPath + '：pinTop 必须是 true / false'); structuralError = true; continue; }
        list.push({ content, pinTop: item.pinTop === true });
      }
      if (structuralError) return { ok: false };
      // 条数与长度复用自动发言发送前的既有校验（50 字上限、至少一条）
      const prepared = prepareMessages({ messages: list });
      if (!isOk(prepared)) return push(prepared.error.message);
      return { ok: true, value: prepared.value.map((m) => ({ content: m.content, pinTop: m.pinTop === true })) };
    }
    default:
      return push('未知的字段类型：' + entry.type);
  }
}

// 递归读取一组字段：命中白名单就校验，非偏好一律忽略并提示，未登记字段忽略并提示。
function readGroup(scope, obj, relPath, displayPrefix, out, errors, ignored) {
  for (const [key, val] of Object.entries(obj)) {
    const path = relPath ? relPath + '.' + key : key;
    const displayPath = displayPrefix ? displayPrefix + '.' + key : key;
    const entry = fieldByPath(scope, path);
    if (entry) {
      if (entry.kind !== FIELD_KIND.PREFERENCE) {
        ignored.push(displayPath + '（' + (KIND_LABELS[entry.kind] || entry.kind) + '字段，已忽略）');
        continue;
      }
      const v = validateValue(entry, val, displayPath, errors);
      if (v.ok) setPath(out, path, v.value);
      continue;
    }
    if (plainObject(val) && hasDeeperPath(scope, path)) {
      readGroup(scope, val, path, displayPath, out, errors, ignored);
      continue;
    }
    ignored.push(displayPath + '（未知字段，已忽略）');
  }
}

/**
 * 解析并整体校验一份备份（纯函数，不改任何状态）。
 * 返回 { ok, value: { ai?, configs }, ignored, errors, code? }
 * - schemaVersion 不匹配 → code=BACKUP_VERSION_MISMATCH，直接拒绝；
 * - 字段级错误全部收集后再返回，调用方据此展示并「一个字段都不写」。
 */
export function parseBackup(raw) {
  const errors = [];
  const ignored = [];
  const done = (code) => ({ ok: false, value: null, errors, ignored, code: code || 'BACKUP_INVALID' });
  if (!plainObject(raw)) { errors.push('备份顶层必须是 JSON 对象'); return done(); }

  const version = raw.schemaVersion;
  if (!Number.isInteger(version)) { errors.push('schemaVersion：缺少版本号（必须是整数）'); return done(); }
  if (version !== BACKUP_SCHEMA_VERSION) {
    errors.push('备份文件版本 ' + version + ' 与当前版本 ' + BACKUP_SCHEMA_VERSION + ' 不匹配：请使用同版本导出的备份文件');
    return done('BACKUP_VERSION_MISMATCH');
  }
  if (typeof raw.exportedAt !== 'string' || Number.isNaN(Date.parse(raw.exportedAt))) {
    errors.push('exportedAt：导出时间缺失或不是合法时间（备份文件可能被改动过）');
  }
  if (!plainObject(raw.data)) { errors.push('data：缺少配置数据（必须是对象）'); return done(); }

  const value = { configs: {} };
  for (const [key, section] of Object.entries(raw.data)) {
    if (key === 'ai') {
      if (!plainObject(section)) { errors.push('data.ai：必须是对象'); continue; }
      const ai = {};
      readGroup('ai', section, '', 'data.ai', ai, errors, ignored);
      value.ai = ai;
      continue;
    }
    if (key === 'configs') {
      if (!plainObject(section)) { errors.push('data.configs：必须是对象'); continue; }
      for (const [scopeKey, cfg] of Object.entries(section)) {
        const scopePath = 'data.configs.' + scopeKey;
        const sep = scopeKey.indexOf('::');
        if (sep <= 0) { ignored.push(scopePath + '（不是「身份::账号」结构，已忽略）'); continue; }
        const identity = scopeKey.slice(0, sep);
        const accountId = scopeKey.slice(sep + 2);
        if (!isKnownIdentity(identity)) { ignored.push(scopePath + '（未知身份 ' + identity + '，已忽略）'); continue; }
        if (!accountId) { errors.push(scopePath + '：账号标识为空'); continue; }
        if (accountId.length > MAX_ACCOUNT_ID) { errors.push(scopePath + '：账号标识超过 ' + MAX_ACCOUNT_ID + ' 字'); continue; }
        if (!plainObject(cfg)) { errors.push(scopePath + '：必须是对象'); continue; }
        const out = {};
        for (const [group, gval] of Object.entries(cfg)) {
          const groupPath = scopePath + '.' + group;
          if (!ACCOUNT_GROUPS.includes(group)) { ignored.push(groupPath + '（未登记的配置分组，已忽略）'); continue; }
          if (!plainObject(gval)) { errors.push(groupPath + '：必须是对象'); continue; }
          readGroup('account', gval, group, groupPath, out, errors, ignored);
        }
        // 一个偏好字段都没通过校验的作用域不落地：避免造出空的 { identity::account: {} }
        if (Object.keys(out).length) value.configs[scopeKey] = out;
      }
      continue;
    }
    ignored.push('data.' + key + '（未知区块，已忽略）');
  }

  if (errors.length) return done();
  return { ok: true, value, errors, ignored };
}

/**
 * 生成备份：{ schemaVersion, exportedAt, data }。
 * data 只含白名单里 kind=preference 的字段——从不整体拷贝 state，避免以后新增字段被顺手带出。
 * aiConfig 传入运行中的 AI 配置（含默认值）；不传则退回 configs.ai。
 */
export function buildBackup(state, { aiConfig, now = Date.now() } = {}) {
  const src = plainObject(state) ? state : {};
  const configs = plainObject(src.configs) ? src.configs : {};
  const aiSource = plainObject(aiConfig) ? aiConfig : (plainObject(configs.ai) ? configs.ai : {});
  const data = { ai: {}, configs: {} };
  readPreferences('ai', aiSource, '', data.ai);
  for (const key of Object.keys(configs).sort()) {
    const scopeKey = String(key);
    const sep = scopeKey.indexOf('::');
    if (sep <= 0 || !isKnownIdentity(scopeKey.slice(0, sep))) continue;
    const scopeCfg = configs[key];
    if (!plainObject(scopeCfg)) continue;
    // 直接写进同一个作用域对象：readPreferences 的 path 带分组前缀（popup.loopMode）
    const picked = {};
    for (const group of ACCOUNT_GROUPS) {
      const g = scopeCfg[group];
      if (!plainObject(g)) continue;
      readPreferences('account', g, group, picked);
    }
    if (Object.keys(picked).length) data.configs[scopeKey] = picked;
  }
  return { schemaVersion: BACKUP_SCHEMA_VERSION, exportedAt: new Date(now).toISOString(), data };
}

// 导出侧只按白名单取字段：与导入侧共用同一张表，不再维护第二份清单。
function readPreferences(scope, obj, relPath, out) {
  for (const [key, val] of Object.entries(obj)) {
    const path = relPath ? relPath + '.' + key : key;
    const entry = fieldByPath(scope, path);
    if (entry) {
      if (entry.kind === FIELD_KIND.PREFERENCE) setPath(out, path, val);
      continue;
    }
    if (plainObject(val) && hasDeeperPath(scope, path)) readPreferences(scope, val, path, out);
  }
}

const leafCount = (v) => (plainObject(v) ? Object.values(v).reduce((n, x) => n + leafCount(x), 0) : 1);

// 深合并：导入只覆盖白名单字段，保留商品队列等「不在备份内」的数据与未登记字段。
export function deepMergeConfig(base, patch) {
  const out = plainObject(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(plainObject(patch) ? patch : {})) {
    out[k] = plainObject(v) ? deepMergeConfig(out[k], v) : v;
  }
  return out;
}

/**
 * 把已校验的备份折算成「将覆盖哪些配置、各多少条」——供导入前的确认界面使用。
 * 与真正应用使用同一份 value：界面看到的与实际写入的不会出现两套口径。
 */
export function summarizeBackup(value, ignored = []) {
  const scopes = [];
  if (plainObject(value) && plainObject(value.ai)) {
    const ai = value.ai;
    const items = [];
    if (Array.isArray(ai.keywordReply)) items.push({ label: '关键词固定话术', count: ai.keywordReply.length, unit: '条' });
    if (Array.isArray(ai.triggerKeywords)) items.push({ label: '触发关键词', count: ai.triggerKeywords.length, unit: '个' });
    if (Array.isArray(ai.excludeKeywords)) items.push({ label: '排除关键词', count: ai.excludeKeywords.length, unit: '个' });
    const others = Object.keys(ai).filter((k) => !['keywordReply', 'triggerKeywords', 'excludeKeywords'].includes(k)).length;
    if (others) items.push({ label: '其他回复设置', count: others, unit: '项' });
    scopes.push({ scope: 'ai', label: 'AI 自动回复', fields: leafCount(ai), items });
  }
  const configs = plainObject(value) && plainObject(value.configs) ? value.configs : {};
  for (const [scopeKey, cfg] of Object.entries(configs)) {
    const items = [];
    if (plainObject(cfg.popup)) items.push({ label: '商品讲解参数', count: leafCount(cfg.popup), unit: '项' });
    if (plainObject(cfg.comment)) {
      const n = Array.isArray(cfg.comment.messages) ? cfg.comment.messages.length : 0;
      items.push({ label: '自动发言话术', count: n, unit: '条' });
      const rest = { ...cfg.comment };
      delete rest.messages;
      if (Object.keys(rest).length) items.push({ label: '发言节奏设置', count: leafCount(rest), unit: '项' });
    }
    if (plainObject(cfg.autoStart)) items.push({ label: '开播编排开关', count: leafCount(cfg.autoStart), unit: '项' });
    const sep = scopeKey.indexOf('::');
    const identity = sep > 0 ? scopeKey.slice(0, sep) : '';
    const accountId = sep > 0 ? scopeKey.slice(sep + 2) : scopeKey;
    const label = ((IDENTITY_DEFS[identity] && IDENTITY_DEFS[identity].fullLabel) || identity || '未知身份') + ' / ' + accountId;
    scopes.push({ scope: scopeKey, label, fields: leafCount(cfg), items });
  }
  const totalFields = scopes.reduce((n, s) => n + s.fields, 0);
  return { scopes, totalFields, ignored: Array.isArray(ignored) ? ignored.slice() : [] };
}
