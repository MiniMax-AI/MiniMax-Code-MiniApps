/**
 * Desktop AI Agent console — Client runtime.
 *
 * The Node service owns the Agent session, the durable transcript and the
 * permission decisions; this page renders state, collects input and asks the
 * service to act. It never talks to the Host Agent bridge directly, so a page
 * reload or a reclaimed page loses no conversation.
 */

/** @typedef {import('./client-api.js').MiniAppAgentQuestionnaire} MiniAppAgentQuestionnaire */

const POLL_ACTIVE_MS = 1200;
const POLL_IDLE_MS = 5000;

const els = {
  alert: document.querySelector('#alert'),
  newConversation: document.querySelector('#new-conversation'),
  agentSelect: document.querySelector('#agent-select'),
  modelSelect: document.querySelector('#model-select'),
  effortField: document.querySelector('#effort-field'),
  effortSelect: document.querySelector('#effort-select'),
  variantField: document.querySelector('#variant-field'),
  variantSelect: document.querySelector('#variant-select'),
  instructionInput: document.querySelector('#instruction-input'),
  openInChat: document.querySelector('#open-in-chat'),
  tabMine: document.querySelector('#tab-mine'),
  tabBoard: document.querySelector('#tab-board'),
  panelMine: document.querySelector('#panel-mine'),
  panelBoard: document.querySelector('#panel-board'),
  conversationList: document.querySelector('#conversation-list'),
  boardBody: document.querySelector('#board-body'),
  boardError: document.querySelector('#board-error'),
  chatStatus: document.querySelector('#chat-status'),
  messages: document.querySelector('#messages'),
  composer: document.querySelector('#composer'),
  composerInput: document.querySelector('#composer-input'),
  send: document.querySelector('#send'),
  stop: document.querySelector('#stop'),
};

const state = {
  /** @type {any} */
  snapshot: null,
  activeConversationId: /** @type {string | null} */ (null),
  view: 'mine',
  /** @type {Map<string, string>} */
  pendingAnswers: new Map(),
  /** @type {Map<string, string>} */
  otherTexts: new Map(),
  /** Message rows kept in the DOM so a poll never rebuilds them. */
  messageRows: new Map(),
  pollTimer: /** @type {number | null} */ (null),
  /** @type {string[]} */
  answeredPermissionIds: [],
};

// ---------------------------------------------------------------- utilities

function showAlert(message) {
  els.alert.textContent = message;
  els.alert.hidden = false;
  window.setTimeout(() => {
    els.alert.hidden = true;
  }, 6000);
}

function formatTime(value) {
  if (!value) return '';
  const date = new Date(value);
  const now = Date.now();
  const diff = now - date.getTime();
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return date.toLocaleDateString('zh-CN');
}

function statusLabel(status) {
  switch (status) {
    case 'running':
      return '运行中';
    case 'error':
      return '失败';
    case 'aborted':
      return '已停止';
    case 'finished':
      return '已完成';
    case 'streaming':
      return '回复中';
    default:
      return '空闲';
  }
}

function statusClass(status) {
  if (status === 'running' || status === 'streaming') return 'status-running';
  if (status === 'error') return 'status-error';
  return 'status-idle';
}

/**
 * @param {string} path
 * @param {any} [body]
 */
async function api(path, body) {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({ ok: false, error: 'invalid_response' }));
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.error ?? `http_${response.status}`);
  }
  return payload;
}

// ------------------------------------------------------------- host bridge

/**
 * The Host injects `window.mcode`; older Hosts and plain browsers do not.
 * Every use is feature-detected so the page degrades instead of failing.
 */
const host = window.mcode?.miniapp;

function applyTheme(theme, language) {
  if (theme === 'dark' || theme === 'light') {
    document.documentElement.dataset.theme = theme;
  }
  if (language) document.documentElement.lang = language;
}

function initHostBridge() {
  const ui = host?.host?.ui;
  if (!ui) return;
  void ui
    .getState?.()
    .then((state) => applyTheme(state?.theme, state?.language))
    .catch(() => undefined);
  const subscription = ui.subscribe?.(
    (state) => applyTheme(state?.theme, state?.language),
    { onError: () => undefined },
  );
  window.addEventListener('pagehide', () => subscription?.dispose?.(), { once: true });
}

