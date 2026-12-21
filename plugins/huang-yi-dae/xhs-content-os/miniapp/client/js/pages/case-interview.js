import { $, copilot, createEl, errorText, isAgentAvailableNow, makeButton, state } from '../core/state.js';
import { fetchWithRecovery } from '../core/api.js';
import { showToast } from '../core/ui.js';
import { sendCopilotMessage } from '../copilot/agent.js';
import { syncCopilotContext } from '../copilot/session.js';
import {
  INTERVIEW_STAGE_LABELS,
  buildInterviewPrompt,
  interviewCommand,
  parseOutlineResponse,
  parseReferencePoints,
} from '../copilot/interview.js';

function interviewUrl(caseId, suffix = '') {
  return '/api/cases/' + encodeURIComponent(caseId) + '/interview' + suffix;
}

async function readInterview(caseId) {
  const response = await fetchWithRecovery(interviewUrl(caseId), { cache: 'no-store' });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
  return payload.interview;
}

async function persistInterview(caseId, patch, options = {}) {
  const requestToken = state.routeToken;
  const current = state.caseInterview;
  if (!current || state.currentCase?.caseId !== caseId) throw new Error('当前案例已切换，请重新打开访谈。');
  const response = await fetchWithRecovery(interviewUrl(caseId), {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...current, ...patch, baseRevision: current.revision }),
  });
  const payload = await response.json();
  if (state.currentCase?.caseId !== caseId || state.routeToken !== requestToken) return null;
  if (response.status === 409 && payload.error === 'interview_revision_conflict') {
    const latest = await readInterview(caseId);
    if (state.currentCase?.caseId !== caseId || state.routeToken !== requestToken) return null;
    state.caseInterview = latest;
    renderCaseInterview();
    showToast('访谈状态已在其他页面更新，已重新读取；请确认后再操作。', true);
    return null;
  }
  if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
  state.caseInterview = payload.interview;
  renderCaseInterview();
  if (!options.silent) showToast('访谈状态已保存');
  return payload.interview;
}

async function appendTurn(caseId, role, content, kind) {
  const requestToken = state.routeToken;
  const current = state.caseInterview;
  if (!current?.enabled || state.currentCase?.caseId !== caseId) return true;
  const response = await fetchWithRecovery(interviewUrl(caseId, '/turns'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ role, kind, content, baseRevision: current.revision }),
  });
  const payload = await response.json();
  if (state.currentCase?.caseId !== caseId || state.routeToken !== requestToken) return false;
  if (response.status === 409 && payload.error === 'interview_revision_conflict') {
    const latest = await readInterview(caseId);
    if (state.currentCase?.caseId !== caseId || state.routeToken !== requestToken) return false;
    state.caseInterview = latest;
    renderCaseInterview();
    showToast('底稿已在其他页面更新，本次内容未重复追加；请刷新后再继续。', true);
    return false;
  }
  if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
  state.caseInterview = payload.interview;
  renderCaseInterview();
  return true;
}

async function handleInterviewTurn(caseId, role, content, kind, meta = {}) {
  if (state.currentCase?.caseId !== caseId || !state.caseInterview?.enabled) return true;
  const requestToken = state.routeToken;
  try {
    const appended = await appendTurn(caseId, role, content, kind);
    if (!appended) {
      if (state.interviewPendingAction?.caseId === caseId && state.interviewPendingAction?.routeToken === state.routeToken) state.interviewPendingAction = null;
      return false;
    }
    if (role !== 'assistant') return true;
    if (meta.success === false) {
      if (state.interviewPendingAction?.caseId === caseId && state.interviewPendingAction?.routeToken === state.routeToken) state.interviewPendingAction = null;
      return true;
    }
    const pending = state.interviewPendingAction;
    if (!pending || pending.caseId !== caseId || pending.routeToken !== state.routeToken) return true;
    state.interviewPendingAction = null;
    if (pending.action === 'outline') {
      const parsed = parseOutlineResponse(content);
      const saved = await persistInterview(caseId, { status: 'outline', ...parsed }, { silent: true });
      if (!saved) return false;
      showToast('大纲已生成，请确认后进入复述');
    } else if (pending.action === 'reference') {
      const points = parseReferencePoints(content);
      const saved = await persistInterview(caseId, { status: 'rephrase', referencePoints: points }, { silent: true });
      if (!saved) return false;
      showToast('参考说法已生成，请用你自己的话复述');
    } else if (pending.action === 'draft' || pending.action === 'revise-draft') {
      const saved = await persistInterview(caseId, { status: 'draft', draft: content }, { silent: true });
      if (!saved) return false;
      showToast('候选稿已生成，确认后再采用为正文');
    }
    return true;
  } catch (error) {
    if (state.currentCase?.caseId === caseId && state.routeToken === requestToken) showToast('访谈底稿保存失败：' + errorText(error), true);
    return false;
  }
}

