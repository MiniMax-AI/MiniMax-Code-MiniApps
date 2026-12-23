import { $, copilot, currentAgentApi, errorText, isAgentAvailableNow, state } from '../core/state.js';
import { finishProgress, startProgress } from '../core/progress.js';
import { describeFailure, recordClientDiagnostic } from '../core/diagnostics.js';
import { safeSample, validateAgentResult } from '../core/contracts.js';
import { interviewDisplayText } from './interview.js';
import { showToast } from '../core/ui.js';
import {
  appendMessage,
  buildPrompt,
  copilotSnapshot,
  describeAgentError,
  ensureAssistantMessage,
  finishCopilotContextSwitch,
  loadSkillContent,
  loadSkills,
  mergeFinalText,
  newId,
  normalizeMessage,
  persistCopilot,
} from './session.js';
import {
  permissionKey,
  renderCopilot,
  renderCopilotEvents,
  renderMessages,
  scheduleStreamingRender,
  setPendingQuestion,
  updateComposerState,
} from './ui.js';

export function handleAgentEvent(event) {
  if (!copilot.active) return;
  if (!event || typeof event !== 'object' || Array.isArray(event) || typeof event.type !== 'string' || !event.type) {
    recordClientDiagnostic({ level: 'warn', event: 'agent.event_invalid', code: 'AGENT_EVENT_INVALID', message: '宿主事件不是有效结构，已跳过这一条。', issues: ['event.type.missing'], sample: safeSample(event), requestId: copilot.activeRequestId || '' });
    return;
  }
  copilot.metrics.lastEventAt = performance.now();
  let streamingUpdate = false;
  if (event.type === 'text.delta') {
    if (!copilot.rootSessionId && event.sessionId) copilot.rootSessionId = event.sessionId;
    const now = performance.now();
    if (copilot.metrics.lastDeltaAt) copilot.metrics.maxDeltaGapMs = Math.max(copilot.metrics.maxDeltaGapMs, now - copilot.metrics.lastDeltaAt);
    copilot.metrics.lastDeltaAt = now;
    copilot.metrics.deltaCount += 1;
    const message = ensureAssistantMessage();
    if (event.text !== undefined && event.text !== null && typeof event.text !== 'string') {
      recordClientDiagnostic({ level: 'warn', event: 'agent.event_invalid', code: 'AGENT_EVENT_INVALID', message: 'text.delta 的 text 不是字符串，已跳过这一段输出。', issues: ['text.not_string'], sample: safeSample(event.text), requestId: copilot.activeRequestId || '' });
    } else {
      message.content += event.text || '';
    }
    streamingUpdate = true;
  } else if (event.type === 'message.committed') {
    if (!copilot.rootSessionId && event.sessionId) copilot.rootSessionId = event.sessionId;
    const message = ensureAssistantMessage();
    const text = event.text || '';
    if (!message.content) message.content = text;
    else if (text.startsWith(message.content)) message.content = text;
    else if (!message.content.endsWith(text)) {
      const committed = appendMessage('assistant', text);
      copilot.streamMessageId = committed.id;
    }
    copilot.streamClosed = true;
    streamingUpdate = true;
  } else if (event.type === 'tool.started') {
    copilot.eventStatus = { text: `正在调用 ${event.name}`, kind: '' };
  } else if (event.type === 'tool.finished') {
    copilot.eventStatus = { text: `${event.name} ${event.ok ? '已完成' : '执行失败'}`, kind: event.ok ? 'success' : 'error' };
  } else if (event.type === 'permission.requested') {
    const key = permissionKey(event);
    copilot.permissions.set(key, { event, status: '' });
    copilot.eventStatus = { text: `等待权限确认 — ${event.toolName}`, kind: '' };
  } else if (event.type === 'question.requested') {
    setPendingQuestion(event, false);
    copilot.eventStatus = { text: '收到问卷，等待当前运行结束', kind: '' };
  } else if (event.type === 'run.queued') {
    copilot.eventStatus = { text: `等待运行名额 — 队列第 ${event.position} 位`, kind: '' };
  } else if (event.type === 'turn.started') {
    if (!copilot.rootSessionId && event.sessionId) copilot.rootSessionId = event.sessionId;
    copilot.eventStatus = { text: 'Agent 已开始处理', kind: '' };
    persistCopilot(true);
  }
  if (streamingUpdate) scheduleStreamingRender();
  else renderCopilot();
  persistCopilot(false);
}