// ----------------------------------------------------------------- rendering

function activeConversation() {
  const conversations = state.snapshot?.conversations ?? [];
  return conversations.find((item) => item.id === state.activeConversationId) ?? null;
}

function renderAgentOptions() {
  const agents = state.snapshot?.agents ?? [];
  const previous = els.agentSelect.value;
  els.agentSelect.replaceChildren();
  if (!agents.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = '未发现可用智能体';
    els.agentSelect.append(option);
    els.agentSelect.disabled = true;
    return;
  }
  els.agentSelect.disabled = false;
  for (const agent of agents) {
    const option = document.createElement('option');
    option.value = agent.name;
    option.textContent = agent.primary ? `${agent.displayName}（默认）` : agent.displayName;
    els.agentSelect.append(option);
  }
  if (previous && agents.some((item) => item.name === previous)) {
    els.agentSelect.value = previous;
  }
}

function renderModelOptions() {
  const models = state.snapshot?.models ?? [];
  const conversation = activeConversation();
  const previous = els.modelSelect.value;
  els.modelSelect.replaceChildren();
  if (!models.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = '未发现可用模型';
    els.modelSelect.append(option);
    els.modelSelect.disabled = true;
    els.effortField.hidden = true;
    els.variantField.hidden = true;
    return;
  }
  els.modelSelect.disabled = false;
  for (const model of models) {
    const option = document.createElement('option');
    option.value = `${model.providerId}::${model.modelId}`;
    option.textContent = model.displayName || `${model.providerId}/${model.modelId}`;
    els.modelSelect.append(option);
  }
  const current = conversation?.model;
  const wanted = current
    ? `${current.providerId}::${current.modelId}`
    : (previous || defaultModelValue());
  if (wanted && models.some((model) => `${model.providerId}::${model.modelId}` === wanted)) {
    els.modelSelect.value = wanted;
  }
  renderVariantAndEffort();
}

function defaultModelValue() {
  const fallback = state.snapshot?.defaultModel;
  return fallback ? `${fallback.providerId}::${fallback.modelId}` : '';
}

function currentModelOption() {
  const models = state.snapshot?.models ?? [];
  const [providerId, modelId] = els.modelSelect.value.split('::');
  return models.find((model) => model.providerId === providerId && model.modelId === modelId) ?? null;
}

function renderVariantAndEffort() {
  const option = currentModelOption();
  const conversation = activeConversation();

  const variants = option?.variants ?? [];
  if (variants.length) {
    els.variantField.hidden = false;
    els.variantSelect.replaceChildren();
    for (const variant of variants) {
      const item = document.createElement('option');
      item.value = variant;
      item.textContent = variant === '' ? '默认' : variant;
      els.variantSelect.append(item);
    }
    const current = conversation?.model?.variant;
    els.variantSelect.value = current !== undefined && variants.includes(current) ? current : '';
  } else {
    els.variantField.hidden = true;
  }

  const efforts = option?.thinking?.efforts ?? [];
  if (efforts.length) {
    els.effortField.hidden = false;
    els.effortSelect.replaceChildren();
    for (const effort of efforts) {
      const item = document.createElement('option');
      item.value = effort;
      item.textContent = effort;
      els.effortSelect.append(item);
    }
    const current = conversation?.model?.thinking?.effort;
    const fallback = option?.thinking?.default ?? efforts[0];
    els.effortSelect.value = current && efforts.includes(current) ? current : fallback;
  } else {
    els.effortField.hidden = true;
  }
}

function selectedModel() {
  const option = currentModelOption();
  if (!option) return null;
  /** @type {any} */
  const model = { providerId: option.providerId, modelId: option.modelId };
  if (!els.variantField.hidden) {
    model.variant = els.variantSelect.value;
  }
  if (!els.effortField.hidden) {
    model.thinking = { effort: els.effortSelect.value };
  }
  return model;
}