export async function loadCaseInterview(caseId, token = null) {
  if (token !== null && token !== state.routeToken) return false;
  try {
    const interview = await readInterview(caseId);
    if (token !== null && token !== state.routeToken) return false;
    if (state.currentCase?.caseId !== caseId) return false;
    state.caseInterview = interview;
  } catch (error) {
    if (token !== null && token !== state.routeToken) return false;
    if (state.currentCase?.caseId !== caseId) return false;
    state.caseInterview = null;
    showToast('访谈状态读取失败：' + errorText(error), true);
    renderCaseInterview();
    return false;
  }
  state.interviewTurnSink = state.caseInterview?.enabled ? bindInterviewSink(caseId) : null;
  if (state.interviewPendingAction?.caseId !== caseId) state.interviewPendingAction = null;
  state.interviewUiRefresh = renderCaseInterview;
  renderCaseInterview();
  return true;
}

function bindInterviewSink(caseId) {
  const contextToken = state.routeToken;
  return (role, content, kind, meta) => {
    if (state.routeToken !== contextToken) return false;
    return handleInterviewTurn(caseId, role, content, kind, meta);
  };
}

function setCopilotInterviewMode() {
  copilot.mode = 'interview';
  const input = $('copilot-input');
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function sendInterviewText(text, pendingAction = null) {
  if (!state.caseInterview?.enabled || !state.currentCase) return;
  const caseId = state.currentCase.caseId;
  const routeToken = state.routeToken;
  if (copilot.active || copilot.preparing || copilot.unsettled || copilot.outcomeUnknown) {
    showToast('当前 Agent 仍在运行，请等待完成后再进入下一阶段。', true);
    return;
  }
  if (!copilot.loaded) await syncCopilotContext();
  if (state.currentCase?.caseId !== caseId || state.routeToken !== routeToken) return;
  if (!copilot.loaded || !isAgentAvailableNow()) {
    showToast('Agent 尚未就绪，访谈状态已保留，请稍后重试。', true);
    return;
  }
  if (copilot.localOnly) {
    showToast('仅本地讨论已开启：访谈模式会带入完整底稿、大纲、参考说法和候选稿，不能在本地讨论模式下外发。请关闭仅本地讨论后再继续访谈。', true);
    return;
  }
  if (pendingAction) state.interviewPendingAction = { caseId: state.currentCase.caseId, routeToken: state.routeToken, action: pendingAction };
  setCopilotInterviewMode();
  const prompt = buildInterviewPrompt({
    userText: text,
    interview: state.caseInterview,
    caseData: state.currentCase,
  });
  if (prompt.length > 100000) {
    if (state.interviewPendingAction?.caseId === caseId && state.interviewPendingAction?.routeToken === routeToken) state.interviewPendingAction = null;
    showToast('访谈底稿加入上下文后超过 100,000 字符，请先精简底稿或候选稿。', true);
    return;
  }
  $('copilot-input').value = text;
  $('copilot-input').dispatchEvent(new Event('input', { bubbles: true }));
  await sendCopilotMessage({ preventDefault() {} });
}

export async function startInterview() {
  const currentCase = state.currentCase;
  if (!currentCase || currentCase.format !== 'article') return;
  const routeToken = state.routeToken;
  try {
    if (!state.caseInterview?.enabled) {
      const saved = await persistInterview(currentCase.caseId, {
        enabled: true,
        status: 'interview',
        topic: currentCase.intent || '',
        audience: '',
        goal: '',
        baseRevision: 0,
      }, { silent: true });
      if (!saved) return;
      state.interviewTurnSink = bindInterviewSink(currentCase.caseId);
    }
    if (!state.caseInterview.turns.length) {
      await sendInterviewText('【阶段动作：interview】\n请开始采访我。先问我想写什么、写给谁、为什么现在写；这一轮最多问两个问题。', 'interview');
    } else {
      setCopilotInterviewMode();
      $('copilot-input').focus();
    }
  } catch (error) {
    if (state.currentCase?.caseId === currentCase.caseId && state.routeToken === routeToken) showToast('访谈启动失败：' + errorText(error), true);
  }
}

async function saveSettings() {
  if (!state.caseInterview?.enabled) return;
  await persistInterview(state.currentCase.caseId, {
    topic: $('case-interview-topic').value,
    audience: $('case-interview-audience').value,
    goal: $('case-interview-goal').value,
  });
}

async function generateOutline() {
  if (!state.caseInterview?.turns.some((turn) => turn.role === 'author')) {
    showToast('先回答至少一轮采访，再生成大纲。', true);
    return;
  }
  const saved = await persistInterview(state.currentCase.caseId, { status: 'outline' }, { silent: true });
  if (!saved) return;
  await sendInterviewText(interviewCommand('outline'), 'outline');
}

async function confirmOutline() {
  const thesis = $('case-interview-thesis').value.trim();
  const outline = $('case-interview-outline').value.trim();
  if (!thesis || !outline) {
    showToast('请先填写一句话主心骨和大纲。', true);
    return;
  }
  const omissions = $('case-interview-omissions').value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const saved = await persistInterview(state.currentCase.caseId, { status: 'rephrase', thesis, outline, omissions }, { silent: true });
  if (!saved) return;
  await sendInterviewText(interviewCommand('reference'), 'reference');
}

async function generateReference() {
  const saved = await persistInterview(state.currentCase.caseId, { status: 'rephrase' }, { silent: true });
  if (!saved) return;
  await sendInterviewText(interviewCommand('reference'), 'reference');
}

async function generateDraft() {
  if (!state.caseInterview?.thesis || !state.caseInterview?.outline) {
    showToast('请先确认主心骨和大纲。', true);
    return;
  }
  const saved = await persistInterview(state.currentCase.caseId, { status: 'draft' }, { silent: true });
  if (!saved) return;
  await sendInterviewText(interviewCommand('draft'), 'draft');
}

async function saveCandidate() {
  const draft = $('case-interview-draft').value;
  if (!draft.trim()) {
    showToast('候选稿不能为空。', true);
    return;
  }
  await persistInterview(state.currentCase.caseId, { status: 'draft', draft });
}

function prefillDraftRevision() {
  setCopilotInterviewMode();
  $('copilot-input').value = interviewCommand('revise-draft') + '\n\n我的修改要求：';
  $('copilot-input').dispatchEvent(new Event('input', { bubbles: true }));
  $('copilot-input').focus();
}

async function applyCandidate() {
  const currentCase = state.currentCase;
  const current = state.caseInterview;
  if (!currentCase || !current?.enabled) return;
  const draft = $('case-interview-draft').value;
  if (!draft.trim()) {
    showToast('候选稿不能为空。', true);
    return;
  }
  const requestToken = state.routeToken;
  try {
    const saved = await persistInterview(currentCase.caseId, { status: 'draft', draft }, { silent: true });
    if (!saved) return;
    const latest = state.caseInterview;
    const response = await fetchWithRecovery(interviewUrl(currentCase.caseId, '/apply'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: draft, baseCaseRevision: currentCase.revision, baseInterviewRevision: latest.revision }),
    });
    const payload = await response.json();
    if (state.currentCase?.caseId !== currentCase.caseId || state.routeToken !== requestToken) return;
    if (!response.ok) throw new Error(payload.error || 'HTTP ' + response.status);
    state.currentCase = payload.case;
    state.caseInterview = payload.interview;
    renderCaseInterview();
    window.dispatchEvent(new CustomEvent('xhs-case-article-applied', { detail: { caseId: currentCase.caseId, caseData: payload.case } }));
    showToast('候选稿已采用为正文，并保存为新版本');
  } catch (error) {
    if (state.currentCase?.caseId === currentCase.caseId && state.routeToken === requestToken) showToast('采用失败：' + errorText(error), true);
  }
}

