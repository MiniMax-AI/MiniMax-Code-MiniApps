/**
 * 配置：白名单重建，任何字段都不会「悄悄失效」。
 *
 * errors  = 非法值（已回落默认，必须展示给用户）
 * notices = 字段缺失等提示（不算失败）
 */
export const CONFIG_SCHEMA_VERSION = 1;
export const RESET_MODES = ['manual', 'auto'];
export const RESET_WINDOWS = ['weekly', 'fiveHour'];

export const DEFAULT_RESUME_PROMPT =
  '额度已恢复，请继续被中断的工作。如果之前派了子代理：先用 task_query 看它们的状态，没跑完的用 task_append 续上（不要重开新的子代理），已经完成的不用重做。';

const clone = (value) => JSON.parse(JSON.stringify(value));

export const DEFAULT_CONFIG = Object.freeze({
  schemaVersion: CONFIG_SCHEMA_VERSION,
  // ── 续跑 ──
  autoResume: true,
  resumePrompt: DEFAULT_RESUME_PROMPT,
  /** 投递会话用的模型：<provider>/<model>。留空则用运行时默认模型。 */
  dispatchModel: 'minimax/MiniMax-M3.1-Flash',
  maxResumeAttempts: 3,
  resumeQuotaThresholdPercent: 5,
  nightWindow: Object.freeze({ enabled: false, start: '23:00', end: '07:00' }),
  // ── 巡检 ──
  // 单位是秒，默认 1800 秒（30 分钟），取值范围 1~60 分钟；这个范围在面板上用滑块调节。
  pollSeconds: 1800,
  // ── 重置卡 ──
  resetCardEnabled: true,
  /**
   * 允许连接宿主的 OAuth 租约通道，读取官方账号里的重置卡。
   * 默认关闭：它要读宿主的能力文件（cap），属于碰宿主私有数据。
   */
  cardApiEnabled: false,
  /** manual = 只生成待确认单，由人在面板点确认；auto = 自动核销，但必须先由人在面板上授权 */
  resetMode: 'manual',
  /**
   * 自动核销授权的有效期（小时）：默认 8 小时，最长 24 小时，没有「无限」这一档。
   * 授权到期自动失效，重新在面板上点一次才继续。
   */
  autoSpendGrantHours: 8,
  resetThresholdPercent: 10,
  resetCooldownMinutes: 180,
  resetWindow: 'weekly',
  /** 距自然重置不足这么多分钟就不刷卡（借 expiry-guardian 的口径） */
  skipBeforeResetMinutes: 60,
  /** 0 = 不限制；>0 时账本超过这个分钟数就当数据不完整 */
  maxLedgerAgeMinutes: 0,
  maxResetAttempts: 5,
  // ── 演练与执行器 ──
  dryRun: true,
  executor: Object.freeze({ resumeCommand: null }),
});

/** 允许从面板 / MCP 修改的键（executor 命令只能手改配置文件）。 */
export const WRITABLE_KEYS = [
  'autoResume',
  'resumePrompt',
  'dispatchModel',
  'maxResumeAttempts',
  'resumeQuotaThresholdPercent',
  'nightWindow',
  'pollSeconds',
  'resetCardEnabled',
  'cardApiEnabled',
  'resetMode',
  'autoSpendGrantHours',
  'resetThresholdPercent',
  'resetCooldownMinutes',
  'resetWindow',
  'skipBeforeResetMinutes',
  'maxLedgerAgeMinutes',
  'maxResetAttempts',
  'dryRun',
];

const MODEL_KEY_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** 窗口名归一化：别名收敛到两个合法值，未知值抛错。 */
export function normalizeWindowName(name) {
  const raw = String(name ?? '').trim();
  if (['fiveHour', 'five_hour', '5h', 'fivehour'].includes(raw)) return 'fiveHour';
  if (['weekly', 'week', '7d'].includes(raw)) return 'weekly';
  throw new Error(`未知额度窗口：${name}（只支持 weekly / fiveHour）`);
}

function pickBool(raw, key, errors, notices) {
  if (!(key in raw)) {
    notices.push(`${key} 缺失，使用默认值 ${DEFAULT_CONFIG[key]}`);
    return DEFAULT_CONFIG[key];
  }
  if (typeof raw[key] !== 'boolean') {
    errors.push(`${key} 必须是布尔值（true/false），收到 ${JSON.stringify(raw[key])}，已回落默认值 ${DEFAULT_CONFIG[key]}`);
    return DEFAULT_CONFIG[key];
  }
  return raw[key];
}