function renderConversationList() {
  const conversations = state.snapshot?.conversations ?? [];
  els.conversationList.replaceChildren();
  if (!conversations.length) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = '还没有对话，点击「新建对话」开始。';
    els.conversationList.append(empty);
    return;
  }
  for (const conversation of conversations) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'list-item';
    button.setAttribute('aria-current', String(conversation.id === state.activeConversationId));
    button.addEventListener('click', () => void selectConversation(conversation.id));

    const title = document.createElement('span');
    title.className = 'list-item-title';
    title.textContent = conversation.title || '新对话';
    const meta = document.createElement('span');
    meta.className = 'list-item-meta';
    meta.textContent = [
      conversation.agentDisplayName || '默认智能体',
      formatTime(conversation.updatedAt),
    ].join(' · ');
    button.append(title, meta);
    item.append(button);
    els.conversationList.append(item);
  }
}

function renderBoard() {
  const board = state.snapshot?.board ?? { sessions: [], error: null };
  const sessions = board.sessions ?? [];
  els.boardError.hidden = !board.error;
  if (board.error) {
    els.boardError.textContent =
      board.error === 'NOT_PERMITTED'
        ? '未授权读取桌面会话：请在插件详情中开启「读取会话」权限。'
        : `读取桌面会话失败（${board.error}）。`;
  }
  els.boardBody.replaceChildren();
  if (!sessions.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = 5;
    cell.className = 'empty';
    cell.textContent = board.error ? '暂不可用' : '暂无桌面会话';
    row.append(cell);
    els.boardBody.append(row);
    return;
  }
  for (const session of sessions) {
    const row = document.createElement('tr');

    const titleCell = document.createElement('td');
    const title = document.createElement('div');
    title.textContent = session.title || '未命名会话';
    const workspace = document.createElement('div');
    workspace.className = 'list-item-meta';
    workspace.textContent = session.workspaceName || '默认工作区';
    titleCell.append(title, workspace);

    const statusCell = document.createElement('td');
    const pill = document.createElement('span');
    pill.className = `status-pill ${statusClass(session.status)}`;
    pill.textContent = statusLabel(session.status);
    statusCell.append(pill);

    const agentCell = document.createElement('td');
    agentCell.textContent = session.agent || '—';

    const replyCell = document.createElement('td');
    const reply = session.lastReply || '';
    replyCell.textContent = reply ? reply.slice(0, 120) : '—';
    replyCell.title = reply;

    const actionCell = document.createElement('td');
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'btn btn-small';
    open.textContent = '打开';
    open.addEventListener('click', () => void openDesktopSession(session));
    actionCell.append(open);

    row.append(titleCell, statusCell, agentCell, replyCell, actionCell);
    els.boardBody.append(row);
  }
}

/**
 * @param {any} message
 * @param {any} call
 */
function renderPermissionCard(message, call) {
  const permission = message.pendingPermission;
  if (!permission) return null;
  const card = document.createElement('section');
  card.className = 'permission-card';
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', '工具授权请求');

  const title = document.createElement('h3');
  title.textContent = '需要你的授权';
  const reason = document.createElement('p');
  reason.textContent = permission.reason || '智能体请求调用一个工具。';
  const tool = document.createElement('p');
  tool.textContent = `工具：${permission.toolName}`;
  card.append(title, reason, tool);

  if (permission.toolInput) {
    const input = document.createElement('div');
    input.className = 'permission-input';
    input.textContent = permission.toolInput;
    card.append(input);
  }

  const actions = document.createElement('div');
  actions.className = 'card-actions';
  const allow = document.createElement('button');
  allow.type = 'button';
  allow.className = 'btn btn-primary';
  allow.textContent = '允许一次';
  allow.addEventListener('click', () => void decidePermission(message, 'allowOnce'));
  const deny = document.createElement('button');
  deny.type = 'button';
  deny.className = 'btn btn-danger';
  deny.textContent = '拒绝';
  deny.addEventListener('click', () => void decidePermission(message, 'deny'));
  actions.append(allow, deny);
  card.append(actions);
  return card;
}

/**
 * @param {any} message
 */
