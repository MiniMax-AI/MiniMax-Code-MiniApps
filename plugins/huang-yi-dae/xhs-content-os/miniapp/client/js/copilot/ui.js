import { $, copilot, createEl, currentAgentApi, errorText, isAgentAvailableNow, makeButton, state } from '../core/state.js';
import { motionConfirm, motionEnter } from '../core/motion.js';
import { showToast } from '../core/ui.js';
import { renderMarkdown } from '../markdown/render.js';
import { renderSourceList } from '../pages/detail.js';
import { describeAgentError, persistCopilot } from './session.js';
import { startAgentCall } from './agent.js';

export function renderCopilotContext() {
  const item = state.currentItem;
  $('copilot-context').textContent = item ? `${item.kind === 'material' ? '当前素材' : '当前条目'} — ${item.title}` : '全局上下文 — 未选择条目';
  $('view-current-item').hidden = !item;
}

export function updateComposerState() {
  const hasText = Boolean($('copilot-input').value.trim());
  const blocked = !copilot.loaded || !isAgentAvailableNow() || copilot.active || copilot.preparing || copilot.unsettled || copilot.outcomeUnknown;
  $('copilot-send').disabled = blocked || !hasText;
  $('copilot-stop').hidden = !copilot.active;
  $('copilot-stop').disabled = copilot.stopping;
  $('copilot-new').disabled = copilot.active || copilot.preparing;
  $('copilot-skill').disabled = copilot.active || copilot.preparing;
  if ($('copilot-local-only')) $('copilot-local-only').disabled = copilot.active || copilot.preparing;
  const interviewAvailable = state.currentCase?.format === 'article' && state.caseInterview?.enabled === true;
  if (!interviewAvailable && copilot.mode === 'interview') copilot.mode = 'chat';
  $('mode-chat').closest('.mode-switch').hidden = !state.currentCase;
  $('mode-chat').disabled = copilot.active;
  $('mode-task').disabled = copilot.active;
  $('mode-interview').disabled = copilot.active || !interviewAvailable;
  $('mode-chat').classList.toggle('active', copilot.mode === 'chat');
  $('mode-task').classList.toggle('active', copilot.mode === 'task');
  $('mode-interview').classList.toggle('active', copilot.mode === 'interview');
  $('mode-chat').setAttribute('aria-pressed', String(copilot.mode === 'chat'));
  $('mode-task').setAttribute('aria-pressed', String(copilot.mode === 'task'));
  $('mode-interview').setAttribute('aria-pressed', String(copilot.mode === 'interview'));
  state.interviewUiRefresh?.();
}