export async function finishAgentCall(result) {
  const contract = validateAgentResult(result);
  if (!contract.ok) {
    recordClientDiagnostic({
      level: 'error', event: 'agent.result_invalid', code: 'AGENT_RESULT_INVALID',
      message: 'AI 返回结果格式校验不通过：' + contract.issues.join(', '),
      issues: contract.issues, sample: safeSample(result),
      durationMs: copilot.metrics.startedAt ? performance.now() - copilot.metrics.startedAt : null,
      requestId: copilot.activeRequestId || '', caseId: state.currentCase?.caseId || '',
    });
    failAgentCall({ code: 'AGENT_RESULT_INVALID', message: contract.issues.join(', ') });
    return;
  }
  window.clearInterval(copilot.watchdogTimer);
  copilot.watchdogTimer = null;
  copilot.metrics.finishedAt = performance.now();
  $('copilot-panel').dataset.deltaCount = String(copilot.metrics.deltaCount);
  $('copilot-panel').dataset.maxDeltaGapMs = String(Math.round(copilot.metrics.maxDeltaGapMs));
  $('copilot-panel').dataset.durationMs = String(Math.round(copilot.metrics.finishedAt - copilot.metrics.startedAt));
  const interviewCall = copilot.interviewCall;
  if (result?.sessionId) copilot.rootSessionId = result.sessionId;
  mergeFinalText(result?.text);
  copilot.pendingQuestion = null;
  if (result?.pendingQuestion) setPendingQuestion(result.pendingQuestion, true);
  if (result?.status === 'error') {
    const info = describeAgentError(result.error || {});
    appendMessage('assistant', `${info.title}：${info.detail}`);
    copilot.eventStatus = { text: info.title, kind: 'error' };
  } else if (result?.status === 'aborted' || result?.status === 'cancelled') {
    copilot.eventStatus = { text: result?.status === 'cancelled' ? '任务已取消' : '任务已停止', kind: 'error' };
  } else if (result?.pendingQuestion) {
    copilot.eventStatus = { text: '等待你完成问卷', kind: '' };
  } else {
    copilot.eventStatus = { text: '任务已完成', kind: 'success' };
  }
  copilot.messages = copilot.messages.filter((message) => message.role !== 'assistant' || message.content.trim());
  if (interviewCall?.sink) {
    const currentAssistant = copilot.messages.find((message) => message.id === copilot.streamMessageId && message.role === 'assistant');
    const interviewText = currentAssistant?.content || (typeof result?.text === 'string' ? result.text : '');
    const interviewSuccess = ['finished', 'completed', 'success'].includes(result?.status) && Boolean(interviewText.trim());
    if (!interviewSuccess) {
      if (state.interviewPendingAction?.caseId === interviewCall.caseId && state.interviewPendingAction?.routeToken === interviewCall.routeToken) state.interviewPendingAction = null;
    } else {
      const pending = state.interviewPendingAction;
      const pendingAction = pending?.caseId === interviewCall.caseId && pending?.routeToken === interviewCall.routeToken ? pending.action : null;
      const kind = pendingAction === 'reference' ? 'reference' : pendingAction === 'interview' ? 'question' : 'note';
      await interviewCall.sink('assistant', interviewText, kind, { success: true });
    }
  }
  copilot.active = false;
  copilot.stopping = false;
  copilot.activeRequestId = null;
  copilot.streamClosed = true;
  copilot.unsettled = false;
  copilot.interviewCall = null;
  renderCopilot();
  persistCopilot(true);
  void loadSkills(true);
  finishCopilotContextSwitch();
}

export function failAgentCall(error) {
  finishProgress('copilot-progress');
  window.clearInterval(copilot.watchdogTimer);
  copilot.watchdogTimer = null;
  const info = describeAgentError(error && error.code === 'AGENT_RESULT_INVALID' ? { code: 'AGENT_RESULT_INVALID', message: describeFailure(error) } : error);
  const failedInterview = copilot.interviewCall;
  if (state.interviewPendingAction?.caseId === failedInterview?.caseId && state.interviewPendingAction?.routeToken === failedInterview?.routeToken) state.interviewPendingAction = null;
  copilot.interviewCall = null;
  copilot.active = false;
  copilot.stopping = false;
  copilot.activeRequestId = null;
  copilot.streamClosed = true;
  copilot.unsettled = info.code === 'RESULT_UNKNOWN';
  copilot.outcomeUnknown = info.code === 'RESULT_UNKNOWN';
  copilot.messages = copilot.messages.filter((message) => message.role !== 'assistant' || message.content.trim());
  appendMessage('assistant', `${info.title}：${info.detail}`);
  showToast(`Agent 调用失败：${info.title}：${info.detail}`, true);
  copilot.eventStatus = { text: info.title, kind: info.code === 'RESULT_UNKNOWN' ? '' : 'error' };
  renderCopilot();
  persistCopilot(true);
  void loadSkills(true);
  finishCopilotContextSwitch();
}

