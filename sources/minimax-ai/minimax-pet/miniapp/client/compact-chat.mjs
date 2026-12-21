import { t } from './i18n.mjs';
import { renderMarkdown } from './markdown.mjs';
import { projectSessionView } from './compact-task-state.mjs';

export function createCompactChat({ document: doc, onSelect, onOpen, onAppend, onOpenProject }) {
  const element = (tag, className, parent) => {
    const node = doc.createElement(tag);
    node.className = className;
    parent?.append(node);
    return node;
  };
  const root = element('section', 'compact-chat');
  const projectRow = element('div', 'chat-inline-project', root);
  const projectLabel = element('label', '', projectRow);
  projectLabel.htmlFor = 'pet-chat-project';
  const projectPicker = element('select', '', projectRow);
  projectPicker.id = 'pet-chat-project';
  const selector = element('div', 'chat-sessions', root);
  const picker = element('button', 'chat-picker', selector);
  picker.type = 'button';
  picker.setAttribute('aria-expanded', 'false');
  picker.setAttribute('aria-controls', 'pet-chat-projects');
  const pickerLabel = element('span', 'chat-picker-label', picker);
  const chevron = element('span', 'chat-picker-chevron', picker);
  chevron.setAttribute('aria-hidden', 'true');
  const create = element('button', 'compact-button chat-new', selector);
  create.type = 'button'; create.textContent = '+';
  const newForm = element('form', 'chat-inline-compose');
  const newInput = element('textarea', 'chat-input', newForm);
  newInput.rows = 1;
  newInput.maxLength = 100_000;
  const handoff = element('button', 'compact-button chat-inline-send', newForm);
  handoff.type = 'submit';
  handoff.textContent = '↗';
  selector.insertBefore(newForm, create);
  const newHint = element('p', 'compact-hint chat-status', root);
  newHint.setAttribute('role', 'status');
  const projectList = element('div', 'chat-project-list', root);
  projectList.id = 'pet-chat-projects';
  projectList.hidden = true;
  const content = element('div', 'chat-content', root);
  const chatSteps = element('ul', 'compact-detail-steps chat-steps', content);
  chatSteps.hidden = true;
  const preview = element('div', 'chat-preview md', content);
  const status = element('p', 'compact-hint chat-status', content);
  status.setAttribute('role', 'status');
  const actions = element('div', 'chat-actions', content);
  const open = element('button', 'compact-button chat-open', actions);
  open.type = 'button';
  const form = element('form', 'chat-composer', content);
  const draft = element('textarea', 'chat-input', form);
  draft.rows = 1;
  draft.maxLength = 100_000;
  const submit = element('button', 'compact-button chat-draft-submit', form);
  submit.type = 'submit';
  const feedback = element('p', 'compact-hint chat-feedback', content);
  feedback.setAttribute('role', 'status');
  content.hidden = true;
  let current = {}, busy = false, optionsKey = '', replyId = '', readableId = '', visible = false, disposed = false;
  let pickerOpen = false, rowButtons = [], composing = false;
  let feedbackTicket = 0, feedbackTimer;
  let projectKey, chosenProject, newNotice;
  let callbacks = { select: onSelect, open: onOpen, append: onAppend };

  // A navigation can resolve after the same chat has been closed and reopened.
  function clearFeedback() {
    feedbackTicket++;
    clearTimeout(feedbackTimer);
    feedback.textContent = '';
    feedback.hidden = true;
  }
  clearFeedback();

  function showFeedback(ticket, result) {
    if (disposed || ticket !== feedbackTicket) return;
    feedback.textContent = result?.text || '';
    feedback.dataset.kind = result?.kind || 'info';
    feedback.hidden = !feedback.textContent;
    if (result?.kind === 'ok') feedbackTimer = setTimeout(clearFeedback, 3000);
  }

  function projectId() {
    return chosenProject || current.projects?.find((project) => !project.path)?.id || current.projects?.[0]?.id;
  }

  function paintProjectPicker(projects) {
    const options = projects.map((project) => ({ id: project.id, name: project.name ||
      project.path.replace(/[/\\]+$/u, '').split(/[/\\]/u).at(-1) || t('chat.noProject') }));
    const key = JSON.stringify(options);
    if (key !== projectKey) {
      projectKey = key;
      projectPicker.replaceChildren(...options.map(({ id, name }) => {
        const option = doc.createElement('option'); option.value = id; option.textContent = name; return option;
      }));
    }
    if (!projects.some((project) => project.id === chosenProject)) chosenProject = undefined;
    projectPicker.value = projectId() || '';
    projectRow.hidden = !projects.length;
    projectPicker.disabled = busy;
  }

  function paintSessions(sessions, id) {
    const key = JSON.stringify([t('chat.untitled'), t('chat.empty'), t('status.running'), id, sessions.map((row) =>
      [row.sessionId, row.title, row.status])]);
    if (optionsKey === key) return;
    optionsKey = key;
    const focused = doc.activeElement?.dataset.sessionId;
    const scroll = projectList.scrollTop;
    const fragment = doc.createDocumentFragment();
    rowButtons = [];
    for (const row of sessions) {
      const button = element('button', 'chat-session-row', fragment);
      button.type = 'button';
      button.dataset.sessionId = row.sessionId;
      const title = element('span', 'chat-session-label', button);
      title.textContent = row.title || t('chat.untitled');
      title.title = title.textContent;
      if (row.status === 'running') {
        const state = element('span', 'chat-session-running', button);
        state.setAttribute('aria-label', t('status.running'));
      }
      if (row.sessionId === id) {
        button.setAttribute('aria-current', 'true');
        const check = element('span', 'chat-session-check', button);
        check.textContent = '✓';
        check.setAttribute('aria-hidden', 'true');
      }
      rowButtons.push(button);
    }
    if (!rowButtons.length) element('p', 'chat-empty', fragment).textContent = t('chat.empty');
    projectList.replaceChildren(fragment);
    projectList.scrollTop = scroll;
    if (focused) rowButtons.find((button) => button.dataset.sessionId === focused)?.focus({ preventScroll: true });
  }

  function paint() {
    if (!visible || disposed) return;
    const { sessions = [], projects = [], availability, loading, error, originId, steps = [] } = current;
    const ready = availability === 'ready';
    paintProjectPicker(projects);
    const project = projectId();
    const matches = project ? sessions.filter((row) => row.projectId === project) : [];
    const session = matches.find((row) => row.sessionId === current.id);
    const id = session?.sessionId;
    // The Host selection can still belong to the project the user just left.
    const projected = projectSessionView(id
      ? { id, session, detail: current.detail, availability, loading, error, steps }
      : { availability });
    if (!ready || composing) pickerOpen = false;
    const label = session?.title || t('chat.choose');
    pickerLabel.textContent = label;
    pickerLabel.title = label;
    picker.dataset.selected = id || '';
    picker.setAttribute('aria-expanded', String(pickerOpen));
    projectList.hidden = !pickerOpen;
    if (pickerOpen) paintSessions(matches, id);
    picker.hidden = composing;
    picker.disabled = !ready || busy;
    selector.classList.toggle('is-composing', composing);
    create.disabled = busy || !composing && (!onOpenProject || !project);
    create.textContent = composing ? '‹' : '+';
    create.title = t(composing ? 'chat.inline.back' : 'chat.inline.new');
    create.setAttribute('aria-label', create.title);
    newForm.hidden = !composing;
    newInput.disabled = busy;
    handoff.disabled = busy || !project || !newInput.value.trim();
    newHint.hidden = !composing || !newNotice?.text;
    newHint.textContent = newNotice?.text || '';
    newHint.dataset.kind = newNotice?.kind || 'info';
    open.hidden = !ready || !id || !callbacks.open;
    open.disabled = busy;
    open.textContent = session?.needsAnswer ? t('tasks.goAnswer') : t('chat.openNative');
    const canAppend = ready && id && id === originId && callbacks.append;
    form.hidden = !canAppend;
    draft.disabled = busy;
    submit.disabled = busy || !draft.value.trim();
    const liveSteps = id ? projected.steps : [];
    if (liveSteps.length !== chatSteps.children.length || liveSteps.some((labelText, idx) => chatSteps.children[idx].textContent !== labelText)) {
      chatSteps.replaceChildren(...liveSteps.map((labelText) => {
        const li = doc.createElement('li'); li.textContent = labelText; return li;
      }));
    }
    chatSteps.hidden = liveSteps.length === 0;
    const text = id ? projected.replyText : '';
    preview.hidden = !text;
    if (replyId !== id) { replyId = id; preview.scrollTop = 0; }
    renderMarkdown(preview, text || '', { sessionId: ready ? id : undefined,
      onOpenSession: ready && id && callbacks.open ? () => perform(callbacks.open, id) : undefined });
    const runningHint = projected.phase === 'needs_answer' ? t('status.needsAnswer')
      : projected.phase === 'running' ? (liveSteps.at(-1) || t('status.running')) : '';
    const isErrorStatus = Boolean(projected.readError || (id && projected.phase === 'error'));
    const hint = !ready ? t(availability === 'connecting' ? 'availability.connectingShort' : 'chat.hostUnavailable')
      : projected.readError ? t('desk.replyFailed', { code: projected.readError })
      : id && projected.phase === 'error' ? (projected.turnError || t('status.errorText'))
      : runningHint && !text ? runningHint
      : id && projected.isAborted ? t('status.abortedText')
      : projected.showLoading && !text ? t('desk.loading')
      : session?.provisional && text ? t('tasks.recentUnconfirmed')
      : id && projected.isEmptyIdle ? t('desk.replyEmpty') : '';
    status.textContent = hint;
    status.dataset.kind = isErrorStatus ? 'error' : 'info';
    status.hidden = !hint;
    content.hidden = composing || pickerOpen || (chatSteps.hidden && preview.hidden && open.hidden && form.hidden && status.hidden && feedback.hidden);
    readableId = ready && !content.hidden && !loading && !projected.readError && !session?.provisional &&
      (projected.phase === 'idle' || projected.phase === 'completed') &&
      (!preview.hidden || (projected.isEmptyIdle && !status.hidden)) ? id : '';
  }

  function setPickerOpen(opened, focus = false) {
    if (pickerOpen === opened) return;
    pickerOpen = opened;
    paint();
    if (pickerOpen && !doc.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      projectList.animate?.([{ opacity: 0, transform: 'translateY(-4px)' }, { opacity: 1, transform: 'none' }],
        { duration: 145, easing: 'ease-out' });
    }
    if (focus) picker.focus({ preventScroll: true });
  }

  function selectRow(id) {
    setPickerOpen(false, true);
    if (id === current.id) return;
    clearFeedback();
    const ticket = feedbackTicket;
    Promise.resolve().then(() => callbacks.select?.(id)).catch((error) => {
      showFeedback(ticket, { kind: 'error', text: t('chat.actionError', { code: error?.code || 'result_unknown' }) });
      paint();
    });
  }

  // Calling the bridge directly in the gesture preserves short-lived user activation.
  function perform(action, value) {
    if (!action || busy || disposed) return;
    busy = true;
    clearFeedback();
    const ticket = feedbackTicket;
    let pending;
    try { pending = action(value); } catch (error) { pending = Promise.reject(error); }
    paint();
    Promise.resolve(pending).then((result) => {
      showFeedback(ticket, result?.ok === false && !result.text
        ? { kind: 'error', text: t('chat.actionError', { code: result.code || 'result_unknown' }) } : result);
      if (action === callbacks.append && result?.kind === 'ok' && draft.value === value) draft.value = '';
    }, (error) => {
      showFeedback(ticket, { kind: 'error', text: t('chat.actionError', { code: error?.code || error?.message || 'result_unknown' }) });
    }).finally(() => { busy = false; paint(); });
  }
  picker.addEventListener('click', () => setPickerOpen(!pickerOpen));
  picker.addEventListener('keydown', (event) => {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    setPickerOpen(true);
    const target = rowButtons.find((button) => button.dataset.sessionId === current.id) ||
      (event.key === 'ArrowUp' ? rowButtons.at(-1) : rowButtons[0]);
    target?.focus();
  });
  projectList.addEventListener('click', (event) => {
    const id = event.target.closest('.chat-session-row')?.dataset.sessionId;
    if (id) selectRow(id);
  });
  projectList.addEventListener('keydown', (event) => {
    const index = rowButtons.indexOf(doc.activeElement);
    if (index < 0) return;
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? rowButtons.length - 1 :
      event.key === 'ArrowDown' ? Math.min(rowButtons.length - 1, index + 1) : event.key === 'ArrowUp' ? Math.max(0, index - 1) : null;
    if (target === null) return;
    event.preventDefault();
    rowButtons[target].focus();
  });
  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !pickerOpen) return;
    event.preventDefault();
    event.stopPropagation();
    setPickerOpen(false, true);
  });
  const outside = (event) => {
    if (pickerOpen && !picker.contains(event.target) && !projectList.contains(event.target) && !projectRow.contains(event.target)) setPickerOpen(false);
  };
  doc.addEventListener('pointerdown', outside);
  create.addEventListener('click', () => {
    setPickerOpen(false);
    clearFeedback();
    composing = !composing;
    newNotice = null;
    paint();
    (composing ? newInput : picker).focus({ preventScroll: true });
  });
  projectPicker.addEventListener('change', () => { clearFeedback(); chosenProject = projectPicker.value; newNotice = null; paint(); });
  newInput.addEventListener('input', () => { handoff.disabled = busy || !projectId() || !newInput.value.trim(); });
  newForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (handoff.disabled || !composing) return;
    const value = newInput.value.trim(), project = projectId();
    if (!value || !project || !onOpenProject) return;
    busy = true;
    let copy, navigation;
    try { copy = doc.defaultView.navigator.clipboard.writeText(value); }
    catch (error) { copy = Promise.reject(error); }
    try { navigation = onOpenProject(project); }
    catch (error) { navigation = Promise.reject(error); }
    paint();
    void Promise.allSettled([copy, navigation]).then(([copied, opened]) => {
      if (disposed) return;
      if (opened.status === 'rejected' || opened.value?.kind !== 'ok') {
        newNotice = { kind: 'error', text: opened.value?.text || t('chat.project.unavailable') };
      } else if (copied.status === 'rejected') {
        newNotice = { kind: 'error', text: t('chat.project.copyFailed') };
      } else newNotice = { kind: 'info', text: t('chat.project.draftCopied') };
      busy = false;
      paint();
    });
  });
  open.addEventListener('click', () => perform(callbacks.open, current.id));
  draft.addEventListener('input', () => { submit.disabled = busy || !draft.value.trim(); });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!form.hidden && draft.value.trim()) perform(callbacks.append, draft.value);
  });

  return {
    root,
    viewing(id) {
      return visible && Boolean(id) && readableId === id;
    },
    suspend() { clearFeedback(); visible = false; pickerOpen = false; },
    setVisible(value) {
      const entering = value && !visible;
      if (visible && !value) clearFeedback();
      visible = value;
      root.hidden = !value;
      if (!value) pickerOpen = false;
      if (entering) paint();
    },
    update(snapshot) {
      if (snapshot.id !== current.id || snapshot.availability !== current.availability ||
          snapshot.session?.activityRevision !== current.session?.activityRevision ||
          snapshot.session?.observedTurnId !== current.session?.observedTurnId ||
          snapshot.session?.status !== current.session?.status) clearFeedback();
      current = snapshot;
      paint();
    },
    translate() {
      projectList.setAttribute('aria-label', t('chat.choose'));
      preview.setAttribute('aria-label', t('chat.latest'));
      draft.placeholder = t('chat.draft');
      draft.setAttribute('aria-label', t('chat.draft'));
      submit.textContent = t('chat.append');
      projectLabel.textContent = t('chat.project.label');
      newInput.placeholder = t('chat.inline.placeholder');
      newInput.setAttribute('aria-label', newInput.placeholder);
      handoff.title = t('chat.project.handoff');
      handoff.setAttribute('aria-label', handoff.title);
      paint();
    },
    dispose() { disposed = true; clearFeedback(); callbacks = {}; doc.removeEventListener('pointerdown', outside); root.remove(); },
  };
}