async function continueDraft() {
  await persistInterview(state.currentCase.caseId, { status: 'draft' }, { silent: true });
}

export async function handleInterviewAction(action) {
  if (copilot.active || copilot.preparing || copilot.unsettled || copilot.outcomeUnknown) {
    showToast('当前 Agent 仍在运行，请等待完成后再操作。', true);
    return;
  }
  if (action === 'start') return startInterview();
  if (action === 'save-settings') return saveSettings();
  if (action === 'outline') return generateOutline();
  if (action === 'confirm-outline') return confirmOutline();
  if (action === 'reference') return generateReference();
  if (action === 'draft') return generateDraft();
  if (action === 'save-candidate') return saveCandidate();
  if (action === 'revise-candidate') return prefillDraftRevision();
  if (action === 'apply-candidate') return applyCandidate();
  if (action === 'continue-draft') return continueDraft();
}

function step(label, status, current) {
  const node = createEl('span', 'interview-step' + (status === current ? ' active' : ''));
  node.textContent = label;
  if (status === current) node.setAttribute('aria-current', 'step');
  return node;
}

function actionButton(label, action, primary = false) {
  const button = makeButton(label, primary ? 'button primary' : 'button', { interviewAction: action });
  button.disabled = Boolean(copilot.active || copilot.preparing || copilot.unsettled || copilot.outcomeUnknown);
  return button;
}