export function parseSubtopics(markdown) {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const subtopics = [];
  let fence = null;
  for (let index = 0; index < lines.length && subtopics.length < 3; index += 1) {
    const fenceMatch = lines[index].match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!fence) fence = fenceMatch[1][0];
      else if (fenceMatch[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const heading = lines[index].match(/^##\s+(.+?)\s*$/);
    if (!heading) continue;
    const description = [];
    let started = false;
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next].trim();
      if (/^#{1,6}\s+/.test(line) || /^\s*(`{3,}|~{3,})/.test(lines[next])) break;
      if (!started && !line) continue;
      if (started && !line) break;
      started = true;
      description.push(line);
    }
    const summary = description.join(' ').trim();
    if (summary) subtopics.push({ title: heading[1].replace(/\s+#+\s*$/, '').trim(), description: summary });
  }
  return subtopics;
}

export function copilotSuggestions() {
  const subtopics = state.currentItem ? parseSubtopics(state.currentItem.content) : [];
  return subtopics.length ? subtopics : [
    { title: '梳理核心观点', description: '先明确这篇内容最想说明什么，再收敛表达顺序。' },
    { title: '找反例', description: '寻找例外和不同立场，检查观点是否站得住。' },
    { title: '做行动清单', description: '把思路落成读者看完就能执行的具体步骤。' }
  ];
}

export function prefillSuggestion(title) {
  if (copilot.active || !title) return;
  copilot.mode = 'chat';
  $('copilot-input').value = `我想从「${title}」开始，先帮我拆解这个子选题的写作思路与结构。`;
  renderCopilot();
  $('copilot-input').focus();
}

export function renderMessages() {
  const container = $('copilot-messages');
  const previousIds = copilot.renderedMessageIds || new Set();
  const nextIds = new Set();
  let entranceBudget = 3;
  container.replaceChildren();
  copilot.streamNode = null;
  if (!copilot.messages.length) {
    if (!state.currentItem) {
      container.appendChild(createEl('div', 'message-placeholder', '还没有消息。输入你想聊的内容。'));
      return;
    }
    container.appendChild(createEl('div', 'message-placeholder', '一次只聊一点。可以从任意子选题开始，也可以随时结束。'));
    const suggestions = createEl('section', 'copilot-suggestions');
    suggestions.setAttribute('aria-label', '当前条目的写作建议');
    copilotSuggestions().forEach((suggestion) => {
      const button = createEl('button', 'copilot-suggestion');
      button.type = 'button';
      button.disabled = copilot.active;
      button.append(createEl('strong', '', suggestion.title), createEl('span', '', suggestion.description), createEl('small', '', '从这里开始聊'));
      button.addEventListener('click', () => prefillSuggestion(suggestion.title));
      suggestions.appendChild(button);
    });
    container.appendChild(suggestions);
    return;
  }
  copilot.messages.forEach((message) => {
    const article = createEl('article', `message ${message.role}`);
    article.dataset.messageId = message.id;
    article.appendChild(createEl('div', 'message-label', message.role === 'user' ? '你' : 'MCode'));
    const content = createEl('div', 'message-content');
    const streaming = message.id === copilot.streamMessageId && !copilot.streamClosed;
    if (streaming || !message.content) {
      content.classList.add('streaming');
      content.textContent = message.content || (copilot.active ? '正在思考…' : '');
      if (streaming) copilot.streamNode = content;
    } else {
      content.classList.add('markdown-body');
      content.innerHTML = renderMarkdown(message.content);
    }
    if (!message.content && copilot.active) content.classList.add('message-placeholder');
    article.appendChild(content);
    if (message.role === 'assistant' && message.content && state.currentItem?.kind === 'case' && copilot.mode !== 'interview') {
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.className = 'button quiet block-reference';
      apply.textContent = '整理进正文';
      apply.dataset.applyMessageId = message.id;
      apply.setAttribute('aria-label', '将这条助手消息整理进案例正文');
      article.appendChild(apply);
    }
    container.appendChild(article);
    nextIds.add(message.id);
    if (!previousIds.has(message.id) && entranceBudget > 0) {
      motionEnter(article, 5);
      entranceBudget -= 1;
    }
  });
  copilot.renderedMessageIds = nextIds;
  $('copilot-scroll').scrollTop = $('copilot-scroll').scrollHeight;
}

export function updateStreamingMessage() {
  const message = copilot.messages.find((entry) => entry.id === copilot.streamMessageId);
  if (!message || !copilot.streamNode) return;
  copilot.streamNode.textContent = message.content || '正在思考…';
  $('copilot-scroll').scrollTop = $('copilot-scroll').scrollHeight;
}

export function scheduleStreamingRender() {
  if (copilot.renderFrame) return;
  copilot.renderFrame = window.requestAnimationFrame(() => {
    copilot.renderFrame = 0;
    updateStreamingMessage();
  });
}

export function permissionKey(event) { return `${event.sessionId}:${event.requestId}`; }

export function renderPermissionCard(key, entry) {
  const card = createEl('section', 'permission-card');
  card.setAttribute('aria-label', `工具权限请求：${entry.event.toolName}`);
  card.appendChild(createEl('h2', '', `需要权限 — ${entry.event.toolName}`));
  card.appendChild(createEl('p', '', entry.event.reason || 'Agent 请求使用工具，请确认是否允许这一次。'));
  if (entry.event.toolInput) {
    const pre = createEl('pre', '', entry.event.toolInput);
    card.appendChild(pre);
  }
  const actions = createEl('div', 'card-actions');
  if (entry.status) {
    actions.appendChild(createEl('span', '', entry.status));
  } else {
    const allow = makeButton('允许一次', 'button primary', {}, () => replyPermission(key, 'allowOnce'));
    const deny = makeButton('拒绝', 'button danger', {}, () => replyPermission(key, 'deny'));
    actions.append(allow, deny);
  }
  card.appendChild(actions);
  return card;
}

export async function replyPermission(key, decision) {
  const entry = copilot.permissions.get(key);
  if (!entry || entry.status || !isAgentAvailableNow()) return;
  entry.status = decision === 'allowOnce' ? '正在提交允许决定…' : '正在提交拒绝决定…';
  renderCopilotEvents();
  try {
    await currentAgentApi().reply({ sessionId: entry.event.sessionId, requestId: entry.event.requestId, decision });
    entry.status = decision === 'allowOnce' ? '已允许一次' : '已拒绝';
    copilot.eventStatus = { text: decision === 'allowOnce' ? `已允许 ${entry.event.toolName} 一次` : `已拒绝 ${entry.event.toolName}`, kind: decision === 'allowOnce' ? 'success' : 'error' };
  } catch (error) {
    const info = describeAgentError(error);
    entry.status = `${info.title}；${info.detail}`;
  }
  renderCopilotEvents();
}

export function renderQuestionCard() {
  const pending = copilot.pendingQuestion;
  if (!pending) return null;
  const request = pending.request || {};
  const card = createEl('section', 'question-card');
  card.setAttribute('aria-label', 'Agent 问卷');
  card.appendChild(createEl('h2', '', request.title || 'Agent 需要你的选择'));
  if (!pending.ready) card.appendChild(createEl('p', '', '当前运行尚未结束；请等待 run 返回后再提交答案。'));
  const form = createEl('form');
  const steps = Array.isArray(request.steps) ? request.steps : [];
  steps.forEach((step, stepIndex) => {
    const fieldset = createEl('fieldset', 'question-step');
    const legend = createEl('legend', '', step.header ? `${step.header} — ${step.question}` : step.question || `问题 ${stepIndex + 1}`);
    fieldset.appendChild(legend);
    if (step.description) fieldset.appendChild(createEl('p', '', step.description));
    if (step.image?.alt || step.image?.caption) fieldset.appendChild(createEl('p', '', [step.image.alt, step.image.caption].filter(Boolean).join(' — ')));
    const inputType = step.selectionMode === 'multiple' ? 'checkbox' : 'radio';
    const name = `question-${pending.requestId}-${stepIndex}`;
    (Array.isArray(step.options) ? step.options : []).forEach((option) => {
      const label = createEl('label', 'question-option');
      const input = createEl('input');
      input.type = inputType;
      input.name = name;
      input.value = option.id;
      input.dataset.optionId = option.id;
      label.append(input, createEl('span', '', option.label || option.id));
      if (option.description) label.querySelector('span').appendChild(createEl('small', '', option.description));
      if (option.recommended) label.querySelector('span').appendChild(createEl('small', '', '推荐'));
      fieldset.appendChild(label);
    });
    if (step.allowOther) {
      const otherLabel = createEl('label', 'other-row');
      const other = createEl('input');
      other.type = 'checkbox';
      other.dataset.other = 'true';
      otherLabel.append(other, createEl('span', '', '其他'));
      fieldset.appendChild(otherLabel);
      const otherText = createEl('input', 'input other-text');
      otherText.type = 'text';
      otherText.dataset.otherText = 'true';
      otherText.placeholder = step.otherPlaceholder || '其他';
      otherText.setAttribute('aria-label', `${step.question || `问题 ${stepIndex + 1}`}的其他答案`);
      otherText.disabled = true;
      other.addEventListener('change', () => { otherText.disabled = !other.checked; if (other.checked) otherText.focus(); });
      fieldset.appendChild(otherText);
    }
    form.appendChild(fieldset);
  });
  const error = createEl('div', 'question-error');
  error.hidden = true;
  const actions = createEl('div', 'card-actions');
  const submit = makeButton(pending.ready ? '提交并继续' : '等待运行结束', 'button primary', {}, () => submitQuestion(form, error));
  submit.disabled = !pending.ready || copilot.active;
  actions.appendChild(submit);
  form.append(error, actions);
  form.addEventListener('submit', (event) => { event.preventDefault(); submitQuestion(form, error); });
  card.appendChild(form);
  return card;
}

export function collectQuestionAnswers(form) {
  const pending = copilot.pendingQuestion;
  const request = pending?.request || {};
  const answers = [];
  const fieldsets = [...form.querySelectorAll('.question-step')];
  const steps = Array.isArray(request.steps) ? request.steps : [];
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    const fieldset = fieldsets[index];
    const selectedOptionIds = [...fieldset.querySelectorAll('input[data-option-id]:checked')].map((input) => input.value);
    const selectedOther = Boolean(fieldset.querySelector('input[data-other]:checked'));
    const otherInput = fieldset.querySelector('input[data-other-text]');
    const otherText = selectedOther ? String(otherInput?.value || '').trim() : '';
    if (selectedOther && !otherText) return { error: `请填写“${step.question || `问题 ${index + 1}`}”的其他答案。` };
    if (step.required !== false && !selectedOptionIds.length && !otherText) return { error: `请回答：${step.question || `问题 ${index + 1}`}` };
    const answer = { stepId: step.id, selectedOptionIds, selectedOther };
    if (selectedOther) answer.otherText = otherText;
    answers.push(answer);
  }
  return { answers };
}

export async function submitQuestion(form, errorNode) {
  if (!copilot.pendingQuestion?.ready || copilot.active || !isAgentAvailableNow()) return;
  const collected = collectQuestionAnswers(form);
  if (collected.error) {
    errorNode.textContent = collected.error;
    errorNode.hidden = false;
    return;
  }
  await startAgentCall('answer', {
    sessionId: copilot.pendingQuestion.sessionId,
    questionId: copilot.pendingQuestion.requestId,
    answers: collected.answers
  });
}

export function renderCopilotEvents() {
  const container = $('copilot-events');
  container.replaceChildren();
  if (copilot.eventStatus) {
    const status = createEl('div', `tool-status ${copilot.eventStatus.kind || ''}`);
    status.setAttribute('role', 'status');
    const dot = createEl('span', 'status-dot');
    status.append(dot, createEl('span', '', copilot.eventStatus.text));
    container.appendChild(status);
    if (copilot.eventStatus.kind === 'success' || copilot.eventStatus.kind === 'error') motionConfirm(dot);
  }
  copilot.permissions.forEach((entry, key) => {
    const card = renderPermissionCard(key, entry);
    container.appendChild(card);
    if (!entry.status) motionEnter(card, 4);
  });
  const question = renderQuestionCard();
  if (question) {
    container.appendChild(question);
    motionEnter(question, 4);
  }
}

export function renderCopilot() {
  $('agent-unavailable').hidden = isAgentAvailableNow();
  $('copilot-unknown').hidden = !(copilot.unsettled || copilot.outcomeUnknown);
  renderCopilotContext();
  renderMessages();
  renderCopilotEvents();
  updateComposerState();
}

export function setPendingQuestion(pending, ready) {
  if (!pending) return;
  copilot.pendingQuestion = {
    sessionId: pending.sessionId || copilot.rootSessionId,
    requestId: pending.requestId,
    request: pending.request || {},
    ready: Boolean(ready)
  };
}

export function setCopilotMode(mode) {
  if (copilot.active || copilot.mode === mode) return;
  if (!['chat', 'task', 'interview'].includes(mode)) return;
  if (mode === 'interview' && !(state.currentCase?.format === 'article' && state.caseInterview?.enabled)) {
    showToast('请先在该文章案例中开始访谈写作。', true);
    return;
  }
  copilot.mode = mode;
  renderCopilot();
  persistCopilot(false);
}

export function selectRightTab(name) {
  const isCopilot = name === 'copilot';
  $('copilot-panel').hidden = !isCopilot;
  $('sources-panel').hidden = isCopilot;
  $('tab-copilot').classList.toggle('active', isCopilot);
  $('tab-sources').classList.toggle('active', !isCopilot);
  $('tab-copilot').setAttribute('aria-selected', String(isCopilot));
  $('tab-sources').setAttribute('aria-selected', String(!isCopilot));
}

export function renderSources() {
  const container = $('sources-content');
  container.replaceChildren();
  const item = state.currentItem;
  if (!item) {
    $('sources-summary').textContent = '未选择条目时的上下文说明。';
    const card = createEl('section', 'source-card');
    card.appendChild(createEl('h2', '', '本地优先'));
    card.appendChild(createEl('p', '', '未选择具体条目时，Copilot 使用全局工作区上下文。Agent 可读取和编辑本工作区文件；实际操作受宿主权限规则约束，触发审批时请在右栏确认。任务提示要求不发布、不删除。'));
    container.appendChild(card);
    return;
  }
  $('sources-summary').textContent = item.title;
  const refs = Array.isArray(item.source_refs) ? item.source_refs : [];
  const refsCard = createEl('section', 'source-card');
  refsCard.appendChild(createEl('h2', '', '来源引用'));
  const list = createEl('ul', 'source-list');
  renderSourceList(list, refs, '暂无来源引用');
  refsCard.appendChild(list);
  container.appendChild(refsCard);
  const pathCard = createEl('section', 'source-card');
  pathCard.appendChild(createEl('h2', '', '文件路径'));
  const addPath = (label, value) => {
    if (!value) return;
    const row = createEl('div', 'path-row');
    row.append(createEl('span', '', label), createEl('code', '', value));
    pathCard.appendChild(row);
  };
  addPath('条目文件', item.file_path || item.file);
  addPath('工作区', item.workspace_path || state.workspace?.workspace_path);
  container.appendChild(pathCard);
}
