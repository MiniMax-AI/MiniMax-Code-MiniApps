// 宿主 Agent 与本地接口的返回格式校验。
// 这些函数只判断结构，不猜测业务含义；校验失败时由调用方记录诊断并给用户通俗说明。
export const AGENT_STATUSES = ['finished', 'completed', 'success', 'error', 'aborted', 'cancelled'];
export const DISCOVERY_STATUSES = ['ready', 'empty', 'unavailable', 'failed'];
const DIAGNOSTIC_LEVELS = ['debug', 'info', 'warn', 'error'];
const DIAGNOSTIC_EVENT_RE = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;

export function safeSample(value, limit = 500) {
  if (value === undefined || value === null) return '';
  let text;
  try {
    text = typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (typeof text !== 'string') text = String(text);
  return text.length > limit ? text.slice(0, limit) + '…' : text;
}

// AI 调用最常出问题的地方：状态缺失/不认识、text 类型不对、error 结构不完整、问卷结构不对。
export function validateAgentResult(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return { ok: false, issues: ['result.not_object'] };
  }
  const issues = [];
  const status = result.status;
  if (typeof status !== 'string' || !status.trim()) issues.push('status.missing');
  else if (!AGENT_STATUSES.includes(status)) issues.push('status.unexpected:' + status);
  if (result.text !== undefined && result.text !== null && typeof result.text !== 'string') issues.push('text.not_string');
  if (result.sessionId !== undefined && result.sessionId !== null && typeof result.sessionId !== 'string') issues.push('sessionId.not_string');
  if (status === 'error') {
    if (!result.error || typeof result.error !== 'object' || Array.isArray(result.error)) issues.push('error.not_object');
    else if (typeof result.error.code !== 'string' || !result.error.code) issues.push('error.code.missing');
  }
  if (result.pendingQuestion !== undefined && result.pendingQuestion !== null) {
    const question = result.pendingQuestion;
    if (!question || typeof question !== 'object' || Array.isArray(question)) issues.push('pendingQuestion.not_object');
    else if (!Array.isArray(question.questions)) issues.push('pendingQuestion.questions.missing');
  }
  return { ok: issues.length === 0, issues };
}

export function validateDiscoveryBatch(batch) {
  if (!batch || typeof batch !== 'object' || Array.isArray(batch)) return { ok: false, issues: ['batch.not_object'] };
  const issues = [];
  if (typeof batch.id !== 'string' || !batch.id) issues.push('id.missing');
  if (!DISCOVERY_STATUSES.includes(batch.status)) issues.push('status.unexpected:' + safeSample(batch.status, 40));
  if (batch.status === 'ready') {
    if (!Array.isArray(batch.candidates)) issues.push('candidates.missing');
    else {
      batch.candidates.forEach((candidate, index) => {
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
          issues.push('candidates[' + index + '].not_object');
          return;
        }
        if (typeof candidate.id !== 'string' || !candidate.id) issues.push('candidates[' + index + '].id.missing');
        if (typeof candidate.title !== 'string' || !candidate.title) issues.push('candidates[' + index + '].title.missing');
        if (typeof candidate.url !== 'string' || !/^https?:\/\//i.test(candidate.url)) issues.push('candidates[' + index + '].url.invalid');
      });
    }
  }
  return { ok: issues.length === 0, issues: issues.slice(0, 12) };
}

export function validateDiagnosticDraft(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { ok: false, issues: ['entry.not_object'] };
  const issues = [];
  if (!DIAGNOSTIC_LEVELS.includes(entry.level)) issues.push('level.invalid');
  if (typeof entry.event !== 'string' || !entry.event || entry.event.length > 80 || !DIAGNOSTIC_EVENT_RE.test(entry.event)) issues.push('event.invalid');
  if (entry.issues !== undefined) {
    if (!Array.isArray(entry.issues)) issues.push('issues.not_array');
    else if (entry.issues.length > 12) issues.push('issues.too_many');
    else if (entry.issues.some((issue) => typeof issue !== 'string')) issues.push('issues.not_string');
  }
  if (entry.durationMs !== undefined && entry.durationMs !== null && !Number.isFinite(Number(entry.durationMs))) issues.push('durationMs.not_number');
  return { ok: issues.length === 0, issues };
}