function renderQuestionCard(message) {
  const pending = message.pendingQuestion;
  if (!pending?.request?.steps?.length) return null;
  const questionnaire = pending.request;

  const card = document.createElement('section');
  card.className = 'question-card';
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', '智能体发起的问卷');

  const title = document.createElement('h3');
  title.textContent = questionnaire.title || '智能体需要你确认几件事';
  const hint = document.createElement('p');
  hint.textContent = '选择你的答案后提交，智能体会继续本轮任务。';
  card.append(title, hint);

  const form = document.createElement('form');
  for (const step of questionnaire.steps) {
    const fieldset = document.createElement('fieldset');
    fieldset.className = 'question-step';
    const legend = document.createElement('legend');
    legend.textContent = step.question;
    fieldset.append(legend);

    const name = `${message.id}:${step.id}`;
    const answerKey = `${message.id}:${step.id}`;
    const preselected = new Set((state.pendingAnswers.get(answerKey) ?? '').split(',').filter(Boolean));
    for (const option of step.options ?? []) {
      const label = document.createElement('label');
      label.className = 'option';
      const input = document.createElement('input');
      input.type = step.selectionMode === 'multiple' ? 'checkbox' : 'radio';
      input.name = name;
      input.value = option.id;
      input.checked = preselected.has(option.id);
      input.addEventListener('change', () => {
        const selected = new Set(
          [...fieldset.querySelectorAll('input:checked')].map(
            (item) => /** @type {HTMLInputElement} */ (item).value,
          ),
        );
        state.pendingAnswers.set(answerKey, [...selected].join(','));
      });
      const text = document.createElement('span');
      text.className = 'option-label';
      text.textContent = option.label;
      label.append(input, text);
      if (option.description) {
        const description = document.createElement('span');
        description.className = 'option-description';
        description.textContent = option.description;
        label.append(description);
      }
      fieldset.append(label);
    }

    // Free-text "other" is always accepted by the Host questionnaire.
    const otherLabel = document.createElement('label');
    otherLabel.className = 'option';
    const otherInput = document.createElement('input');
    otherInput.type = 'text';
    otherInput.placeholder = '其他（可选）';
    otherInput.value = state.otherTexts.get(answerKey) ?? '';
    otherInput.dataset.answerKey = answerKey;
    otherInput.addEventListener('input', () => {
      state.otherTexts.set(answerKey, otherInput.value);
    });
    const otherText = document.createElement('span');
    otherText.className = 'option-label';
    otherText.textContent = '其他';
    otherLabel.append(otherInput, otherText);
    fieldset.append(otherLabel);

    form.append(fieldset);
  }

  const actions = document.createElement('div');
  actions.className = 'card-actions';
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'btn btn-primary';
  submit.textContent = '提交答案';
  actions.append(submit);
  form.append(actions);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void submitAnswer(message, questionnaire);
  });

  card.append(form);
  return card;
}

/**
 * @param {any} message
 * @param {MiniAppAgentQuestionnaire} questionnaire
 */
async function submitAnswer(message, questionnaire) {
  const answers = [];
  for (const step of questionnaire.steps) {
    const answerKey = `${message.id}:${step.id}`;
    const selected = (state.pendingAnswers.get(answerKey) ?? '').split(',').filter(Boolean);
    const otherText = (state.otherTexts.get(answerKey) ?? '').trim();
    answers.push({
      stepId: step.id,
      selectedOptionIds: selected,
      selectedOther: Boolean(otherText),
      ...(otherText ? { otherText } : {}),
      skipped: selected.length === 0 && !otherText,
    });
  }
  try {
    await api(`/api/messages/${encodeURIComponent(message.id)}/answer`, { answers });
    for (const step of questionnaire.steps) {
      const answerKey = `${message.id}:${step.id}`;
      state.pendingAnswers.delete(answerKey);
      state.otherTexts.delete(answerKey);
    }
    await refresh();
  } catch (error) {
    showAlert(`提交答案失败：${error instanceof Error ? error.message : '未知错误'}`);
  }
}

/**
 * @param {any} message
 * @param {'allowOnce' | 'deny'} decision
 */
async function decidePermission(message, decision) {
  try {
    await api(`/api/messages/${encodeURIComponent(message.id)}/permission`, { decision });
    await refresh();
  } catch (error) {
    showAlert(`提交授权失败：${error instanceof Error ? error.message : '未知错误'}`);
    await refresh();
  }
}

/**
 * @param {any} message
 */
