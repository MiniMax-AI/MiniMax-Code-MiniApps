import { markdownToPlainText, renderMarkdown, resetMarkdown } from './markdown.mjs';
import { getLanguage, t } from './i18n.mjs';
import { createCompactChat } from './compact-chat.mjs';
import { projectSessionView } from './compact-task-state.mjs';

const STATUS_KEYS = { running: 'desk.statusRunning', error: 'status.error', completed: 'status.completed', aborted: 'status.aborted', idle: 'status.idle', needs_answer: 'status.needsAnswer' };
const statusLabel = (status) => (STATUS_KEYS[status] ? t(STATUS_KEYS[status]) : t('desk.toView'));
const textOf = (value) => typeof value === 'string' ? value : '';
const failureCode = (error) => textOf(error?.code) || textOf(error?.message) || textOf(error) || 'result_unknown';
// A completed live turn returns to raw idle. Only that observed completion
// promotes idle; newer running/error/aborted facts must retain their status.
export const taskStatus = (row) => row?.needsAnswer === true ? 'needs_answer'
  : row?.status === 'idle' && row.liveCompleted === true ? 'completed'
    : textOf(row?.status) || textOf(row?.displayStatus);

/** Task notifications and their complete replies stay beside the pet. */
export function createCompactPetView({
  container, getAnchor, onClose, onSelectTask, onOpenSession, onChangeView, onSelectChat, onAppendDraft, onOpenProject, quota,
}) {
  if (!container?.ownerDocument) throw new TypeError('A compact pet container is required.');
  const doc = container.ownerDocument;
  const hadRootClass = container.classList.contains('compact-pet-card');
  container.classList.add('compact-pet-card');
  container.hidden = true;
  let disposed = false, opened = false, view = 'tasks', reminders = { items: [] };
  let allSessions = null, taskSelection = {}, detailBackView = 'tasks', originId = null;
  let notificationSelection = null;
  let chatSessions = [], projects = [];
  let paintedDetailId = null, openToken = 0;
  let language;
  let panelMotion;
  const restFrame = { clipPath: 'inset(0 0 0 0 round 12px)' };

  function reveal(show, animate = true) {
    const liveStyle = panelMotion ? doc.defaultView.getComputedStyle(container) : null;
    const interrupted = liveStyle && { clipPath: liveStyle.clipPath };
    panelMotion?.cancel();
    panelMotion = undefined;
    container.inert = !show;
    if (show) container.hidden = false;
    if (!animate || !container.animate || doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      container.hidden = !show;
      return;
    }
    const anchor = getAnchor?.() || { width: 84, height: 42 };
    const side = Math.max(0, (container.offsetWidth - anchor.width) / 2);
    const bottom = Math.max(0, container.offsetHeight - anchor.height);
    const narrow = { clipPath: `inset(0 ${side}px ${bottom}px ${side}px round 12px)` };
    const wide = { clipPath: `inset(0 0 ${bottom}px 0 round 12px)`, offset: .45 };
    const frames = interrupted ? [interrupted, show ? restFrame : narrow] :
      show ? [narrow, wide, restFrame] : [restFrame, wide, narrow];
    const motion = container.animate(frames,
      { duration: show ? 220 : 155, easing: 'cubic-bezier(.2,.65,.25,1)', fill: 'both' });
    panelMotion = motion;
    motion.onfinish = () => {
      if (panelMotion !== motion) return;
      panelMotion = undefined;
      container.hidden = !show;
      motion.cancel();
    };
  }
  const rows = new Map();
  const setText = (node, value) => { const next = String(value ?? ''); if (node.textContent !== next) node.textContent = next; };
  const element = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const callbacks = [];
  const bind = (node, event, listener) => { node.addEventListener(event, listener); callbacks.push(() => node.removeEventListener(event, listener)); };
  const button = (label, className, handler) => {
    const node = element('button', `compact-button ${className || ''}`.trim(), label);
    node.type = 'button'; bind(node, 'click', handler);
    return node;
  };
  const selection = () => {
    const source = view === 'detail' && notificationSelection ? notificationSelection : taskSelection;
    const id = textOf(source.selectedSessionId);
    return { id,
      session: id && source.session?.sessionId === id ? source.session : null,
      detail: id && source.detail?.sessionId === id ? source.detail : null,
      available: source.availability === 'ready',
      steps: source.steps || [],
      loading: source.detailLoading,
      error: source.detailError,
      canOpenHost: source.canOpenHost !== false,
    };
  };
  const call = async (callback, ...args) => {
    if (disposed) return { ok: false, code: 'disposed' };
    try { return await callback?.(...args); }
    catch (error) { return { ok: false, code: failureCode(error) }; }
  };

  const header = element('div', 'compact-header');
  const state = element('span', 'compact-state'); state.setAttribute('role', 'status');
  const closeButton = button('×', 'compact-close', () => {
    if (disposed) return;
    if (onClose) void call(onClose);
    else api.close();
  });
  const switchView = button('', 'compact-switch', () => {
    const next = view === 'chat' ? 'tasks' : 'chat';
    if (onChangeView) void call(onChangeView, next);
    else api.open(next);
  });
  header.append(state, switchView, closeButton);

  const tasksPane = element('div', 'compact-tasks compact-body');
  const taskList = element('ul', 'compact-task-list');
  const empty = element('li', 'compact-empty', t('desk.emptyRecent'));
  const tasksFooter = element('div', 'compact-footer');
  const allTasks = button('', 'compact-link', () => api.open('allTasks'));
  tasksFooter.append(allTasks); tasksPane.append(taskList, tasksFooter);

  const detailPane = element('div', 'compact-detail');
  const detailHead = element('div', 'compact-detail-head');
  const detailTitle = element('strong', 'compact-detail-title');
  const detailStatus = element('span', 'compact-detail-status'); detailStatus.setAttribute('role', 'status');
  detailHead.append(detailTitle, detailStatus);
  // Only the reply scrolls; the title and the actions stay pinned so a long title or a
  // long reply can never push the buttons out of the 280px card.
  const detailBody = element('div', 'compact-detail-body');
  const detailSteps = element('ul', 'compact-detail-steps');
  const detailReply = element('div', 'compact-detail-reply md');
  detailReply.tabIndex = 0;
  detailBody.append(detailSteps, detailReply);
  const detailFooter = element('div', 'compact-footer');
  const back = button('', 'compact-detail-back compact-link', () => api.open(detailBackView));
  const openHint = element('p', 'compact-hint'); openHint.setAttribute('role', 'status'); openHint.hidden = true;
  const setHint = (text, kind = 'info') => { setText(openHint, text); openHint.dataset.kind = kind; openHint.hidden = !openHint.textContent; };
  // The Host checks user activation, so the callback must run synchronously inside the
  // click on the open button or on a deliverable card in the reply.
  function triggerOpenSession() {
    const { id, canOpenHost } = selection();
    if (disposed || !id || !canOpenHost || typeof onOpenSession !== 'function' || openSession.disabled) return;
    const token = ++openToken;
    openSession.disabled = true; setHint(t('desk.openHint'));
    void call(onOpenSession, id).then((result) => {
      if (disposed || token !== openToken) return;
      openSession.disabled = false;
      const failed = result?.ok === false;
      setHint(textOf(result?.text) || (failed ? t('desk.openFailed', { code: failureCode(result) }) : ''), textOf(result?.kind) || (failed ? 'error' : 'info'));
    });
  }
  const openSession = button(t('tasks.open'), 'compact-open', triggerOpenSession);
  detailFooter.append(back, openSession);
  detailPane.append(detailHead, detailBody, detailFooter, openHint);
  const chat = createCompactChat({
    document: doc, onSelect: onSelectChat, onOpen: onOpenSession, onAppend: onAppendDraft, onOpenProject,
  });
  container.append(header, tasksPane, detailPane, chat.root);
  if (quota) container.append(quota.panel);

  function paintTasks() {
    const reminderItems = Array.isArray(reminders?.items) ? reminders.items : Array.isArray(reminders) ? reminders : [];
    const items = view === 'allTasks' && Array.isArray(allSessions) ? allSessions : reminderItems;
    const visible = [], seen = new Set();
    for (const item of items) {
      if (!textOf(item?.sessionId) || seen.has(item.sessionId)) continue;
      seen.add(item.sessionId); visible.push(item);
      if (view !== 'allTasks' && visible.length === 3) break;
    }
    const keep = new Set(visible.map((item) => item.sessionId));
    for (const [id, row] of rows) if (!keep.has(id)) { row.node.remove(); rows.delete(id); }
    if (visible.length) empty.remove();
    for (const [index, item] of visible.entries()) {
      let row = rows.get(item.sessionId);
      if (!row) {
        row = { item, node: element('li', 'compact-task') };
        row.title = button('', 'compact-task-title', () => { void call(onSelectTask, row.item.sessionId); });
        row.status = element('span', 'compact-task-status');
        row.preview = element('p', 'compact-task-preview');
        row.node.append(row.title, row.status, row.preview); rows.set(item.sessionId, row);
      }
      row.item = item;
      setText(row.title, textOf(item.title) || t('desk.untitled'));
      row.title.setAttribute('aria-label', t('desk.taskAria', { title: textOf(item.title) || t('desk.untitled') }));
      setText(row.preview, item.needsAnswer === true ? t('status.needsAnswer') : markdownToPlainText(textOf(item.previewText))); row.preview.hidden = !row.preview.textContent;
      const status = taskStatus(item);
      setText(row.status, statusLabel(status)); row.status.dataset.status = status;
      row.title.disabled = typeof onSelectTask !== 'function';
      if (taskList.children[index] !== row.node) taskList.insertBefore(row.node, taskList.children[index] || null);
    }
    setText(empty, view === 'allTasks' ? t('desk.emptyAll') : t('desk.emptyRecent'));
    allTasks.hidden = view === 'allTasks';
    if (!visible.length && empty.parentNode !== taskList) taskList.append(empty);
  }

  function paintDetail() {
    const sel = selection();
    const { id, session, detail, available, loading, canOpenHost } = sel;
    const projected = projectSessionView(sel);
    const needsAnswer = projected.phase === 'needs_answer';
    const status = taskStatus(session) || taskStatus(detail);
    setText(detailTitle, textOf(session?.title) || textOf(detail?.title) || t('desk.reply'));
    setText(detailStatus, !available ? t('desk.unavailableShort')
      : session?.provisional && status === 'idle' ? t('status.unconfirmed') : statusLabel(status));
    detailStatus.dataset.status = !available ? 'unavailable' : status;
    let text;
    let isInertStatus = true;
    if (!projected.available) text = t('desk.unavailable');
    else if (needsAnswer) text = t('status.needsAnswer');
    // A background refresh keeps the matching reply mounted; a short loading
    // placeholder would shrink its scroll range and reset a reader's position.
    else if (loading && !detail) text = t('desk.loading');
    else if (projected.readError) text = t('desk.replyFailed', { code: projected.readError });
    else if (!id) text = t('desk.chooseTask');
    else if (projected.showLoading) text = t('desk.loading');
    else if (projected.phase === 'error') text = projected.turnError || t('status.errorText');
    else if (projected.replyText) { text = projected.replyText; isInertStatus = false; }
    else if (projected.isAborted) text = t('status.abortedText');
    else text = t('desk.replyEmpty');
    // Status and error copy stay inert plain text; only an actual assistant reply is parsed as markdown.
    if (isInertStatus) {
      const hadMarkup = detailReply.dataset.mdSource !== undefined || detailReply.firstElementChild !== null;
      resetMarkdown(detailReply);
      if (hadMarkup) detailReply.textContent = String(text ?? '');
      else setText(detailReply, text);
    } else {
      renderMarkdown(detailReply, text, { sessionId: available && canOpenHost ? id : undefined,
        onOpenSession: typeof onOpenSession === 'function' ? triggerOpenSession : undefined });
    }
    if (projected.steps.length !== detailSteps.children.length || projected.steps.some((label, index) => detailSteps.children[index].textContent !== label)) {
      detailSteps.replaceChildren(...projected.steps.map((label) => element('li', '', label)));
    }
    detailSteps.hidden = projected.steps.length === 0;
    detailPane.setAttribute('aria-busy', String(available && !needsAnswer && loading === true));
    if (paintedDetailId !== id) {
      detailReply.scrollTop = 0; detailBody.scrollTop = 0; paintedDetailId = id;
      openToken++; openSession.disabled = false; setHint('');
    }
    openSession.hidden = typeof onOpenSession !== 'function' || !available || !canOpenHost || !id;
    setText(openSession, needsAnswer ? t('tasks.goAnswer') : t('tasks.open'));
    openSession.setAttribute('aria-label', t('desk.openAria', {
      action: needsAnswer ? t('tasks.goAnswer') : t('tasks.open'),
      title: textOf(session?.title) || textOf(detail?.title) || t('tasks.openFallback'),
    }));
  }

  function paint() {
    if (disposed || !opened) return;
    // Labels follow the interface language, which the page resolves after this view exists.
    closeButton.setAttribute('aria-label', t('desk.closePanel'));
    detailReply.setAttribute('aria-label', t('desk.replyAria'));
    setText(allTasks, t('tasks.all'));
    setText(back, t('tasks.back'));
    tasksPane.hidden = !['tasks', 'allTasks'].includes(view); detailPane.hidden = view !== 'detail';
    const chatting = view === 'chat';
    setText(state, chatting ? t('chat.title') : view === 'tasks' ? t('desk.panelState.tasks') : view === 'allTasks' ? t('desk.panelState.allTasks') : t('desk.panelState.detail'));
    setText(switchView, chatting ? t('app.tabTasks') : t('chat.title'));
    if (language !== getLanguage()) {
      language = getLanguage();
      chat.translate();
      quota?.translate();
    }
    if (quota) quota.panel.hidden = !chatting;
    if (chatting) {
      const { id, session, detail, steps, loading, error } = selection();
      const allowed = chatSessions.some((row) => row.sessionId === id);
      chat.update({ sessions: chatSessions, id: allowed ? id : '', session: allowed ? session : null, detail: allowed ? detail : null,
        steps: allowed ? steps : [], originId, projects,
        availability: taskSelection.availability,
        loading: allowed ? loading : taskSelection.detailLoading, error: allowed ? error : taskSelection.detailError });
    }
    chat.setVisible(chatting);
    if (view === 'detail') paintDetail();
    else if (!chatting) paintTasks();
  }

  const api = {
    get opened() { return opened && !disposed; },
    get view() { return view; },
    get progressSlot() { return header; },
    viewing(id) {
      return opened && (view === 'chat' ? chat.viewing(id) : view === 'detail' &&
        selection().id === id && Boolean(selection().available && selection().detail));
    },
    update(next = {}) {
      if (disposed) return;
      reminders = next.reminders || { items: [] };
      allSessions = Array.isArray(next.allSessions) ? next.allSessions : null;
      chatSessions = next.chatSessions || [];
      projects = next.projects || [];
      taskSelection = next.taskSelection || {};
      notificationSelection = next.notificationSelection || null;
      originId = next.originId || null;
      paint();
    },
    open(next = 'tasks') {
      if (disposed || !['tasks', 'allTasks', 'detail', 'chat'].includes(next)) return false;
      if (next === 'detail' && ['tasks', 'allTasks'].includes(view)) detailBackView = view;
      const entering = !opened;
      view = next;
      opened = true;
      paint();
      if (entering) reveal(true);
      return true;
    },
    close({ animate = true } = {}) {
      if (disposed || (!opened && (animate || container.hidden))) return;
      opened = false;
      // Freeze the last layout while the panel exits. Reset the picker for the next open.
      chat.suspend();
      reveal(false, animate);
    },
    dispose() {
      if (disposed) return;
      disposed = true; opened = false;
      panelMotion?.cancel(); panelMotion = undefined;
      chat.dispose();
      for (const unbind of callbacks) unbind();
      header.remove(); tasksPane.remove(); detailPane.remove(); rows.clear();
      container.hidden = true;
      if (!hadRootClass) container.classList.remove('compact-pet-card');
    },
  };
  paint(); return api;
}