function renderTranscript(turns) {
  const container = $('case-interview-transcript');
  container.replaceChildren();
  for (const turn of turns) {
    const row = createEl('div', 'interview-turn');
    row.appendChild(createEl('strong', '', (turn.role === 'author' ? '作者' : 'AI') + ' · ' + (turn.kind === 'correction' ? '勘误' : turn.kind === 'reference' ? '复述' : turn.kind === 'question' ? '问题' : '记录')));
    row.appendChild(createEl('p', '', turn.content));
    container.appendChild(row);
  }
}

function renderStagePanel(interview) {
  const panel = $('case-interview-stage-panel');
  panel.replaceChildren();
  if (interview.status === 'interview') {
    const note = createEl('p', 'material-idea-empty', '在右侧用 1–2 轮回答把真实经历、判断和读者关心的问题说清楚。底稿会逐字保存。');
    const actions = createEl('div', 'interview-actions');
    actions.append(actionButton('保存采访设定', 'save-settings'), actionButton('结束采访，生成大纲', 'outline', true));
    panel.append(note, actions);
    return;
  }
  if (interview.status === 'outline') {
    const thesisLabel = createEl('label', '', '一句话主心骨');
    const thesis = createEl('textarea', 'editor');
    thesis.id = 'case-interview-thesis';
    thesis.value = interview.thesis;
    thesis.setAttribute('aria-label', '一句话主心骨');
    thesis.addEventListener('input', () => { interview.thesis = thesis.value; });
    const outlineLabel = createEl('label', '', '大纲');
    const outline = createEl('textarea', 'editor');
    outline.id = 'case-interview-outline';
    outline.value = interview.outline;
    outline.setAttribute('aria-label', '文章大纲');
    outline.addEventListener('input', () => { interview.outline = outline.value; });
    const omissionsLabel = createEl('label', '', '不写什么（每行一条）');
    const omissions = createEl('textarea', 'editor');
    omissions.id = 'case-interview-omissions';
    omissions.value = (interview.omissions || []).join('\n');
    omissions.setAttribute('aria-label', '不写什么');
    omissions.addEventListener('input', () => { interview.omissions = omissions.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean); });
    const actions = createEl('div', 'interview-actions');
    actions.append(actionButton('重新生成大纲', 'outline'), actionButton('确认大纲，进入复述', 'confirm-outline', true));
    panel.append(thesisLabel, thesis, outlineLabel, outline, omissionsLabel, omissions, actions);
    return;
  }
  if (interview.status === 'rephrase') {
    const note = createEl('p', 'material-idea-empty', '下面只是参考说法，不是成品句子。请在右侧用自己的话复述，原话会继续追加到底稿。');
    const list = createEl('ul', 'source-list');
    for (const point of interview.referencePoints || []) list.appendChild(createEl('li', '', point));
    const actions = createEl('div', 'interview-actions');
    actions.append(actionButton('重新生成参考说法', 'reference'), actionButton('根据底稿成稿', 'draft', true));
    panel.append(note, list, actions);
    return;
  }
  if (interview.status === 'draft') {
    const label = createEl('label', '', '候选稿（采用前不会覆盖正文）');
    const draft = createEl('textarea', 'editor interview-draft');
    draft.id = 'case-interview-draft';
    draft.value = interview.draft;
    draft.setAttribute('aria-label', '访谈候选稿');
    draft.addEventListener('input', () => { interview.draft = draft.value; });
    const actions = createEl('div', 'interview-actions');
    actions.append(
      actionButton('保存候选稿', 'save-candidate'),
      actionButton('让 AI 修改候选稿', 'revise-candidate'),
      actionButton('采用为正文', 'apply-candidate', true),
    );
    panel.append(label, draft, actions);
    return;
  }
  if (interview.status === 'done') {
    const note = createEl('p', 'material-idea-empty', '候选稿已采用为正文，案例修订为 v' + (interview.draftCaseRevision || '—') + '。仍可继续修改候选稿，再采用为新版本。');
    panel.append(note, actionButton('继续修改候选稿', 'continue-draft'));
  }
}