function renderActivity(message) {
  const activity = message.activity ?? [];
  if (!activity.length) return null;
  const details = document.createElement('details');
  details.className = 'activity';
  const summary = document.createElement('summary');
  summary.textContent = `工具与运行记录（${activity.length}）`;
  details.append(summary);

  const list = document.createElement('ul');
  for (const item of activity) {
    const entry = document.createElement('li');
    if (item.kind === 'tool.started') {
      entry.textContent = `调用 ${item.name}`;
    } else if (item.kind === 'tool.finished') {
      entry.textContent = `${item.name} ${item.ok ? '完成' : '失败'}`;
    } else if (item.kind === 'turn.started') {
      entry.textContent = '本轮开始';
    } else if (item.kind === 'turn.finished') {
      entry.textContent = `本轮${statusLabel(item.status)}`;
    } else if (item.kind === 'run.queued') {
      entry.textContent = `排队中，第 ${item.position} 位`;
    } else if (item.kind === 'permission.decided') {
      entry.textContent = item.decision === 'allowOnce' ? '授权：允许一次' : '授权：拒绝';
    } else {
      entry.textContent = item.kind;
    }
    list.append(entry);
  }
  details.append(list);
  return details;
}

/**
 * A message row is kept in the DOM across polls and updated in place. Rebuilding
 * the list on every tick would drop the user's focus, their half-typed answer and
 * the expanded state of the activity log.
 *
 * @param {any} message
 */
function createMessageRow(message) {
  const wrapper = document.createElement('article');
  wrapper.className = `message message-${message.role}`;
  wrapper.dataset.messageId = message.id;

  const role = document.createElement('span');
  role.className = 'message-role';

  const bubble = document.createElement('div');
  bubble.className = 'bubble';

  const error = document.createElement('div');
  error.className = 'message-error';

  const activity = document.createElement('div');

  const meta = document.createElement('div');
  meta.className = 'message-meta';

  wrapper.append(role, bubble, error, activity, meta);
  return {
    wrapper,
    role,
    bubble,
    error,
    activity,
    meta,
    /** The ids of the interactive cards currently mounted in this row. */
    cardKey: '',
    activityKey: '',
    text: '',
  };
}

/**
 * @param {any} row
 * @param {any} message
 */
function updateMessageRow(row, message) {
  row.role.textContent = message.role === 'user' ? '你' : '智能体';

  const text = message.text || (message.status === 'streaming' ? '…' : '');
  if (row.text !== text) {
    row.bubble.textContent = text;
    row.text = text;
  }

  if (message.error) {
    row.error.textContent = message.error;
    row.error.hidden = false;
  } else {
    row.error.textContent = '';
    row.error.hidden = true;
  }

  const activityKey = (message.activity ?? [])
    .map((item) => `${item.kind}:${item.name ?? ''}:${item.status ?? ''}:${item.position ?? ''}`)
    .join('|');
  if (row.activityKey !== activityKey) {
    row.activityKey = activityKey;
    row.activity.replaceChildren();
    const rendered = renderActivity(message);
    if (rendered) row.activity.append(rendered);
  }

  const pending = message.pendingPermission;
  const question = message.pendingQuestion;
  const cardKey = pending
    ? `permission:${pending.requestId}`
    : question
      ? `question:${question.requestId}`
      : '';

  if (row.cardKey !== cardKey) {
    row.cardKey = cardKey;
    row.wrapper.querySelectorAll('.permission-card, .question-card').forEach((node) => node.remove());
    if (pending) {
      const card = renderPermissionCard(message);
      if (card) row.wrapper.insertBefore(card, row.activity);
    } else if (question) {
      const card = renderQuestionCard(message);
      if (card) row.wrapper.insertBefore(card, row.activity);
    }
  }

  const bits = [formatTime(message.at)];
  if (message.model) bits.push(message.model);
  if (message.hasInstruction) bits.push('含常驻指令');
  const metaText = bits.join(' · ');
  if (row.meta.textContent !== metaText) row.meta.textContent = metaText;
}

