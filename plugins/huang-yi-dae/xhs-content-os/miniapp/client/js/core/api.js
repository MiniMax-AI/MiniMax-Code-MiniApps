import { $, errorText } from './state.js';
import { motionEnter } from './motion.js';
import { closeDialog, showToast } from './ui.js';
import { loadItems } from '../pages/home.js';
import { loadMaterials } from '../pages/materials.js';
import { loadSkills } from '../copilot/session.js';
import { navigate } from './router.js';
import { describeFailure, recordClientDiagnostic, validateDiagnosticDraft } from './diagnostics.js';

const nativeFetch = window.fetch.bind(window);
let recoveryShown = false;

function showRecoveryOnce() {
  if (recoveryShown) return;
  recoveryShown = true;
  $('runtime-recovery').hidden = false;
  motionEnter($('runtime-recovery'), -5);
}

// 统一兜住“接口返回了 200 但不是 JSON”这类格式问题：
// 直接在 response.json 外面加一层，所有调用点都能拿到中文错误，同时把样本写进诊断日志。
function guardJsonResponse(response, path) {
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) return response;
  let samplePromise = null;
  try {
    samplePromise = response.clone().text().catch(() => '');
  } catch {
    samplePromise = null;
  }
  const originalJson = response.json.bind(response);
  response.json = async () => {
    try {
      return await originalJson();
    } catch (error) {
      let sample = '';
      if (samplePromise) {
        try { sample = (await samplePromise).slice(0, 400); } catch { sample = ''; }
      }
      recordClientDiagnostic({
        level: 'error',
        event: 'api.invalid_json',
        code: 'API_RESPONSE_INVALID',
        status: response.status,
        message: error && error.message ? error.message : 'JSON 解析失败',
        sample,
        stage: path,
      });
      const wrapped = new Error(describeFailure({ code: 'API_RESPONSE_INVALID' }));
      wrapped.code = 'API_RESPONSE_INVALID';
      wrapped.cause = error;
      throw wrapped;
    }
  };
  return response;
}

// options.timeoutMs 只用于读取类请求；上传与渲染不设超时，避免长任务被误杀。
export async function fetchWithRecovery(input, init = {}, options = {}) {
  const path = typeof input === 'string' ? input.split('?')[0] : input && input.url ? String(input.url).split('?')[0] : '';
  const requestInit = { ...init };
  const timeoutMs = Number(options.timeoutMs || requestInit.timeoutMs || 0);
  delete requestInit.timeoutMs;
  const startedAt = performance.now();
  let timer = 0;
  let timedOut = false;
  let controller = null;
  if (timeoutMs > 0 && !requestInit.signal) {
    controller = new AbortController();
    requestInit.signal = controller.signal;
    timer = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }
  try {
    const response = await nativeFetch(input, requestInit);
    if (response.status === 401) showRecoveryOnce();
    if (path.startsWith('/api/')) guardJsonResponse(response, path);
    return response;
  } catch (error) {
    if (error && error.name === 'AbortError' && !timedOut) throw error;
    showRecoveryOnce();
    const code = timedOut ? 'NETWORK_TIMEOUT' : 'NETWORK_ERROR';
    recordClientDiagnostic({
      level: 'error',
      event: timedOut ? 'api.timeout' : 'api.network_error',
      code,
      message: error && error.message ? error.message : String(error),
      stage: path,
      durationMs: performance.now() - startedAt,
    });
    const wrapped = new Error(describeFailure({ code }));
    wrapped.code = code;
    wrapped.cause = error;
    throw wrapped;
  } finally {
    if (timer) window.clearTimeout(timer);
  }
}

export async function loadWorkspaceRoot() {
  try {
    const response = await fetchWithRecovery('/api/workspace-root', { cache: 'no-store' }, { timeoutMs: 15000 });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    $('workspace-root-input').value = payload.workspace_root || '';
    $('workspace-root-button').title = '工作区：' + (payload.workspace_root || '未设置');
    if (payload.version) $('version-badge').textContent = 'v' + payload.version;
  } catch (error) {
    console.warn('工作区路径读取失败', errorText(error));
  }
}

export async function saveWorkspaceRoot(event) {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    const response = await fetchWithRecovery('/api/workspace-root', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceRoot: $('workspace-root-input').value.trim() }) }, { timeoutMs: 20000 });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    closeDialog($('workspace-root-dialog'));
    showToast('工作区已切换，正在重新加载…');
    window.setTimeout(() => window.location.reload(), 250);
  } catch (error) {
    showToast('工作区切换失败：' + errorText(error), true);
  } finally {
    button.disabled = false;
  }
}

export async function loadProjectSettings() {
  const response = await fetchWithRecovery('/api/project-settings', { cache: 'no-store' }, { timeoutMs: 15000 });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
  return payload.settings;
}

export async function saveProjectSettings(patch) {
  const response = await fetchWithRecovery('/api/project-settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  }, { timeoutMs: 15000 });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
  return payload.settings;
}
