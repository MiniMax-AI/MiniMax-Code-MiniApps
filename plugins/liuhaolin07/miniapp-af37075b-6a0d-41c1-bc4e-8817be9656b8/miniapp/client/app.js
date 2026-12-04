const POLL_ACTIVE_MS = 500;
const POLL_IDLE_MS = 2500;
const VIEW_KEY = 'mcode-group-view';

const state = {
  bootId: null,
  rev: -1,
  data: null,
  agents: [],
  agentsError: null,
  selectedMentions: new Set(),
  messageEls: new Map(),
  memberKey: '',
  mentionKey: '',
  pollTimer: null,
  polling: false,
  editingMemberId: null,
  banner: null,
};

const $ = (selector) => document.querySelector(selector);

const els = {
  groupName: $('#group-name'),
  groupSub: $('#group-sub'),
  banner: $('#banner'),
  messages: $('#messages'),
  empty: $('#empty-state'),
  composer: $('#composer'),
  input: $('#composer-input'),
  hint: $('#composer-hint'),
  send: $('#btn-send'),
  mentionBar: $('#mention-bar'),
  memberList: $('#member-list'),
  agentNote: $('#agent-note'),
  panel: $('#member-panel'),
  toggleMembers: $('#btn-toggle-members'),
  stop: $('#btn-stop'),
  clear: $('#btn-clear'),
  addMember: $('#btn-add-member'),
  memberModal: $('#member-modal'),
  memberForm: $('#member-form'),
  memberTitle: $('#member-modal-title'),
  memberName: $('#member-name'),
  memberNameError: $('#member-name-error'),
  memberAgentField: $('#member-agent-field'),
  memberAgent: $('#member-agent'),
  memberAgentNote: $('#member-agent-note'),
  memberRole: $('#member-role'),
  memberInstructions: $('#member-instructions'),
  memberCoordinator: $('#member-coordinator'),
  memberError: $('#member-error'),
  memberCancel: $('#member-cancel'),
  confirmModal: $('#confirm-modal'),
  confirmTitle: $('#confirm-title'),
  confirmText: $('#confirm-text'),
  confirmOk: $('#confirm-ok'),
  confirmCancel: $('#confirm-cancel'),
  toast: $('#toast'),
};

// ------------------------------------------------------------------ theme

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
}

function applySystemTheme() {
  const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  applyTheme(dark ? 'dark' : 'light');
}

function setupTheme() {
  const hostUi = window.mcode?.miniapp?.host?.ui;
  if (hostUi?.subscribe) {
    try {
      const subscription = hostUi.subscribe(
        (snapshot) => applyTheme(snapshot?.theme),
        { onError: () => applySystemTheme() },
      );
      window.addEventListener('pagehide', () => subscription?.dispose?.(), { once: true });
      return;
    } catch {
      applySystemTheme();
      return;
    }
  }
  applySystemTheme();
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', applySystemTheme);
}

// -------------------------------------------------------------------- api