function renderMessages() {
  const conversation = activeConversation();
  // The list is re-rendered on every poll. Keep the reading position and the
  // focused control so a live reply never yanks the user out of their place.
  const previousScroll = els.messages.scrollTop;
  const wasNearBottom =
    els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 80;

  // Detaching a node blurs whatever the user was typing in, so remove only
  // what is really gone and keep the rest in place.
  for (const child of [...els.messages.children]) {
    if (!child.dataset?.messageId) child.remove();
  }

  if (!conversation) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '还没有选中的对话。点击「新建对话」开始与智能体对话。';
    els.messages.append(empty);
    els.composerInput.disabled = true;
    els.send.disabled = true;
    els.openInChat.disabled = true;
    els.chatStatus.textContent = '';
    return;
  }

  els.composerInput.disabled = false;
  els.send.disabled = false;
  els.openInChat.disabled = false;

  if (!conversation.messages.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '这个对话还没有消息，在下方输入你的任务即可开始。';
    els.messages.append(empty);
    els.chatStatus.textContent = '';
    return;
  }

  // Drop rows that no longer belong to the shown conversation (it was deleted
  // or the user switched to another one) before placing the current rows.
  const currentIds = new Set(conversation.messages.map((message) => message.id));
  for (const [id, row] of state.messageRows) {
    if (!currentIds.has(id)) {
      row.wrapper.remove();
      state.messageRows.delete(id);
    }
  }

  let index = 0;
  for (const message of conversation.messages) {
    let row = state.messageRows.get(message.id);
    if (!row) {
      row = createMessageRow(message);
      state.messageRows.set(message.id, row);
    }
    updateMessageRow(row, message);
    // Place the row at its position without moving rows that are already
    // there: re-inserting a node would drop the user's focus.
    const current = els.messages.children[index];
    if (current !== row.wrapper) {
      els.messages.insertBefore(row.wrapper, current ?? null);
    }
    index += 1;
  }

  const streaming = conversation.messages.some((item) => item.status === 'streaming');
  if (wasNearBottom) {
    els.messages.scrollTop = els.messages.scrollHeight;
  } else {
    els.messages.scrollTop = previousScroll;
  }
  els.chatStatus.textContent = streaming ? '智能体正在回复，工具活动会实时显示。' : '';
}

/**
 * @param {any} conversation
 */
function renderControls(conversation) {
  const calls = state.snapshot?.calls ?? [];
  const active = calls.filter(
    (call) =>
      call.conversationId === conversation?.id &&
      ['running', 'queued'].includes(call.status),
  );
  els.stop.hidden = active.length === 0;
  els.send.textContent = active.length ? '追加发送' : '发送';
}

function render() {
  renderAgentOptions();
  renderModelOptions();
  renderConversationList();
  renderBoard();
  renderMessages();
  renderControls(activeConversation());
  const instruction = activeConversation()?.instruction ?? '';
  if (document.activeElement !== els.instructionInput) {
    els.instructionInput.value = instruction;
  }
}

// ------------------------------------------------------------------- actions

async function selectConversation(conversationId) {
  state.activeConversationId = conversationId;
  try {
    await api(`/api/active/${encodeURIComponent(conversationId)}`, {});
  } catch {
    // The selection still applies locally even if the store write failed.
  }
  render();
}

async function createConversation() {
  try {
    const payload = await api('/api/conversations', {
      agent: els.agentSelect.value,
      instruction: els.instructionInput.value,
    });
    state.activeConversationId = payload.conversation.id;
    els.composerInput.value = '';
    await refresh();
    els.composerInput.focus();
  } catch (error) {
    showAlert(`新建对话失败：${error instanceof Error ? error.message : '未知错误'}`);
  }
}

async function sendMessage(event) {
  event.preventDefault();
  const conversation = activeConversation();
  if (!conversation) {
    showAlert('请先新建或选择一个对话。');
    return;
  }
  const text = els.composerInput.value.trim();
  if (!text) return;

  els.composerInput.value = '';
  try {
    await api(`/api/conversations/${encodeURIComponent(conversation.id)}/messages`, {
      text,
      model: selectedModel(),
    });
  } catch (error) {
    showAlert(`发送失败：${error instanceof Error ? error.message : '未知错误'}`);
  }
  await refresh();
}

async function stopActiveCall() {
  const conversation = activeConversation();
  const calls = state.snapshot?.calls ?? [];
  const active = calls
    .filter((call) => call.conversationId === conversation?.id && call.status === 'running')
    .pop();
  if (!active) {
    showAlert('当前没有正在运行的调用。');
    return;
  }
  try {
    await api(`/api/calls/${encodeURIComponent(active.id)}/cancel`, {});
  } catch (error) {
    showAlert(`停止失败：${error instanceof Error ? error.message : '未知错误'}`);
  }
  await refresh();
}