function pickPercent(raw, key, errors, notices) {
  if (!(key in raw)) {
    notices.push(`${key} 缺失，使用默认值 ${DEFAULT_CONFIG[key]}`);
    return DEFAULT_CONFIG[key];
  }
  const value = raw[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) {
    errors.push(`${key} 必须是 0-100 的数字，收到 ${JSON.stringify(value)}，已回落默认值 ${DEFAULT_CONFIG[key]}`);
    return DEFAULT_CONFIG[key];
  }
  return value;
}

function pickInt(raw, key, errors, notices, minimum = 0, maximum = null) {
  if (!(key in raw)) {
    notices.push(`${key} 缺失，使用默认值 ${DEFAULT_CONFIG[key]}`);
    return DEFAULT_CONFIG[key];
  }
  const value = raw[key];
  const range = maximum == null ? `不小于 ${minimum}` : `${minimum}-${maximum}`;
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value < minimum || (maximum != null && value > maximum)) {
    errors.push(`${key} 必须是${range}的整数，收到 ${JSON.stringify(value)}，已回落默认值 ${DEFAULT_CONFIG[key]}`);
    return DEFAULT_CONFIG[key];
  }
  return value;
}

function pickWindow(raw, key, errors, notices) {
  if (!(key in raw)) {
    notices.push(`${key} 缺失，使用默认值 ${DEFAULT_CONFIG[key]}`);
    return DEFAULT_CONFIG[key];
  }
  try {
    return normalizeWindowName(raw[key]);
  } catch (error) {
    errors.push(`${key} 非法：${error.message}；已回落默认值 ${DEFAULT_CONFIG[key]}`);
    return DEFAULT_CONFIG[key];
  }
}

function pickMode(raw, key, errors, notices) {
  if (!(key in raw)) {
    notices.push(`${key} 缺失，使用默认值 ${DEFAULT_CONFIG[key]}`);
    return DEFAULT_CONFIG[key];
  }
  if (!RESET_MODES.includes(raw[key])) {
    errors.push(`${key} 只能是 ${RESET_MODES.join(' / ')}，收到 ${JSON.stringify(raw[key])}，已回落默认值 ${DEFAULT_CONFIG[key]}`);
    return DEFAULT_CONFIG[key];
  }
  return raw[key];
}

function pickCommand(raw, key, errors) {
  if (raw == null) return null;
  if (Array.isArray(raw) && raw.length > 0 && raw.every((item) => typeof item === 'string' && item.trim())) {
    return raw.map((item) => item.trim());
  }
  errors.push(`${key} 必须是非空字符串数组（命令 + 参数），收到 ${JSON.stringify(raw)}，已忽略`);
  return null;
}

function pickPrompt(raw, key, errors, notices) {
  if (!(key in raw)) {
    notices.push(`${key} 缺失，使用默认续跑指令`);
    return DEFAULT_CONFIG[key];
  }
  const text = typeof raw[key] === 'string' ? raw[key].trim() : '';
  if (!text) {
    errors.push(`${key} 不能为空，已回落默认续跑指令`);
    return DEFAULT_CONFIG[key];
  }
  if (text.length > 2000) {
    errors.push(`${key} 超过 2000 字，已回落默认续跑指令`);
    return DEFAULT_CONFIG[key];
  }
  return text;
}

function pickModel(raw, key, errors, notices) {
  if (!(key in raw)) {
    notices.push(`${key} 缺失，使用默认值 ${DEFAULT_CONFIG[key]}`);
    return DEFAULT_CONFIG[key];
  }
  const text = typeof raw[key] === 'string' ? raw[key].trim() : null;
  if (text === null) {
    errors.push(`${key} 必须是字符串，收到 ${JSON.stringify(raw[key])}，已回落默认值 ${DEFAULT_CONFIG[key]}`);
    return DEFAULT_CONFIG[key];
  }
  if (text === '') return '';
  if (!MODEL_KEY_PATTERN.test(text)) {
    errors.push(`${key} 格式应为 <provider>/<model>，收到 ${JSON.stringify(text)}，已回落默认值 ${DEFAULT_CONFIG[key]}`);
    return DEFAULT_CONFIG[key];
  }
  return text;
}