async function api(path, options = {}) {
  const response = await fetch(path, {
    method: options.method ?? 'GET',
    headers: options.body ? { 'content-type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const error = new Error(payload?.error || `http_${response.status}`);
    error.code = payload?.error || `http_${response.status}`;
    throw error;
  }
  return payload;
}

// ------------------------------------------------------------------- text

function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function renderInline(text) {
  let html = escapeHtml(text);
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(
    /(^|[\s(（])@([^\s@，。,.!?！？:：;；()（）]{1,24})/g,
    (match, prefix, name) => `${prefix}<span class="mention">@${name}</span>`,
  );
  return html;
}

function renderTextBlock(value) {
  const paragraphs = value
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
  return paragraphs
    .map((paragraph) => {
      const lines = paragraph.split('\n');
      if (lines.length > 1 && lines.every((line) => /^\s*[-*]\s+/.test(line))) {
        return `<ul>${lines
          .map((line) => `<li>${renderInline(line.replace(/^\s*[-*]\s+/, ''))}</li>`)
          .join('')}</ul>`;
      }
      if (lines.length > 1 && lines.every((line) => /^\s*\d+\.\s+/.test(line))) {
        return `<ol>${lines
          .map((line) => `<li>${renderInline(line.replace(/^\s*\d+\.\s+/, ''))}</li>`)
          .join('')}</ol>`;
      }
      return `<p>${lines.map(renderInline).join('<br />')}</p>`;
    })
    .join('');
}

function renderMarkdown(text) {
  const source = String(text ?? '');
  if (!source.trim()) return '';
  const blocks = [];
  const fence = /```[\w-]*\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match = fence.exec(source);
  while (match) {
    if (match.index > lastIndex) blocks.push({ type: 'text', value: source.slice(lastIndex, match.index) });
    blocks.push({ type: 'code', value: match[1] });
    lastIndex = fence.lastIndex;
    match = fence.exec(source);
  }
  if (lastIndex < source.length) blocks.push({ type: 'text', value: source.slice(lastIndex) });
  return blocks
    .map((block) =>
      block.type === 'code'
        ? `<pre class="code"><code>${escapeHtml(block.value.replace(/\n$/, ''))}</code></pre>`
        : renderTextBlock(block.value),
    )
    .join('');
}

function formatTime(ms) {
  if (!ms) return '';
  try {
    return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

const MEMBER_STATUS = { idle: '空闲', running: '运行中', waiting: '等你处理' };

function messageStatusText(message) {
  switch (message.status) {
    case 'streaming':
      return message.queued > 0 ? `排队中（第 ${message.queued} 位）` : '运行中';
    case 'waiting':
      return '等你回答';
    case 'error':
      return '失败';
    case 'aborted':
      return '已停止';
    case 'interrupted':
      return '已中断';
    case 'superseded':
      return '已重试';
    default:
      return '';
  }
}

function cardStateText(status) {
  switch (status) {
    case 'allowed':
      return '已允许一次';
    case 'denied':
      return '已拒绝';
    case 'cancelled':
      return '已取消';
    case 'stale':
      return '已失效（进程重启）';
    case 'answered':
      return '已回答';
    default:
      return status;
  }
}

const MEMBER_ERRORS = {
  invalid_name: '名称不能为空，不能包含 @，最多 24 个字符。',
  name_taken: '这个名称已经被占用。',
  agent_required: '请选择一个要绑定的 Agent。',
  instructions_required: '自定义角色需要填写职责指令。',
};

// ------------------------------------------------------------------ toast

let toastTimer = null;
function toast(text) {
  els.toast.textContent = text;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2600);
}

function confirmAction(title, text, okLabel = '确认') {
  return new Promise((resolve) => {
    els.confirmTitle.textContent = title;
    els.confirmText.textContent = text;
    els.confirmOk.textContent = okLabel;
    const finish = (value) => {
      els.confirmOk.removeEventListener('click', onOk);
      els.confirmCancel.removeEventListener('click', onCancel);
      els.confirmModal.removeEventListener('close', onClose);
      if (els.confirmModal.open) els.confirmModal.close();
      resolve(value);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onClose = () => finish(false);
    els.confirmOk.addEventListener('click', onOk);
    els.confirmCancel.addEventListener('click', onCancel);
    els.confirmModal.addEventListener('close', onClose);
    els.confirmModal.showModal();
  });
}

// ------------------------------------------------------------------- poll

function isActive() {
  const data = state.data;
  if (!data) return true;
  if (data.runtime.active > 0 || data.runtime.queue > 0) return true;
  return data.members.some((member) => member.status !== 'idle');
}

function schedulePoll(delay) {
  clearTimeout(state.pollTimer);
  state.pollTimer = setTimeout(() => {
    void poll();
  }, delay);
}

async function poll(options = {}) {
  if (state.polling) return;
  // A page can load while the panel is hidden; read once anyway so the first view is populated.
  if (!options.force && document.visibilityState !== 'visible') return;
  state.polling = true;
  try {
    const query = state.bootId ? `?since=${state.rev}&boot=${encodeURIComponent(state.bootId)}` : '';
    const result = await api(`/api/state${query}`);
    if (!result.unchanged) {
      state.bootId = result.bootId;
      state.rev = result.rev;
      state.data = result.state;
      state.banner = null;
      render();
    }
  } catch (error) {
    state.banner = `无法连接群服务（${error.code || 'network_error'}），稍后自动重试。`;
    renderBanner();
  } finally {
    state.polling = false;
    if (document.visibilityState === 'visible') schedulePoll(isActive() ? POLL_ACTIVE_MS : POLL_IDLE_MS);
  }
}

async function refresh() {
  clearTimeout(state.pollTimer);
  await poll({ force: true });
}

async function loadAgents() {
  try {
    const result = await api('/api/agents');
    state.agents = Array.isArray(result.agents) ? result.agents : [];
    state.agentsError = result.error ?? null;
  } catch (error) {
    state.agents = [];
    state.agentsError = error.code || 'unavailable';
  }
  renderMemberPanel();
}

// ----------------------------------------------------------------- render

function render() {
  if (!state.data) return;
  renderHeader();
  renderBanner();
  renderMemberPanel();
  renderMentionBar();
  renderMessages();
  renderComposerState();
}

function renderHeader() {
  const data = state.data;
  els.groupName.textContent = data.group.name || '工作群';
  const coordinator = data.members.find((member) => member.coordinator);
  const parts = [`${data.members.length} 位成员`];
  if (coordinator) parts.push(`协调者：${coordinator.name}`);
  if (data.runtime.active > 0 || data.runtime.queue > 0) {
    parts.push(`进行中 ${data.runtime.active}${data.runtime.queue ? `，排队 ${data.runtime.queue}` : ''}`);
  }
  els.groupSub.textContent = parts.join(' · ');
  els.stop.disabled = !(data.runtime.active > 0 || data.runtime.queue > 0);
}

function renderBanner() {
  const data = state.data;
  let text = state.banner;
  if (!text && data && data.runtime.agentAvailable === false) {
    text = '当前宿主没有授予 Agent 运行权限，成员无法发言。可以在插件详情里打开 session.run。';
  }
  els.banner.hidden = !text;
  els.banner.textContent = text || '';
}

function renderMemberPanel() {
  const data = state.data;
  if (!data) return;
  const key = JSON.stringify(
    data.members.map((member) => [member.id, member.name, member.role, member.kind, member.agentDisplayName, member.status, member.coordinator, member.sessionId]),
  );
  if (key !== state.memberKey) {
    state.memberKey = key;
    els.memberList.replaceChildren(
      ...data.members.map((member) => {
        const item = document.createElement('li');
        item.className = 'member';
        item.dataset.id = member.id;

        const head = document.createElement('div');
        head.className = 'member-head';
        const avatar = document.createElement('span');
        avatar.className = 'avatar';
        avatar.setAttribute('aria-hidden', 'true');
        avatar.textContent = member.name.slice(0, 1);
        const name = document.createElement('span');
        name.className = 'member-name';
        name.textContent = member.name + (member.coordinator ? '（协调者）' : '');
        const status = document.createElement('span');
        status.className = 'member-state';
        status.dataset.status = member.status;
        status.textContent = MEMBER_STATUS[member.status] || member.status;
        head.append(avatar, name, status);

        const role = document.createElement('p');
        role.className = 'member-role';
        role.textContent = member.role || '未填写职责';

        const agent = document.createElement('p');
        agent.className = 'member-agent';
        agent.textContent =
          member.kind === 'agent'
            ? `真实 Agent：${member.agentDisplayName || member.agentName}`
            : '自定义角色（使用默认 Agent）';

        const actions = document.createElement('div');
        actions.className = 'member-actions';
        actions.append(
          linkButton('编辑', () => openMemberModal(member)),
          linkButton('重置会话', () => resetMember(member)),
        );
        if (member.status === 'running') {
          actions.append(linkButton('停止', () => cancelMember(member)));
        }
        actions.append(
          linkButton('删除', async () => {
            const ok = await confirmAction('删除成员', `确定从群里移除「${member.name}」吗？它的会话记录会保留在本地，但不再参与群聊。`, '删除');
            if (!ok) return;
            await mutate(`/api/members/${encodeURIComponent(member.id)}`, 'DELETE', '已删除成员');
          }),
        );

        item.append(head, role, agent, actions);
        return item;
      }),
    );
  }

  const note = [];
  if (state.agentsError) note.push(`读取已配置 Agent 失败（${state.agentsError}），仍可使用自定义角色。`);
  else if (state.agents.length === 0) note.push('当前没有可绑定的已配置 Agent，可以先添加自定义角色。');
  els.agentNote.textContent = note.join(' ');
}

function linkButton(label, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn btn-link';
  button.textContent = label;
  button.addEventListener('click', () => {
    void onClick();
  });
  return button;
}

function renderMentionBar() {
  const data = state.data;
  const key = JSON.stringify(data.members.map((member) => [member.id, member.name]));
  if (key === state.mentionKey) return;
  state.mentionKey = key;
  for (const id of [...state.selectedMentions]) {
    if (!data.members.some((member) => member.id === id)) state.selectedMentions.delete(id);
  }
  els.mentionBar.replaceChildren(
    ...data.members.map((member) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'mention-chip';
      chip.dataset.id = member.id;
      chip.setAttribute('aria-pressed', String(state.selectedMentions.has(member.id)));
      chip.textContent = `@${member.name}`;
      chip.addEventListener('click', () => toggleMention(member));
      return chip;
    }),
  );
}

function toggleMention(member) {
  const token = `@${member.name} `;
  const input = els.input;
  if (state.selectedMentions.has(member.id)) {
    state.selectedMentions.delete(member.id);
    input.value = input.value.split(token).join('');
  } else {
    state.selectedMentions.add(member.id);
    if (!input.value.includes(`@${member.name}`)) {
      input.value = input.value ? `${input.value.replace(/\s*$/, ' ')}${token}` : token;
    }
  }
  for (const chip of els.mentionBar.querySelectorAll('.mention-chip')) {
    chip.setAttribute('aria-pressed', String(state.selectedMentions.has(chip.dataset.id)));
  }
  input.focus();
}

function renderComposerState() {
  const data = state.data;
  const coordinator = data.members.find((member) => member.coordinator) || data.members[0];
  els.hint.textContent = coordinator
    ? `不 @ 任何人时，由协调者「${coordinator.name}」回复。Enter 发送，Shift+Enter 换行。`
    : '先添加一位成员，再发消息。';
  els.send.disabled = data.members.length === 0;
}

function createMessageEl(message) {
  const root = document.createElement('article');
  root.className = `msg msg-${message.author}`;
  root.dataset.id = message.id;

  const avatar = document.createElement('span');
  avatar.className = 'avatar';
  avatar.setAttribute('aria-hidden', 'true');

  const body = document.createElement('div');
  body.className = 'msg-body';

  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  const name = document.createElement('span');
  name.className = 'msg-name';
  const tag = document.createElement('span');
  tag.className = 'msg-tag';
  const time = document.createElement('time');
  time.className = 'msg-time';
  const status = document.createElement('span');
  status.className = 'msg-status';
  meta.append(name, tag, time, status);

  const bubble = document.createElement('div');
  bubble.className = 'bubble';
  const error = document.createElement('p');
  error.className = 'msg-error';
  error.hidden = true;
  const activity = document.createElement('div');
  activity.className = 'activity';
  const chained = document.createElement('p');
  chained.className = 'chained';
  chained.hidden = true;
  const cards = document.createElement('div');
  cards.className = 'cards';
  const actions = document.createElement('div');
  actions.className = 'msg-actions';

  body.append(meta, bubble, error, activity, chained, cards, actions);
  root.append(avatar, body);

  return {
    root,
    avatar,
    name,
    tag,
    time,
    status,
    bubble,
    error,
    activity,
    chained,
    cards,
    actions,
    rendered: { text: null, activity: null, cards: null, actions: null },
  };
}

function cardsFor(messageId) {
  const data = state.data;
  return {
    approvals: data.approvals.filter((card) => card.messageId === messageId),
    questions: data.questions.filter((card) => card.messageId === messageId),
  };
}

function buildApprovalCard(card) {
  const el = document.createElement('div');
  el.className = `card card-approval status-${card.status}`;
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', `工具审批：${card.toolName}`);

  const title = document.createElement('p');
  title.className = 'card-title';
  title.innerHTML = `<strong>${escapeHtml(card.memberName)}</strong> 请求调用工具 <code>${escapeHtml(card.toolName)}</code>`;
  el.append(title);

  if (card.reason) {
    const reason = document.createElement('p');
    reason.className = 'card-reason';
    reason.textContent = card.reason;
    el.append(reason);
  }
  if (card.toolInput) {
    const input = document.createElement('pre');
    input.className = 'card-input';
    input.textContent = card.toolInput;
    el.append(input);
  }

  const actions = document.createElement('div');
  actions.className = 'card-actions';
  if (card.status === 'pending') {
    const allow = document.createElement('button');
    allow.type = 'button';
    allow.className = 'btn btn-primary btn-small';
    allow.textContent = '允许一次';
    allow.addEventListener('click', () => void decideApproval(card.id, 'allowOnce'));
    const deny = document.createElement('button');
    deny.type = 'button';
    deny.className = 'btn btn-small';
    deny.textContent = '拒绝';
    deny.addEventListener('click', () => void decideApproval(card.id, 'deny'));
    actions.append(allow, deny);
  } else {
    const state = document.createElement('span');
    state.className = 'card-state';
    state.textContent = cardStateText(card.status);
    actions.append(state);
  }
  el.append(actions);
  return el;
}

function buildQuestionCard(card) {
  const el = document.createElement('div');
  el.className = `card card-question status-${card.status}`;
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', `${card.memberName} 需要你回答`);

  const title = document.createElement('p');
  title.className = 'card-title';
  title.innerHTML = `<strong>${escapeHtml(card.memberName)}</strong> 需要你回答`;
  el.append(title);

  const steps = Array.isArray(card.request?.steps) ? card.request.steps : [];
  if (card.status !== 'pending') {
    const state = document.createElement('span');
    state.className = 'card-state';
    state.textContent = cardStateText(card.status);
    el.append(state);
    return el;
  }

  const form = document.createElement('form');
  form.className = 'question-form';
  const refs = [];

  steps.forEach((step, index) => {
    const fieldset = document.createElement('fieldset');
    fieldset.className = 'question-step';
    const legend = document.createElement('legend');
    legend.textContent = step.question || `问题 ${index + 1}`;
    fieldset.append(legend);
    if (step.description) {
      const description = document.createElement('p');
      description.className = 'card-reason';
      description.textContent = step.description;
      fieldset.append(description);
    }
    const multiple = step.selectionMode === 'multiple';
    const name = `step-${card.id}-${step.id}`;
    for (const option of step.options ?? []) {
      const label = document.createElement('label');
      label.className = 'option';
      const input = document.createElement('input');
      input.type = multiple ? 'checkbox' : 'radio';
      input.name = name;
      input.value = option.id;
      label.append(input, document.createTextNode(option.label));
      if (option.description) {
        const desc = document.createElement('span');
        desc.className = 'option-desc';
        desc.textContent = option.description;
        label.append(desc);
      }
      fieldset.append(label);
    }
    const otherLabel = document.createElement('label');
    otherLabel.className = 'option';
    const otherInput = document.createElement('input');
    otherInput.type = multiple ? 'checkbox' : 'radio';
    otherInput.name = name;
    otherInput.value = '__other__';
    const otherText = document.createElement('input');
    otherText.type = 'text';
    otherText.className = 'input other-text';
    otherText.placeholder = '其他（可填写）';
    otherLabel.append(otherInput, document.createTextNode('其他'), otherText);
    fieldset.append(otherLabel);
    form.append(fieldset);
    refs.push({ step, name, otherText });
  });

  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'btn btn-primary btn-small';
  submit.textContent = '提交回答';
  form.append(submit);

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const answers = refs.map(({ step, name, otherText }) => {
      const checked = [...form.querySelectorAll(`input[name="${CSS.escape(name)}"]:checked`)].map((input) => input.value);
      const other = checked.includes('__other__');
      return {
        stepId: step.id,
        selectedOptionIds: checked.filter((value) => value !== '__other__'),
        selectedOther: other,
        ...(other ? { otherText: otherText.value } : {}),
      };
    });
    submit.disabled = true;
    void submitAnswers(card.id, answers).finally(() => {
      submit.disabled = false;
    });
  });

  el.append(form);
  return el;
}

function updateMessageEl(entry, message) {
  const member = message.memberId ? state.data.members.find((item) => item.id === message.memberId) : null;
  entry.avatar.textContent = (message.name || '?').slice(0, 1);
  entry.name.textContent = message.author === 'user' ? '我' : message.name;
  entry.tag.textContent = member?.kind === 'agent' ? member.agentDisplayName || member.agentName || '' : '';
  entry.time.textContent = formatTime(message.createdAt);
  const statusText = messageStatusText(message);
  entry.status.textContent = statusText;
  entry.status.dataset.status = message.status;
  entry.status.hidden = !statusText;

  const text = `${message.text ?? ''}${message.streaming ?? ''}`;
  if (text !== entry.rendered.text) {
    entry.rendered.text = text;
    entry.bubble.innerHTML = renderMarkdown(text);
    entry.bubble.hidden = !text.trim();
  }

  entry.error.hidden = !message.error;
  entry.error.textContent = message.error || '';

  const activityKey = JSON.stringify(message.activity ?? []);
  if (activityKey !== entry.rendered.activity) {
    entry.rendered.activity = activityKey;
    entry.activity.replaceChildren(
      ...(message.activity ?? []).map((item) => {
        const chip = document.createElement('span');
        chip.className = 'chip';
        if (item.ok === true) chip.dataset.ok = 'true';
        if (item.ok === false) chip.dataset.ok = 'false';
        chip.textContent = `${item.name}${item.ok === true ? ' · 完成' : item.ok === false ? ' · 失败' : ' · 进行中'}`;
        return chip;
      }),
    );
  }

  const chained = message.chained ?? [];
  entry.chained.hidden = chained.length === 0;
  entry.chained.textContent = chained.length ? `已点名：${chained.join('、')}` : '';

  const { approvals, questions } = cardsFor(message.id);
  const cardsKey = JSON.stringify([
    approvals.map((card) => [card.id, card.status]),
    questions.map((card) => [card.id, card.status]),
  ]);
  if (cardsKey !== entry.rendered.cards) {
    entry.rendered.cards = cardsKey;
    entry.cards.replaceChildren(
      ...approvals.map(buildApprovalCard),
      ...questions.map(buildQuestionCard),
    );
  }

  const canOpen = Boolean(message.sessionId) && Boolean(window.mcode?.miniapp?.agent?.open);
  const actionsKey = JSON.stringify([message.status, Boolean(message.retry), canOpen]);
  if (actionsKey !== entry.rendered.actions) {
    entry.rendered.actions = actionsKey;
    const actions = [];
    if (message.status === 'streaming' || message.status === 'waiting') {
      actions.push(linkButton('停止', () => cancelMemberById(message.memberId)));
    }
    if (message.status === 'error' && message.retry) {
      actions.push(linkButton('重试', () => retryMessage(message.id)));
    }
    if (canOpen) {
      actions.push(
        linkButton('在会话中查看', () => {
          void window.mcode.miniapp.agent.open(message.sessionId).catch(() => {
            toast('无法打开会话侧栏');
          });
        }),
      );
    }
    entry.actions.replaceChildren(...actions);
  }
}

function renderMessages() {
  const data = state.data;
  const container = els.messages;
  const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 140;

  els.empty.hidden = data.messages.length > 0;

  const seen = new Set();
  let previous = null;
  for (const message of data.messages) {
    let entry = state.messageEls.get(message.id);
    if (!entry) {
      entry = createMessageEl(message);
      state.messageEls.set(message.id, entry);
    }
    updateMessageEl(entry, message);
    seen.add(message.id);
    const expected = previous ? previous.nextElementSibling : container.firstElementChild;
    if (entry.root !== expected) container.insertBefore(entry.root, expected);
    previous = entry.root;
  }
  for (const [id, entry] of state.messageEls) {
    if (!seen.has(id)) {
      entry.root.remove();
      state.messageEls.delete(id);
    }
  }

  if (nearBottom) container.scrollTop = container.scrollHeight;
}

// ---------------------------------------------------------------- actions

async function mutate(path, method, successText, body) {
  try {
    await api(path, { method, body });
    if (successText) toast(successText);
    await refresh();
    return true;
  } catch (error) {
    toast(`操作失败：${error.code || 'unknown'}`);
    return false;
  }
}

async function sendMessage() {
  const text = els.input.value.trim();
  if (!text) {
    toast('先写点内容再发送');
    els.input.focus();
    return;
  }
  els.send.disabled = true;
  try {
    await api('/api/messages', {
      method: 'POST',
      body: { text, mentions: [...state.selectedMentions] },
    });
    els.input.value = '';
    state.selectedMentions.clear();
    for (const chip of els.mentionBar.querySelectorAll('.mention-chip')) {
      chip.setAttribute('aria-pressed', 'false');
    }
    await refresh();
    els.messages.scrollTop = els.messages.scrollHeight;
  } catch (error) {
    toast(`发送失败：${error.code || 'unknown'}`);
  } finally {
    els.send.disabled = state.data ? state.data.members.length === 0 : false;
    els.input.focus();
  }
}

async function decideApproval(id, decision) {
  try {
    await api(`/api/approvals/${encodeURIComponent(id)}`, { method: 'POST', body: { decision } });
  } catch (error) {
    toast(`审批失败：${error.code || 'unknown'}`);
  }
  await refresh();
}

async function submitAnswers(id, answers) {
  try {
    await api(`/api/questions/${encodeURIComponent(id)}`, { method: 'POST', body: { answers } });
  } catch (error) {
    toast(`提交失败：${error.code || 'unknown'}`);
  }
  await refresh();
}

async function retryMessage(messageId) {
  await mutate('/api/retry', 'POST', '已重新排队', { messageId });
}

async function cancelMemberById(memberId) {
  if (!memberId) return;
  await mutate(`/api/members/${encodeURIComponent(memberId)}/cancel`, 'POST', '已停止');
}

async function cancelMember(member) {
  await cancelMemberById(member.id);
}

async function resetMember(member) {
  const ok = await confirmAction('重置会话', `「${member.name}」会忘记之前的对话，下次发言从新会话开始。`, '重置');
  if (!ok) return;
  await mutate(`/api/members/${encodeURIComponent(member.id)}/reset`, 'POST', '已重置会话');
}

// ------------------------------------------------------------ member form

function selectedKind() {
  const checked = els.memberForm.querySelector('input[name="member-kind"]:checked');
  return checked?.value === 'role' ? 'role' : 'agent';
}

function syncKindFields() {
  const kind = selectedKind();
  els.memberAgentField.hidden = kind !== 'agent';
  if (kind === 'agent') {
    els.memberAgentNote.textContent = state.agents.length
      ? '成员会使用这个 Agent 的完整能力，并保持自己的会话记忆。'
      : '当前没有可绑定的已配置 Agent，请改用自定义角色。';
  }
}

function fillAgentOptions(selected) {
  els.memberAgent.replaceChildren(
    ...state.agents.map((agent) => {
      const option = document.createElement('option');
      option.value = agent.name;
      option.textContent = agent.primary ? `${agent.displayName}（默认）` : agent.displayName;
      option.dataset.display = agent.displayName;
      return option;
    }),
  );
  if (selected) els.memberAgent.value = selected;
}

async function openMemberModal(member) {
  state.editingMemberId = member?.id ?? null;
  els.memberTitle.textContent = member ? '编辑成员' : '添加成员';
  els.memberError.hidden = true;
  els.memberNameError.hidden = true;
  els.memberName.value = member?.name ?? '';
  els.memberRole.value = member?.role ?? '';
  els.memberInstructions.value = member?.instructions ?? '';
  els.memberCoordinator.checked = member?.coordinator === true;
  const kind = member?.kind ?? (state.agents.length ? 'agent' : 'role');
  for (const input of els.memberForm.querySelectorAll('input[name="member-kind"]')) {
    input.checked = input.value === kind;
  }
  if (!state.agents.length && !member) await loadAgents();
  fillAgentOptions(member?.agentName ?? undefined);
  if (!state.agents.length && kind === 'agent') {
    for (const input of els.memberForm.querySelectorAll('input[name="member-kind"]')) {
      input.checked = input.value === 'role';
    }
  }
  syncKindFields();
  els.memberModal.showModal();
  els.memberName.focus();
}

function closeMemberModal() {
  if (els.memberModal.open) els.memberModal.close();
}

async function submitMemberForm(event) {
  event.preventDefault();
  els.memberError.hidden = true;
  els.memberNameError.hidden = true;
  const name = els.memberName.value.trim();
  if (!name || name.includes('@')) {
    els.memberNameError.textContent = MEMBER_ERRORS.invalid_name;
    els.memberNameError.hidden = false;
    els.memberName.focus();
    return;
  }
  const kind = selectedKind();
  const agentOption = els.memberAgent.selectedOptions[0];
  const body = {
    name,
    kind,
    agentName: kind === 'agent' ? els.memberAgent.value || null : null,
    agentDisplayName: kind === 'agent' ? agentOption?.dataset.display ?? null : null,
    role: els.memberRole.value.trim(),
    instructions: els.memberInstructions.value.trim(),
    coordinator: els.memberCoordinator.checked,
  };
  const editing = state.editingMemberId;
  try {
    if (editing) {
      await api(`/api/members/${encodeURIComponent(editing)}`, { method: 'PATCH', body });
      toast('已保存成员');
    } else {
      await api('/api/members', { method: 'POST', body });
      toast('已添加成员');
    }
    closeMemberModal();
    await refresh();
  } catch (error) {
    els.memberError.textContent = MEMBER_ERRORS[error.code] || `保存失败（${error.code || 'unknown'}）`;
    els.memberError.hidden = false;
  }
}

// ------------------------------------------------------------- view state

function saveViewState() {
  try {
    sessionStorage.setItem(
      VIEW_KEY,
      JSON.stringify({ draft: els.input.value, scrollTop: els.messages.scrollTop }),
    );
  } catch {
    /* View state is a convenience only. */
  }
}

function restoreViewState() {
  try {
    const raw = sessionStorage.getItem(VIEW_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (typeof saved?.draft === 'string' && saved.draft) els.input.value = saved.draft;
    if (Number.isFinite(saved?.scrollTop)) {
      requestAnimationFrame(() => {
        els.messages.scrollTop = saved.scrollTop;
      });
    }
  } catch {
    /* Ignore malformed view state. */
  }
}

// ------------------------------------------------------------------ wiring

function wire() {
  els.composer.addEventListener('submit', (event) => {
    event.preventDefault();
    void sendMessage();
  });

  els.input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    void sendMessage();
  });

  els.input.addEventListener('input', () => {
    const value = els.input.value;
    for (const member of state.data?.members ?? []) {
      const present = value.includes(`@${member.name}`);
      if (present) state.selectedMentions.add(member.id);
      else state.selectedMentions.delete(member.id);
    }
    for (const chip of els.mentionBar.querySelectorAll('.mention-chip')) {
      chip.setAttribute('aria-pressed', String(state.selectedMentions.has(chip.dataset.id)));
    }
  });

  els.stop.addEventListener('click', () => {
    void mutate('/api/stop', 'POST', '已停止全部成员');
  });

  els.clear.addEventListener('click', async () => {
    const ok = await confirmAction('清空对话', '会删除群里的全部消息和审批记录，并重置所有成员的会话。', '清空');
    if (!ok) return;
    await mutate('/api/clear', 'POST', '已清空对话');
  });

  els.addMember.addEventListener('click', () => {
    void openMemberModal(null);
  });

  els.memberCancel.addEventListener('click', closeMemberModal);
  els.memberForm.addEventListener('submit', (event) => {
    void submitMemberForm(event);
  });
  for (const input of els.memberForm.querySelectorAll('input[name="member-kind"]')) {
    input.addEventListener('change', syncKindFields);
  }

  els.toggleMembers.addEventListener('click', () => {
    const open = els.panel.classList.toggle('open');
    els.toggleMembers.setAttribute('aria-expanded', String(open));
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      clearTimeout(state.pollTimer);
      saveViewState();
      return;
    }
    void refresh();
  });

  window.addEventListener('pagehide', saveViewState);
}

setupTheme();
wire();
restoreViewState();
void (async () => {
  await poll({ force: true });
  await loadAgents();
})();