async function openDesktopSession(session) {
  const target = { id: 'session', sessionId: session.sessionId, source: 'local' };
  const navigation = host?.host?.navigation;
  if (!navigation?.open) {
    showAlert('当前宿主不支持在主界面打开会话。');
    return;
  }
  try {
    await navigation.open(target);
  } catch (error) {
    showAlert(`打开会话失败：${error instanceof Error ? error.message : '未知错误'}`);
  }
}

async function openCurrentConversationInChat() {
  const conversation = activeConversation();
  if (!conversation?.sessionId) {
    showAlert('当前对话还没有关联的会话。');
    return;
  }
  const agent = host?.agent;
  if (!agent?.open) {
    showAlert('当前宿主不支持在聊天面板打开会话。');
    return;
  }
  try {
    await agent.open(conversation.sessionId);
  } catch (error) {
    showAlert(`在聊天面板打开失败：${error instanceof Error ? error.message : '未知错误'}`);
  }
}

async function persistInstruction() {
  const conversation = activeConversation();
  if (!conversation) return;
  const instruction = els.instructionInput.value;
  if (instruction === (conversation.instruction ?? '')) return;
  try {
    await api(`/api/conversations/${encodeURIComponent(conversation.id)}`, { instruction });
  } catch (error) {
    showAlert(`保存常驻指令失败：${error instanceof Error ? error.message : '未知错误'}`);
  }
}

function switchView(view) {
  state.view = view;
  const mine = view === 'mine';
  els.tabMine.setAttribute('aria-selected', String(mine));
  els.tabBoard.setAttribute('aria-selected', String(!mine));
  els.panelMine.hidden = !mine;
  els.panelBoard.hidden = mine;
}

// ------------------------------------------------------------------ polling

async function refresh() {
  try {
    const payload = await api('/api/state');
    state.snapshot = payload;
    if (!state.activeConversationId) {
      state.activeConversationId = payload.activeConversationId ?? payload.conversations[0]?.id ?? null;
    }
    render();
    scheduleNextPoll();
  } catch (error) {
    showAlert(`读取状态失败：${error instanceof Error ? error.message : '未知错误'}`);
    scheduleNextPoll();
  }
}

function scheduleNextPoll() {
  if (state.pollTimer !== null) window.clearTimeout(state.pollTimer);
  const calls = state.snapshot?.calls ?? [];
  const busy = calls.some((call) => ['running', 'queued'].includes(call.status));
  const delay = busy ? POLL_ACTIVE_MS : POLL_IDLE_MS;
  state.pollTimer = window.setTimeout(() => {
    state.pollTimer = null;
    void refresh();
  }, delay);
}

// -------------------------------------------------------------------- wiring

els.newConversation.addEventListener('click', () => void createConversation());
els.composer.addEventListener('submit', (event) => void sendMessage(event));
els.stop.addEventListener('click', () => void stopActiveCall());
els.openInChat.addEventListener('click', () => void openCurrentConversationInChat());
els.tabMine.addEventListener('click', () => switchView('mine'));
els.tabBoard.addEventListener('click', () => switchView('board'));
els.modelSelect.addEventListener('change', () => {
  renderVariantAndEffort();
  void persistModel();
});
els.variantSelect.addEventListener('change', () => void persistModel());
els.effortSelect.addEventListener('change', () => void persistModel());
els.instructionInput.addEventListener('change', () => void persistInstruction());

async function persistModel() {
  const conversation = activeConversation();
  if (!conversation) return;
  try {
    await api(`/api/conversations/${encodeURIComponent(conversation.id)}`, {
      model: selectedModel(),
    });
  } catch (error) {
    showAlert(`保存模型失败：${error instanceof Error ? error.message : '未知错误'}`);
  }
}

els.composerInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    void sendMessage(event);
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    if (state.pollTimer !== null) {
      window.clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
    void persistInstruction();
  } else {
    void refresh();
  }
});

window.addEventListener('pagehide', () => {
  if (state.pollTimer !== null) window.clearTimeout(state.pollTimer);
  state.pollTimer = null;
});

initHostBridge();
void refresh();
