import { safeSample, validateDiagnosticDraft as validateDiagnosticDraftCore } from './contracts.js';

const buffer = [];
const MAX_BUFFER = 60;
let sentCount = 0;
let failedCount = 0;

// 客户端诊断：结构化条目先留在内存（便于当场读取），再用 keepalive 请求写入本地日志文件。
// 控制台一律用 warn/info，不用 error，避免宿主的错误统计把“已记录但已处理”的失败当成页面异常。
const FAILURE_TEXT = {
  AGENT_RESULT_INVALID: 'AI 返回的结果格式不对，已记录日志；可以重试，反复出现请查看诊断日志。',
  AGENT_EVENT_INVALID: 'AI 返回的中间事件格式不对，已跳过这一段并记录日志。',
  API_RESPONSE_INVALID: '本地服务返回的内容不是有效 JSON，已记录日志；请稍后重试。',
  API_RESPONSE_EMPTY: '本地服务没有返回内容，已记录日志；请稍后重试。',
  NETWORK_TIMEOUT: '这次等待超时了，可能是模型或检索较慢；当前内容已保留，请稍后重试。',
  NETWORK_ERROR: '连接本地服务失败，可能服务已停止或断开；内容已尽量保存，重试即可。',
  search_unavailable: '还没有接入可用的检索服务（需要宿主授权搜索插件），可以先手动添加素材。',
  search_failed: '检索没有完成，可能是搜索插件或网络较慢；已记录日志，可稍后重试。',
  search_result_invalid: '检索结果格式不完整，异常条目已跳过并记录日志。',
  no_results: '这次没有找到可用的近期案例，可以换个主题或时间范围。',
  generation_unavailable: '自动提炼能力还没接入，已有列表保持不变。',
};

const SECRET_PATTERNS = [
  [/[Bb]earer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer [REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, '[REDACTED]'],
  [/([?&](?:token|access_token|api_key|apikey|key|sig|signature|password)=)[^&\s"']+/gi, '$1[REDACTED]'],
  [/\b(api[_-]?key|access[_-]?token|token|secret|password|authorization|cookie)\b\s*[:=]\s*["']?[^\s"',;]{4,}/gi, '$1=[REDACTED]'],
];

export function redactText(value, limit = 1000) {
  let text = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
  for (const [pattern, replacement] of SECRET_PATTERNS) text = text.replace(pattern, replacement);
  return text.slice(0, limit);
}

export const FAILURE_TEXTS = FAILURE_TEXT;

export function describeFailure(error, fallback = '操作没有完成，请稍后重试。') {
  const code = error && typeof error === 'object' ? error.code : '';
  if (code && FAILURE_TEXT[code]) return FAILURE_TEXT[code];
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (message && /[\u4e00-\u9fa5]/.test(message)) return message;
  if (message && /(unexpected token|json|failed to fetch|networkerror|load failed)/i.test(message)) {
    return '请求没有顺利完成（' + message.slice(0, 120) + '），已记录日志，请稍后重试。';
  }
  return fallback;
}

function postDiagnostic(entry) {
  try {
    const request = window.fetch('/api/diagnostics', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entry }),
      keepalive: true,
    });
    request.then((response) => {
      if (response.ok) sentCount += 1;
      else failedCount += 1;
    }).catch(() => { failedCount += 1; });
  } catch {
    failedCount += 1;
  }
}

export function recordClientDiagnostic(draft) {
  const entry = {
    level: draft && draft.level ? draft.level : 'error',
    event: draft && draft.event ? String(draft.event) : '',
    code: redactText(draft && draft.code, 100),
    message: redactText(draft && draft.message, 1000),
    detail: redactText(draft && draft.detail, 2000),
    stage: redactText(draft && draft.stage, 80),
    status: draft && draft.status !== undefined ? draft.status : null,
    durationMs: draft && Number.isFinite(Number(draft.durationMs)) ? Math.round(Number(draft.durationMs)) : null,
    provider: redactText(draft && draft.provider, 100),
    model: redactText(draft && draft.model, 100),
    requestId: redactText(draft && draft.requestId, 100),
    caseId: redactText(draft && draft.caseId, 100),
    issues: draft && Array.isArray(draft.issues) ? draft.issues.slice(0, 12).map((issue) => redactText(issue, 300)) : [],
    sample: redactText(draft && draft.sample !== undefined ? safeSample(draft.sample, 500) : '', 500),
    ts: new Date().toISOString(),
  };
  const check = validateDiagnosticDraft(entry);
  if (!check.ok) {
    console.warn('[xhs-os] diagnostics.invalid', check.issues.join(','));
    return { ok: false, issues: check.issues };
  }
  buffer.push(entry);
  if (buffer.length > MAX_BUFFER) buffer.shift();
  const line = { event: entry.event, code: entry.code, stage: entry.stage, durationMs: entry.durationMs };
  if (entry.level === 'error') console.warn('[xhs-os] ' + entry.event, line, entry.issues.length ? entry.issues : '');
  else console.info('[xhs-os] ' + entry.event, line, entry.issues.length ? entry.issues : '');
  postDiagnostic(entry);
  return { ok: true, entry };
}

export function validateDiagnosticDraft(entry) {
  return validateDiagnosticDraftCore(entry);
}

export function getClientDiagnostics() {
  return { entries: buffer.slice(), sentCount, failedCount };
}