export function startCopilotWatchdog() {
  // watchdog 用静默计数保证同一轮长时间无输出只记一次诊断，避免刷屏。
  window.clearInterval(copilot.watchdogTimer);
  copilot.watchdogTimer = window.setInterval(() => {
    if (!copilot.active) return;
    const lastActivity = copilot.metrics.lastEventAt || copilot.metrics.startedAt;
    if (performance.now() - lastActivity > 90_000) {
      copilot.eventStatus = { text: '已 90 秒没有新输出。任务可能仍在运行，可继续等待、停止或打开主聊天。', kind: '' };
      if (!copilot.metrics.watchdogNoted) {
        copilot.metrics.watchdogNoted = true;
        recordClientDiagnostic({ level: 'warn', event: 'agent.no_output', code: 'AGENT_NO_OUTPUT', message: '已 90 秒没有收到 AI 输出。', stage: 'copilot.watchdog', durationMs: performance.now() - (copilot.metrics.lastEventAt || copilot.metrics.startedAt), requestId: copilot.activeRequestId || '' });
      }
      renderCopilotEvents();
    }
  }, 15_000);
}

export async function startAgentCall(kind, input) {
  if (!copilot.loaded || !isAgentAvailableNow() || copilot.active || copilot.unsettled || copilot.outcomeUnknown) return;
  const requestId = newId('copilot-run');
  copilot.interviewCall = copilot.mode === 'interview' && state.interviewTurnSink
    ? { caseId: state.currentCase?.caseId || '', routeToken: state.routeToken, sink: state.interviewTurnSink }
    : null;
  copilot.active = true;
  copilot.stopping = false;
  copilot.outcomeUnknown = false;
  copilot.activeRequestId = requestId;
  copilot.unsettled = true;
  copilot.metrics = { deltaCount: 0, maxDeltaGapMs: 0, lastDeltaAt: 0, lastEventAt: performance.now(), startedAt: performance.now(), finishedAt: 0, watchdogNoted: false };
  startProgress('copilot-progress', kind === 'answer' ? '正在提交并继续…' : 'AI 正在生成，请稍候…');
  startCopilotWatchdog();
  copilot.permissions.clear();
  copilot.pendingQuestion = null;
  copilot.eventStatus = { text: kind === 'answer' ? '正在提交问卷并继续…' : '正在发送给 MCode Agent…', kind: '' };
  if (kind === 'run') appendMessage('user', copilot.mode === 'interview' ? (state.interviewDisplayText || $('copilot-input').value) : $('copilot-input').value.trim());
  state.interviewDisplayText = '';
  const assistant = appendMessage('assistant', '');
  copilot.streamMessageId = assistant.id;
  copilot.streamClosed = false;
  if (kind === 'run') $('copilot-input').value = '';
  renderCopilot();
  persistCopilot(true);
  try {
    const runInput = { ...input, requestId };
    const apiNow = currentAgentApi();
    const result = kind === 'run' ? await apiNow.run(runInput, { onEvent: handleAgentEvent }) : await apiNow.answer(runInput, { onEvent: handleAgentEvent });
    await finishAgentCall(result);
    finishProgress('copilot-progress');
  } catch (error) {
    finishProgress('copilot-progress');
    const info = describeAgentError(error);
    recordClientDiagnostic({
      level: 'error', event: 'agent.call_failed', code: info.code || 'AGENT_CALL_FAILED',
      message: error && error.message ? error.message : String(error || ''),
      detail: info.detail, issues: [], sample: safeSample(error && error.message),
      durationMs: performance.now() - copilot.metrics.startedAt, requestId, caseId: state.currentCase?.caseId || '',
    });
    failAgentCall(error);
  }
}