export function renderCaseInterview() {
  const section = $('case-interview-section');
  const currentCase = state.currentCase;
  if (!section) return;
  if (!currentCase || currentCase.format !== 'article') {
    section.hidden = true;
    state.interviewTurnSink = null;
    state.interviewUiRefresh = null;
    return;
  }
  section.hidden = false;
  const interview = state.caseInterview;
  if (!interview?.enabled) {
    $('case-interview-disabled').hidden = false;
    $('case-interview-active').hidden = true;
    $('case-interview-steps').replaceChildren();
    $('case-interview-state').textContent = '未启用';
    return;
  }
  $('case-interview-disabled').hidden = true;
  $('case-interview-active').hidden = false;
  $('case-interview-state').textContent = INTERVIEW_STAGE_LABELS[interview.status] || interview.status;
  $('case-interview-topic').value = interview.topic || '';
  $('case-interview-audience').value = interview.audience || '';
  $('case-interview-goal').value = interview.goal || '';
  $('case-interview-topic').oninput = (event) => { interview.topic = event.target.value; };
  $('case-interview-audience').oninput = (event) => { interview.audience = event.target.value; };
  $('case-interview-goal').oninput = (event) => { interview.goal = event.target.value; };
  const order = ['interview', 'outline', 'rephrase', 'draft'];
  const labels = ['采访', '大纲', '复述', '成稿'];
  $('case-interview-steps').replaceChildren(...order.map((status, index) => step(labels[index], status, interview.status === 'done' ? 'draft' : interview.status)));
  renderTranscript(interview.turns || []);
  renderStagePanel(interview);
}