function pickNightWindow(raw, errors, notices) {
  const key = 'nightWindow';
  if (!(key in raw)) {
    notices.push(`${key} 缺失，使用默认值（关闭，即全天）`);
    return clone(DEFAULT_CONFIG[key]);
  }
  const win = raw[key];
  if (!win || typeof win !== 'object' || Array.isArray(win)) {
    errors.push(`${key} 必须是对象，已回落默认值`);
    return clone(DEFAULT_CONFIG[key]);
  }
  const next = clone(DEFAULT_CONFIG[key]);
  if (typeof win.enabled === 'boolean') next.enabled = win.enabled;
  else if (win.enabled !== undefined) errors.push(`${key}.enabled 不是布尔值，已回落默认值`);
  for (const part of ['start', 'end']) {
    if (win[part] === undefined) continue;
    if (typeof win[part] === 'string' && TIME_PATTERN.test(win[part])) next[part] = win[part];
    else errors.push(`${key}.${part} 不是 HH:MM，已回落默认值`);
  }
  return next;
}

export function normalizeConfig(raw) {
  const errors = [];
  const notices = [];
  if (raw == null) {
    return { config: clone(DEFAULT_CONFIG), errors, notices: ['配置文件不存在或为空，已使用默认配置'] };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      config: clone(DEFAULT_CONFIG),
      errors: [`配置根节点必须是对象，收到 ${typeof raw}，已全部使用默认值`],
      notices,
    };
  }
  let executor = raw.executor;
  if (executor == null) executor = {};
  else if (typeof executor !== 'object' || Array.isArray(executor)) {
    errors.push(`executor 必须是对象，收到 ${typeof executor}，已忽略`);
    executor = {};
  }
  if (executor.resetCommand != null) {
    notices.push('executor.resetCommand 已废弃：重置卡核销只走官方通道，不再交给执行器命令');
  }
  const config = {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    autoResume: pickBool(raw, 'autoResume', errors, notices),
    resumePrompt: pickPrompt(raw, 'resumePrompt', errors, notices),
    dispatchModel: pickModel(raw, 'dispatchModel', errors, notices),
    maxResumeAttempts: pickInt(raw, 'maxResumeAttempts', errors, notices, 1, 10),
    resumeQuotaThresholdPercent: pickPercent(raw, 'resumeQuotaThresholdPercent', errors, notices),
    nightWindow: pickNightWindow(raw, errors, notices),
    pollSeconds: pickInt(raw, 'pollSeconds', errors, notices, 60, 3600),
    resetCardEnabled: pickBool(raw, 'resetCardEnabled', errors, notices),
    cardApiEnabled: pickBool(raw, 'cardApiEnabled', errors, notices),
    resetMode: pickMode(raw, 'resetMode', errors, notices),
    autoSpendGrantHours: pickInt(raw, 'autoSpendGrantHours', errors, notices, 1, 24),
    resetThresholdPercent: pickPercent(raw, 'resetThresholdPercent', errors, notices),
    resetCooldownMinutes: pickInt(raw, 'resetCooldownMinutes', errors, notices),
    resetWindow: pickWindow(raw, 'resetWindow', errors, notices),
    skipBeforeResetMinutes: pickInt(raw, 'skipBeforeResetMinutes', errors, notices),
    maxLedgerAgeMinutes: pickInt(raw, 'maxLedgerAgeMinutes', errors, notices),
    maxResetAttempts: pickInt(raw, 'maxResetAttempts', errors, notices, 1),
    dryRun: pickBool(raw, 'dryRun', errors, notices),
    executor: {
      resumeCommand: pickCommand(executor.resumeCommand, 'executor.resumeCommand', errors),
    },
  };
  return { config, errors, notices };
}

/**
 * 在现有配置上叠加改动。未知键、非法值一律抛错，绝不静默回落。
 * executor.* 不接受外部输入 —— 执行器命令只能手改配置文件。
 */
export function withOverrides(config, changes) {
  const merged = clone(config);
  for (const [key, value] of Object.entries(changes ?? {})) {
    if (value === undefined) continue;
    if (!WRITABLE_KEYS.includes(key)) {
      const error = new Error(`未知或不可写入的配置项：${key}`);
      error.code = 'CONFIG_KEY_REJECTED';
      throw error;
    }
    merged[key] = value;
  }
  const { config: next, errors } = normalizeConfig(merged);
  if (errors.length > 0) {
    const error = new Error(errors.join('；'));
    error.code = 'CONFIG_INVALID';
    throw error;
  }
  return next;
}
