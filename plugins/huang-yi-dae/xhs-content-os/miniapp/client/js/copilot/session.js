import { $, copilot, createEl, errorText, state } from '../core/state.js';
import { fetchWithRecovery } from '../core/api.js';
import { showToast } from '../core/ui.js';
import { renderCopilot } from './ui.js';
import { recordClientDiagnostic } from '../core/diagnostics.js';
import { buildInterviewPrompt } from './interview.js';

export function newId(prefix) {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') return `${prefix}-${window.crypto.randomUUID()}`;
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function normalizeMessage(message, index) {
  return {
    id: typeof message?.id === 'string' && message.id ? message.id : `restored-${index}`,
    role: message?.role === 'user' ? 'user' : 'assistant',
    content: String(message?.content ?? ''),
    createdAt: typeof message?.createdAt === 'string' ? message.createdAt : new Date().toISOString()
  };
}

export function copilotSnapshot() {
  return {
    rootSessionId: copilot.rootSessionId,
    messages: copilot.messages.map(({ id, role, content, createdAt }) => ({ id, role, content, createdAt })),
    mode: copilot.mode,
    unsettled: copilot.unsettled,
    active: copilot.active,
  };
}

export function copilotUrl() {
  return `/api/copilot${copilot.itemId ? `?item_id=${encodeURIComponent(copilot.itemId)}` : ''}`;
}

export function persistCopilot(immediate = false) {
  if (!copilot.ready) return Promise.resolve();
  window.clearTimeout(copilot.saveTimer);
  const itemId = copilot.itemId;
  const payload = copilotSnapshot();
  const write = async () => {
    try {
      const response = await fetchWithRecovery(`/api/copilot${itemId ? `?item_id=${encodeURIComponent(itemId)}` : ''}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), keepalive: true });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      recordClientDiagnostic({ level: 'warn', event: 'copilot.state_save_failed', code: error && error.code ? error.code : 'COPILOT_SAVE_FAILED', message: errorText(error), stage: 'copilot.persist' });
    }
  };
  if (immediate) {
    copilot.saveChain = copilot.saveChain.catch(() => {}).then(write);
    return copilot.saveChain;
  }
  copilot.saveTimer = window.setTimeout(() => {
    copilot.saveChain = copilot.saveChain.catch(() => {}).then(write);
  }, 800);
  return copilot.saveChain;
}

export function resetCopilotForContext() {
  window.clearTimeout(copilot.saveTimer);
  window.clearInterval(copilot.watchdogTimer);
  copilot.watchdogTimer = null;
  copilot.rootSessionId = null;
  copilot.messages = [];
  copilot.mode = 'chat';
  copilot.unsettled = false;
  copilot.outcomeUnknown = false;
  copilot.active = false;
  copilot.stopping = false;
  copilot.activeRequestId = null;
  copilot.permissions.clear();
  copilot.pendingQuestion = null;
  copilot.eventStatus = null;
  copilot.streamMessageId = null;
  copilot.streamNode = null;
  copilot.streamClosed = true;
  copilot.metrics = { deltaCount: 0, maxDeltaGapMs: 0, lastDeltaAt: 0, lastEventAt: 0, startedAt: 0, finishedAt: 0 };
  copilot.loaded = false;
  $('copilot-input').value = '';
}

export function finishCopilotContextSwitch() {
  const pending = copilot.pendingItemId;
  copilot.pendingItemId = null;
  if (pending !== null && pending !== copilot.itemId) void syncCopilotContext();
}

export async function syncCopilotContext() {
  const contextStatuses = ['active', 'done', 'archived'];
  const allowedPage = state.view === 'workspace' || state.view === 'video' || state.view === 'case' || (state.view === 'detail' && contextStatuses.includes(state.currentItem?.status)) || (state.view === 'material' && state.materialAiOpen);
  const allowed = allowedPage && Boolean(state.currentItem);
  const itemId = allowed ? state.currentItem.item_id : '';
  if (copilot.itemId === itemId && copilot.loaded) return;
  if (copilot.active) {
    copilot.pendingItemId = itemId;
    return;
  }
  const token = ++copilot.contextToken;
  if (copilot.ready) await persistCopilot(true);
  if (token !== copilot.contextToken) return;
  copilot.itemId = itemId;
  resetCopilotForContext();
  renderCopilot();
  await loadCopilot(token);
}

export async function loadCopilot(token = copilot.contextToken) {
  try {
    const response = await fetchWithRecovery(copilotUrl(), { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    if (token !== copilot.contextToken) return;
    copilot.rootSessionId = typeof payload.rootSessionId === 'string' && payload.rootSessionId ? payload.rootSessionId : null;
    copilot.messages = Array.isArray(payload.messages) ? payload.messages.map(normalizeMessage) : [];
    copilot.mode = payload.mode === 'task' ? 'task' : payload.mode === 'interview' ? 'interview' : 'chat';
    copilot.unsettled = Boolean(payload.unsettled) || payload.active === true;
    copilot.outcomeUnknown = payload.active === true;
    copilot.ready = true;
    $('copilot-persistence-note').hidden = true;
  } catch (error) {
    if (token !== copilot.contextToken) return;
    copilot.ready = false;
    $('copilot-persistence-note').hidden = false;
    $('copilot-persistence-note').textContent = `对话持久化暂不可用：${errorText(error)}。本次页面仍可临时使用。`;
  }
  if (token !== copilot.contextToken) return;
  copilot.loaded = true;
  renderCopilot();
}

export function appendMessage(role, content = '') {
  const message = { id: newId('msg'), role, content, createdAt: new Date().toISOString() };
  copilot.messages.push(message);
  if (copilot.messages.length > 200) copilot.messages.splice(0, copilot.messages.length - 200);
  return message;
}

export function ensureAssistantMessage() {
  let message = copilot.messages.find((entry) => entry.id === copilot.streamMessageId);
  if (!message || copilot.streamClosed) {
    message = appendMessage('assistant', '');
    copilot.streamMessageId = message.id;
    copilot.streamClosed = false;
  }
  return message;
}

export function mergeFinalText(text) {
  if (!text) return;
  const current = copilot.messages.find((message) => message.id === copilot.streamMessageId);
  if (current) {
    if (text.startsWith(current.content)) current.content = text;
    else if (!current.content.includes(text)) current.content = `${current.content}${current.content ? '\n\n' : ''}${text}`;
    return;
  }
  const combined = copilot.messages.filter((message) => message.role === 'assistant').map((message) => message.content).join('\n');
  if (!combined.includes(text)) appendMessage('assistant', text);
}

export function describeAgentError(error) {
  const code = error && typeof error === 'object' ? error.code : '';
  const message = errorText(error);
  const known = {
    NOT_PERMITTED: ['MCode Agent 权限未声明', '请在 Mini App 清单中声明 permissions.agent: ["run"]，并重新加载页面。'],
    PERMISSION_DENIED: ['MCode Agent 权限已关闭', '请在插件详情中开启 agent:run 权限后再发起新任务。'],
    RESULT_UNKNOWN: ['任务结果未知', '操作可能已经执行。请打开主聊天核对，页面不会自动重试或重发。'],
    BUSY: ['当前会话正忙', '请先停止或等待现有任务结束，再发送新请求。'],
    CANCELLED: ['任务已取消', '宿主已确认取消；未完成项请从主聊天核对。'],
    REQUEST_NOT_FOUND: ['请求已失效', '该审批或问卷可能已被处理、取消或过期。'],
    RUNTIME_UNAVAILABLE: ['MCode Agent 暂不可用', '请确认宿主已登录且 Agent 运行正常，然后发起新请求。'],
    SESSION_NOT_FOUND: ['会话不存在或不可访问', '请开始新对话；不要绕过会话归属限制。'],
    AGENT_RESULT_INVALID: ['AI 返回结果格式不对', '本次结果已丢弃，不会当成功处理。已记录日志，可以重试；反复出现请查看诊断日志。'],
    AGENT_EVENT_INVALID: ['AI 中间事件格式不对', '这一小段输出已跳过并记录日志，其余对话不受影响。'],
    API_RESPONSE_INVALID: ['本地服务返回格式不对', '接口返回的不是有效 JSON，已记录样本。可以稍后重试。'],
    NETWORK_TIMEOUT: ['这次等待超时了', '可能是模型或检索较慢，当前内容已保留。可以稍后重试。']
  };
  if (known[code]) return { code, title: known[code][0], detail: known[code][1] };
  return { code, title: 'Agent 调用失败', detail: message };
}

export async function loadSkills(silent = false) {
  try {
    const response = await fetchWithRecovery('/api/skills', { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    if (!Array.isArray(payload.skills)) throw new Error('技能列表格式不正确');
    const skills = payload.skills.filter((skill) => skill && typeof skill.id === 'string' && skill.id);
    const select = $('copilot-skill');
    const option = (value, label) => {
      const node = createEl('option', '', label);
      node.value = value;
      return node;
    };
    const options = skills.length ? [option('', '不使用技能')] : [option('', '暂无技能')];
    skills.forEach((skill) => options.push(option(skill.id, skill.title || skill.name || skill.id)));
    select.replaceChildren(...options);
    $('copilot-skill').closest('.skill-picker').hidden = skills.length === 0;
    if (!skills.some((skill) => skill.id === copilot.skillId)) copilot.skillId = '';
    select.value = copilot.skillId;
  } catch (error) {
    copilot.skillId = '';
    $('copilot-skill').replaceChildren(createEl('option', '', '暂无技能'));
    $('copilot-skill').value = '';
    if (!silent) showToast(`技能加载失败：${errorText(error)}`, true);
    else recordClientDiagnostic({ level: 'warn', event: 'copilot.skills_refresh_failed', code: error && error.code ? error.code : 'SKILLS_REFRESH_FAILED', message: errorText(error), stage: 'copilot.skills' });
  }
}

export async function loadSkillContent(skillId) {
  const response = await fetchWithRecovery(`/api/skills/${encodeURIComponent(skillId)}`, { cache: 'no-store' });
  let payload;
  try { payload = await response.json(); } catch { throw new Error(`HTTP ${response.status}`); }
  if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
  if (typeof payload.skill?.content !== 'string' || !payload.skill.content.trim()) throw new Error('技能内容为空');
  return payload.skill.content;
}

export function buildPrompt(userText, skillContent = '') {
  if (copilot.localOnly && copilot.mode === 'interview' && state.currentCase && state.caseInterview?.enabled) {
    const error = new Error('仅本地讨论已开启：访谈模式会带入完整底稿、大纲、参考说法和候选稿，不能在本地讨论模式下外发。请关闭仅本地讨论，或改用主聊天本地记录。');
    error.code = 'LOCAL_ONLY_INTERVIEW_BLOCKED';
    throw error;
  }
  if (copilot.mode === 'interview' && state.currentCase && state.caseInterview?.enabled) {
    return buildInterviewPrompt({ userText, interview: state.caseInterview, caseData: state.currentCase });
  }
  const item = state.currentItem;
  const context = item ? [
    `当前条目 ID：${item.item_id}`,
    `当前条目标题：${item.title}`,
    `当前内容类型：${item.content_format === 'video' ? '视频脚本' : '文章'}`,
    `当前条目文件路径：${item.file_path || item.file || '未提供'}`,
    `当前条目工作区路径：${item.workspace_path || state.workspace?.workspace_path || '未提供'}`,
    `当前条目来源：${Array.isArray(item.source_refs) && item.source_refs.length ? item.source_refs.map((source) => typeof source === 'string' ? source : JSON.stringify(source)).join('；') : '无'}`,
    `当前条目 next_action：${item.next_action || '无'}`,
    ...(item.kind === 'case' ? [`当前案例创作意图：${item.intent || item.summary || '留空'}`, `当前案例选用灵感：${(item.ideas || []).map((idea) => idea.title).join('；') || '无'}`] : []),
    copilot.localOnly ? '当前正文摘要：（已开启仅本地讨论，不发送正文摘要）' : `当前正文摘要：${String(item.content || item.summary || '').slice(0, 5000)}`
  ].join('\n') : '当前为全局工作区，未选择具体条目。';
  const directive = [
    '你是当前案例绑定的 MCode 对话。采用短轮次协作：每次只推进一个小问题，最多给出一个明确问题或一个可执行动作，不要一次倾倒长篇方案。',
    '用户可以文章或视频的任意位置开始，也可以在任何时候结束；不要强制从读原文开始，不要强行走完整流程。',
    '默认只讨论和给建议，不修改文件。只有当用户明确要求执行、生成、保存或更新技能时，才调用工具并写入本案例工作区。',
    '需要外部热点、素材或平台内容时，仅当用户在本轮明确要求调用、且相关插件已由用户自行安装并授权时，才可调用对应插件；用户未明确要求或插件未安装未授权时不得自主调用。调用失败必须明确说明原因，不得假装调用成功。',
    '用户要求派子 Agent 时，在主对话中确认目标后以前台方式委派，并带回真实结果。不要自动发布、不要删除文件。',
    '完成后用一句话收拢当前目标，并询问是否继续；不要代替用户做最终决定。'
  ].join('\n');
  const referenceSection = state.currentItem?.kind === 'case' && state.caseReferences.length
    ? '\n\n本轮引用（只作为定位上下文，不自动发送）：\n' + state.caseReferences.map((entry) => '- ' + entry.blockId + ' / 修订 ' + entry.revision + ' / 摘录：' + entry.excerpt).join('\n')
    : '';
  const skillSection = skillContent ? `请遵循以下 Skill 流程，并将其中要求作为本轮业务请求的执行规范：\n\n<skill>\n${skillContent}\n</skill>` : '';
  return `${context}\n\n${directive}${referenceSection}${skillSection ? `\n\n${skillSection}` : ''}\n\n业务请求：\n${userText}`;
}