export async function sendCopilotMessage(event) {
  event.preventDefault();
  if (!copilot.loaded || !isAgentAvailableNow() || copilot.active || copilot.preparing || copilot.unsettled || copilot.outcomeUnknown) return;
  const rawText = $('copilot-input').value;
  const text = rawText.trim();
  if (!text) return;
  const routeToken = state.routeToken;
  const itemId = state.currentItem?.item_id || '';
  const caseId = state.currentCase?.caseId || '';
  const isCurrentContext = () => state.routeToken === routeToken
    && (state.currentItem?.item_id || '') === itemId
    && (state.currentCase?.caseId || '') === caseId;
  if (copilot.mode === 'interview' && rawText.startsWith('【阶段动作：revise-draft】') && !state.interviewPendingAction) {
    state.interviewPendingAction = { caseId, routeToken, action: 'revise-draft' };
  }
  if (copilot.mode === 'interview' && state.caseInterview?.enabled && state.interviewTurnSink && !state.interviewPendingAction) {
    const saved = await state.interviewTurnSink('author', rawText, 'answer', { success: true });
    if (!saved || !isCurrentContext()) return;
  }
  const skillId = copilot.skillId;
  let skillContent = '';
  const preparingToken = ++copilot.preparingToken;
  copilot.preparing = true;
  updateComposerState();
  try {
    if (skillId) skillContent = await loadSkillContent(skillId);
    if (!isCurrentContext()) return;
    state.interviewDisplayText = copilot.mode === 'interview' ? interviewDisplayText(rawText) : '';
    if (copilot.mode === 'interview' && state.caseInterview?.enabled) {
      showToast('访谈模式将向宿主 Agent 发送完整底稿、大纲、参考说法、候选稿及本轮输入；如不想外发请开启仅本地讨论。', false);
    }
    const prompt = buildPrompt(copilot.mode === 'interview' ? rawText : text, skillContent);
    if (prompt.length > 100000) {
      showToast('请求加入当前条目上下文和 Skill 后超过 100,000 字符，请缩短内容。', true);
      return;
    }
    const input = { text: prompt };
    if (copilot.rootSessionId) input.sessionId = copilot.rootSessionId;
    await startAgentCall('run', input);
  } catch (error) {
    if (!isCurrentContext()) return;
    if (error?.code === 'LOCAL_ONLY_INTERVIEW_BLOCKED') {
      showToast(error.message, true);
      return;
    }
    recordClientDiagnostic({ level: 'error', event: 'agent.skill_failed', code: error && error.code ? error.code : 'SKILL_LOAD_FAILED', message: errorText(error), stage: 'copilot.skill' });
    showToast('技能获取失败：' + describeFailure(error, '没能读取所选技能，消息未发送。可以不选技能再试。'), true);
  } finally {
    if (preparingToken === copilot.preparingToken) copilot.preparing = false;
    updateComposerState();
  }
}

export function stopCopilot() {
  if (!copilot.active || !copilot.activeRequestId || !isAgentAvailableNow() || copilot.stopping) return;
  copilot.stopping = true;
  copilot.eventStatus = { text: '正在请求停止，等待宿主确认…', kind: '' };
  renderCopilot();
  try {
    currentAgentApi().cancel(copilot.activeRequestId);
  } catch (error) {
    const info = describeAgentError(error);
    copilot.eventStatus = { text: `${info.title}；${info.detail}`, kind: 'error' };
    renderCopilot();
  }
}

export async function openCopilotChat() {
  const apiNow = currentAgentApi();
  if (!copilot.rootSessionId || !apiNow?.open) {
    showToast('当前没有可打开的主聊天会话。', true);
    return;
  }
  try {
    await apiNow.open(copilot.rootSessionId);
  } catch (error) {
    showToast(`打开主聊天失败：${errorText(error)}`, true);
  }
}

export function newConversation() {
  if (copilot.active) {
    showToast('请先停止当前任务，再开始新对话。', true);
    return;
  }
  const previous = copilotSnapshot();
  const previousInput = $('copilot-input').value;
  const undoItemId = copilot.itemId;
  const undoContextToken = copilot.contextToken;
  copilot.rootSessionId = null;
  copilot.messages = [];
  copilot.unsettled = false;
  copilot.outcomeUnknown = false;
  copilot.permissions.clear();
  copilot.pendingQuestion = null;
  copilot.eventStatus = null;
  copilot.streamMessageId = null;
  copilot.streamClosed = true;
  $('copilot-input').value = '';
  renderCopilot();
  persistCopilot(true);
  $('copilot-input').focus();
  showToast('已开始新对话', false, () => {
    if (copilot.itemId !== undoItemId || copilot.contextToken !== undoContextToken) {
      showToast('已切换案例，本次撤销已失效', true);
      return;
    }
    copilot.rootSessionId = previous.rootSessionId;
    copilot.messages = previous.messages.map(normalizeMessage);
    copilot.unsettled = previous.unsettled;
    copilot.outcomeUnknown = false;
    $('copilot-input').value = previousInput;
    renderCopilot();
    persistCopilot(true);
  });
}
