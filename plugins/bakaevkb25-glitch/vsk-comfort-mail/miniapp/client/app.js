/**
 * Веб-клиент корпоративной почты ВСК Комфорт.
 * Все изменения идут через API узла Mini App; клиент хранит только вид.
 */

const state = {
  accounts: [],
  folders: [],
  messages: [],
  activeAccountId: '',
  activeFolder: 'inbox',
  query: '',
  selectedId: '',
  detail: null,
  preferences: { theme: 'system', density: 'comfortable', signatures: {} },
  loading: true,
  error: '',
  attachments: [],
  draftId: '',
};

const el = {
  accountList: document.getElementById('account-list'),
  folderList: document.getElementById('folder-list'),
  messageList: document.getElementById('message-list'),
  reader: document.getElementById('reader'),
  listTitle: document.getElementById('list-title'),
  listMeta: document.getElementById('list-meta'),
  brandDomain: document.getElementById('brand-domain'),
  search: document.getElementById('search-input'),
  composeButton: document.getElementById('compose-button'),
  settingsButton: document.getElementById('settings-button'),
  themeButton: document.getElementById('theme-button'),
  composeModal: document.getElementById('compose-modal'),
  composeForm: document.getElementById('compose-form'),
  composeTo: document.getElementById('compose-to'),
  composeCc: document.getElementById('compose-cc'),
  composeBcc: document.getElementById('compose-bcc'),
  composeSubject: document.getElementById('compose-subject'),
  composeBody: document.getElementById('compose-body'),
  composeFiles: document.getElementById('compose-files'),
  composeAttachmentList: document.getElementById('compose-attachment-list'),
  composeError: document.getElementById('compose-error'),
  composeHint: document.getElementById('compose-hint'),
  composeDraft: document.getElementById('compose-draft'),
  composeSend: document.getElementById('compose-send'),
  settingsModal: document.getElementById('settings-modal'),
  settingsForm: document.getElementById('settings-form'),
  settingsSignature: document.getElementById('settings-signature'),
  settingsDensity: document.getElementById('settings-density'),
  settingsError: document.getElementById('settings-error'),
  toastRegion: document.getElementById('toast-region'),
};

const FOLDER_LABELS = {
  inbox: 'Входящие',
  sent: 'Отправленные',
  drafts: 'Черновики',
  archive: 'Архив',
  spam: 'Спам',
  trash: 'Корзина',
};

const stateKey = 'vsk-mail-view-state';

async function api(path, options) {
  const response = await fetch(path, {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const message = payload?.message ?? 'Не удалось выполнить запрос';
    throw new Error(message);
  }
  return payload;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => {
    if (char === '&') return '&amp;';
    if (char === '<') return '&lt;';
    if (char === '>') return '&gt;';
    if (char === '"') return '&quot;';
    return '&#39;';
  });
}

function formatDate(iso) {
  const date = new Date(iso);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const time = date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return time;
  const yesterday = new Date(now.getTime() - 86400000);
  if (date.toDateString() === yesterday.toDateString()) return 'Вчера, ' + time;
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) + ', ' + time;
  }
  return date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' }) + ', ' + time;
}

function formatSize(bytes) {
  if (!bytes) return '0 КБ';
  if (bytes < 1024) return bytes + ' Б';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' КБ';
  return (bytes / 1024 / 1024).toFixed(1) + ' МБ';
}

function showToast(text, kind) {
  const node = document.createElement('div');
  node.className = 'toast toast--' + (kind ?? 'success');
  node.textContent = text;
  el.toastRegion.append(node);
  setTimeout(() => node.remove(), 4200);
}

function applyTheme() {
  const theme = state.preferences.theme ?? 'system';
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.density = state.preferences.density ?? 'comfortable';
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.resolvedTheme = dark ? 'dark' : 'light';
}

function saveViewState() {
  try {
    localStorage.setItem(
      stateKey,
      JSON.stringify({
        accountId: state.activeAccountId,
        folder: state.activeFolder,
        selectedId: state.selectedId,
        query: state.query,
        theme: state.preferences.theme,
        density: state.preferences.density,
      }),
    );
  } catch {
    // Хранилище может быть недоступно — вид восстановится по умолчанию.
  }
}

function restoreViewState() {
  try {
    const raw = localStorage.getItem(stateKey);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.accountId) state.activeAccountId = saved.accountId;
    if (saved.folder) state.activeFolder = saved.folder;
    if (saved.selectedId) state.selectedId = saved.selectedId;
    if (typeof saved.query === 'string') state.query = saved.query;
    if (saved.theme) state.preferences.theme = saved.theme;
    if (saved.density) state.preferences.density = saved.density;
    el.search.value = state.query;
  } catch {
    // Повреждённое сохранённое состояние игнорируем.
  }
}

async function loadState({ keepSelection = true } = {}) {
  state.loading = true;
  renderList();
  try {
    const params = new URLSearchParams({
      account: state.activeAccountId,
      folder: state.activeFolder,
      q: state.query,
    });
    const data = await api('/api/state?' + params.toString());
    state.accounts = data.accounts ?? [];
    state.folders = data.folders ?? [];
    state.messages = data.messages ?? [];
    state.activeAccountId = data.activeAccountId ?? state.activeAccountId;
    state.activeFolder = data.activeFolder ?? state.activeFolder;
    state.preferences = data.preferences ?? state.preferences;
    state.loading = false;
    state.error = '';

    if (!keepSelection || !state.messages.some((item) => item.id === state.selectedId)) {
      state.selectedId = '';
      state.detail = null;
    }

    applyTheme();
    renderSidebar();
    renderList();
    if (state.selectedId) await openMessage(state.selectedId, { silent: true });
    else renderReader();
    saveViewState();
  } catch (error) {
    state.loading = false;
    state.error = error.message;
    renderList();
    renderReader();
  }
}

function renderSidebar() {
  el.accountList.innerHTML = state.accounts
    .map(
      (account) => `
      <li>
        <button type="button" class="account-item ${account.id === state.activeAccountId ? 'is-active' : ''}"
          data-account="${escapeHtml(account.id)}" aria-current="${account.id === state.activeAccountId}">
          <span class="account-item__icon" aria-hidden="true">
            <svg viewBox="0 0 20 20" width="14" height="14">
              <rect x="2.5" y="4" width="15" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.6" />
              <path d="M3 5.5l7 5 7-5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
            </svg>
          </span>
          <span class="account-item__text">
            ${escapeHtml(account.displayName)}
            <span class="account-item__mail mono">${escapeHtml(account.address)}</span>
          </span>
          ${account.unread ? `<span class="badge">${account.unread}</span>` : ''}
        </button>
      </li>`,
    )
    .join('');

  el.folderList.innerHTML = state.folders
    .map(
      (folder) => `
      <li>
        <button type="button" class="folder-item ${folder.id === state.activeFolder && !state.query ? 'is-active' : ''}"
          data-folder="${escapeHtml(folder.id)}" aria-current="${folder.id === state.activeFolder && !state.query}">
          <span class="account-item__icon" aria-hidden="true">
            <svg viewBox="0 0 20 20" width="14" height="14">
              <path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h3.2l1.6 2h7.2A1.5 1.5 0 0 1 17.5 7.5v7A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5v-9z"
                fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" />
            </svg>
          </span>
          <span class="folder-item__text">${escapeHtml(folder.name)}</span>
          ${folder.unread ? `<span class="badge">${folder.unread}</span>` : ''}
        </button>
      </li>`,
    )
    .join('');

  const account = state.accounts.find((item) => item.id === state.activeAccountId);
  el.brandDomain.textContent = account ? account.address : 'vskcomfort.ru';
}

function renderList() {
  if (state.loading) {
    el.listTitle.textContent = FOLDER_LABELS[state.activeFolder] ?? 'Почта';
    el.listMeta.textContent = 'Загрузка…';
    el.messageList.innerHTML = '<div class="skeleton"></div>'.repeat(5);
    return;
  }

  if (state.error) {
    el.listTitle.textContent = 'Почта';
    el.listMeta.textContent = 'Не удалось загрузить';
    el.messageList.innerHTML =
      '<div class="empty-state"><div class="empty-state__inner">' +
      '<h2>Нет связи с почтовым сервисом</h2>' +
      '<p>' + escapeHtml(state.error) + '</p></div></div>';
    return;
  }

  el.listTitle.textContent = state.query ? 'Результаты поиска' : FOLDER_LABELS[state.activeFolder] ?? 'Почта';
  const unread = state.messages.filter((message) => !message.read).length;
  el.listMeta.textContent = state.messages.length
    ? state.messages.length + ' ' + plural(state.messages.length, 'письмо', 'письма', 'писем') + (unread ? ' · непрочитанных: ' + unread : '')
    : 'Писем нет';

  if (!state.messages.length) {
    el.messageList.innerHTML =
      '<div class="empty-state"><div class="empty-state__inner">' +
      '<span class="empty-state__icon" aria-hidden="true">' +
      '<svg viewBox="0 0 24 24" width="20" height="20"><rect x="2.5" y="5" width="19" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3.5 7l8.5 6 8.5-6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>' +
      '</span>' +
      '<h2>' + (state.query ? 'Ничего не найдено' : 'В этой папке пока пусто') + '</h2>' +
      '<p>' +
      (state.query
        ? 'Попробуйте другой запрос — поиск идёт по теме, тексту и адресам.'
        : 'Новые письма этого ящика появятся здесь.') +
      '</p></div></div>';
    return;
  }

  el.messageList.innerHTML = state.messages
    .map(
      (message) => `
      <button type="button" role="listitem" class="message-row ${message.read ? '' : 'is-unread'} ${message.id === state.selectedId ? 'is-selected' : ''}"
        data-message="${escapeHtml(message.id)}">
        <span class="message-row__from">${escapeHtml(message.from.name || message.from.address)}</span>
        <span class="message-row__date">${escapeHtml(formatDate(message.date))}</span>
        <span class="message-row__subject">${escapeHtml(message.subject || 'Без темы')}</span>
        <span class="message-row__snippet">${escapeHtml(message.snippet)}</span>
        <span class="message-row__flags">
          ${message.starred ? '<span class="chip chip--star">В избранном</span>' : ''}
          ${message.attachmentCount ? '<span class="chip">Вложений: ' + message.attachmentCount + '</span>' : ''}
          ${!message.read ? '<span class="chip chip--unread">Новое</span>' : ''}
        </span>
      </button>`,
    )
    .join('');
}

function plural(count, one, few, many) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function renderReader() {
  const message = state.detail;
  if (!message) {
    el.reader.innerHTML =
      '<div class="empty-state"><div class="empty-state__inner">' +
      '<span class="empty-state__icon" aria-hidden="true">' +
      '<svg viewBox="0 0 24 24" width="20" height="20"><rect x="2.5" y="5" width="19" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3.5 7l8.5 6 8.5-6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>' +
      '</span>' +
      '<h2>Выберите письмо</h2>' +
      '<p>Откройте сообщение из списка слева — здесь появится его содержимое.</p>' +
      '</div></div>';
    return;
  }

  const attachments = message.attachments?.length
    ? '<section class="reader__attachments"><h3>Вложения</h3><ul class="attachment-list">' +
      message.attachments
        .map(
          (attachment, index) =>
            '<li class="attachment-item">' +
            '<span aria-hidden="true">' +
            '<svg viewBox="0 0 20 20" width="15" height="15"><path d="M5 3.5h6l4 4v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M11 3.5v4h4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>' +
            '</span>' +
            '<span class="attachment-item__name">' + escapeHtml(attachment.name) + '</span>' +
            '<span class="attachment-item__size">' + escapeHtml(formatSize(attachment.size)) + '</span>' +
            '</li>',
        )
        .join('') +
      '</ul></section>'
    : '';

  const signature =
    message.folder === 'sent' && state.preferences.signatures?.[message.accountId]
      ? '<div class="reader__signature">' + escapeHtml(state.preferences.signatures[message.accountId]) + '</div>'
      : '';

  el.reader.innerHTML =
    '<header class="reader__head">' +
    '<div>' +
    '<h2 class="reader__subject">' + escapeHtml(message.subject || 'Без темы') + '</h2>' +
    '<p class="reader__meta">От: <strong>' + escapeHtml(message.from.name || message.from.address) + '</strong> &lt;' + escapeHtml(message.from.address) + '&gt;' +
    ' · ' + escapeHtml(formatDate(message.date)) +
    (message.to?.length ? ' · Кому: ' + escapeHtml(message.to.map((item) => item.address).join(', ')) : '') +
    '</p>' +
    '</div></header>' +
    '<div class="reader__actions">' +
    '<button type="button" class="ghost-button" data-action="reply">Ответить</button>' +
    '<button type="button" class="ghost-button" data-action="forward">Переслать</button>' +
    '<button type="button" class="ghost-button" data-action="star">' + (message.starred ? 'Убрать из избранного' : 'В избранное') + '</button>' +
    '<button type="button" class="ghost-button" data-action="archive">В архив</button>' +
    '<button type="button" class="ghost-button" data-action="delete">Удалить</button>' +
    '</div>' +
    '<div class="reader__body">' + escapeHtml(message.body) + '</div>' +
    signature +
    attachments;
}

async function openMessage(id, { silent = false } = {}) {
  state.selectedId = id;
  renderList();
  try {
    const data = await api('/api/message/' + encodeURIComponent(id) + '?account=' + encodeURIComponent(state.activeAccountId));
    state.detail = data.message;
    if (!data.message.read && !silent) {
      await api('/api/message/read', {
        method: 'POST',
        body: JSON.stringify({ id, accountId: state.activeAccountId, read: true }),
      });
      const row = state.messages.find((item) => item.id === id);
      if (row) row.read = true;
    }
    renderReader();
    renderList();
    saveViewState();
  } catch (error) {
    state.detail = null;
    renderReader();
    showToast(error.message, 'error');
  }
}

async function mutate(path, payload) {
  try {
    await api(path, { method: 'POST', body: JSON.stringify(payload) });
    await loadState();
    return true;
  } catch (error) {
    showToast(error.message, 'error');
    return false;
  }
}

function openCompose(prefill = {}) {
  state.attachments = [];
  state.draftId = prefill.draftId ?? '';
  el.composeForm.reset();
  el.composeTo.value = prefill.to ?? '';
  el.composeCc.value = prefill.cc ?? '';
  el.composeBcc.value = '';
  el.composeSubject.value = prefill.subject ?? '';
  el.composeBody.value = prefill.body ?? '';
  el.composeError.hidden = true;
  el.composeHint.textContent = 'Отправка из ящика ' + (currentAccount()?.address ?? '');
  renderAttachments();
  el.composeModal.hidden = false;
  el.composeTo.focus();
}

function closeCompose() {
  el.composeModal.hidden = true;
}

function currentAccount() {
  return state.accounts.find((item) => item.id === state.activeAccountId) ?? null;
}

function renderAttachments() {
  el.composeAttachmentList.innerHTML = state.attachments
    .map(
      (attachment, index) =>
        '<li class="attachment-chip">' +
        escapeHtml(attachment.name) +
        ' <button type="button" data-remove-attachment="' + index + '" aria-label="Убрать ' + escapeHtml(attachment.name) + '">×</button>' +
        '</li>',
    )
    .join('');
}

async function readFiles(files) {
  for (const file of Array.from(files).slice(0, 5)) {
    if (file.size > 2 * 1024 * 1024) {
      showToast('Файл ' + file.name + ' больше 2 МБ — пропущен', 'error');
      continue;
    }
    const content = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
    if (!content) continue;
    state.attachments.push({ name: file.name, size: file.size, type: file.type, content });
  }
  renderAttachments();
}

async function submitCompose(event) {
  event.preventDefault();
  el.composeError.hidden = true;
  const payload = {
    accountId: state.activeAccountId,
    to: el.composeTo.value,
    cc: el.composeCc.value,
    bcc: el.composeBcc.value,
    subject: el.composeSubject.value,
    body: el.composeBody.value,
    attachments: state.attachments,
    draftId: state.draftId,
  };
  el.composeSend.disabled = true;
  try {
    const result = await api('/api/message/send', { method: 'POST', body: JSON.stringify(payload) });
    closeCompose();
    await loadState();
    const delivered = result.delivered?.length
      ? ' Доставлено внутри компании: ' + result.delivered.join(', ') + '.'
      : ' Внешним адресатам письмо поставлено в очередь SMTP-сервера.';
    showToast('Письмо отправлено.' + delivered, 'success');
  } catch (error) {
    el.composeError.textContent = error.message;
    el.composeError.hidden = false;
  } finally {
    el.composeSend.disabled = false;
  }
}

async function saveDraft() {
  try {
    const result = await api('/api/draft/save', {
      method: 'POST',
      body: JSON.stringify({
        accountId: state.activeAccountId,
        id: state.draftId || undefined,
        to: el.composeTo.value,
        cc: el.composeCc.value,
        bcc: el.composeBcc.value,
        subject: el.composeSubject.value,
        body: el.composeBody.value,
        attachments: state.attachments,
      }),
    });
    state.draftId = result.message.id;
    closeCompose();
    await loadState();
    showToast('Черновик сохранён', 'success');
  } catch (error) {
    el.composeError.textContent = error.message;
    el.composeError.hidden = false;
  }
}

function openSettings() {
  const account = currentAccount();
  el.settingsSignature.value = state.preferences.signatures?.[account?.id] ?? '';
  el.settingsDensity.value = state.preferences.density ?? 'comfortable';
  el.settingsError.hidden = true;
  el.settingsModal.hidden = false;
  el.settingsSignature.focus();
}

async function submitSettings(event) {
  event.preventDefault();
  const account = currentAccount();
  if (!account) return;
  try {
    const data = await api('/api/preferences', {
      method: 'POST',
      body: JSON.stringify({
        density: el.settingsDensity.value,
        signatures: { [account.id]: el.settingsSignature.value },
      }),
    });
    state.preferences = data.preferences;
    applyTheme();
    el.settingsModal.hidden = true;
    await loadState();
    showToast('Настройки сохранены', 'success');
  } catch (error) {
    el.settingsError.textContent = error.message;
    el.settingsError.hidden = false;
  }
}

function handleReaderAction(action) {
  const message = state.detail;
  if (!message) return;
  if (action === 'reply') {
    openCompose({
      to: message.from.address,
      subject: message.subject.startsWith('Re:') ? message.subject : 'Re: ' + message.subject,
      body: '\n\n--- Исходное сообщение ---\nОт: ' + message.from.name + ' <' + message.from.address + '>\n' + message.body,
    });
    return;
  }
  if (action === 'forward') {
    openCompose({
      subject: message.subject.startsWith('Fwd:') ? message.subject : 'Fwd: ' + message.subject,
      body: '\n\n--- Пересылаемое сообщение ---\nОт: ' + message.from.name + ' <' + message.from.address + '>\n' + message.body,
    });
    return;
  }
  if (action === 'star') {
    void mutate('/api/message/star', { id: message.id, accountId: state.activeAccountId });
    return;
  }
  if (action === 'archive') {
    void mutate('/api/message/move', { id: message.id, accountId: state.activeAccountId, folder: 'archive' });
    return;
  }
  if (action === 'delete') {
    void mutate('/api/message/delete', { id: message.id, accountId: state.activeAccountId });
  }
}

function bindEvents() {
  el.accountList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-account]');
    if (!button) return;
    state.activeAccountId = button.dataset.account;
    state.selectedId = '';
    state.detail = null;
    void loadState();
  });

  el.folderList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-folder]');
    if (!button) return;
    state.activeFolder = button.dataset.folder;
    state.selectedId = '';
    state.detail = null;
    if (state.query) {
      state.query = '';
      el.search.value = '';
    }
    void loadState();
  });

  el.messageList.addEventListener('click', (event) => {
    const row = event.target.closest('[data-message]');
    if (!row) return;
    void openMessage(row.dataset.message);
  });

  el.reader.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    handleReaderAction(button.dataset.action);
  });

  let searchTimer = null;
  el.search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = el.search.value.trim();
      void loadState();
    }, 220);
  });

  el.composeButton.addEventListener('click', () => openCompose());
  el.composeForm.addEventListener('submit', submitCompose);
  el.composeDraft.addEventListener('click', saveDraft);
  el.composeFiles.addEventListener('change', (event) => {
    void readFiles(event.target.files);
    event.target.value = '';
  });
  el.composeAttachmentList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-remove-attachment]');
    if (!button) return;
    state.attachments.splice(Number(button.dataset.removeAttachment), 1);
    renderAttachments();
  });

  el.settingsButton.addEventListener('click', openSettings);
  el.settingsForm.addEventListener('submit', submitSettings);

  el.themeButton.addEventListener('click', async () => {
    const order = ['system', 'light', 'dark'];
    const current = state.preferences.theme ?? 'system';
    const next = order[(order.indexOf(current) + 1) % order.length];
    state.preferences.theme = next;
    applyTheme();
    saveViewState();
    showToast('Тема: ' + (next === 'system' ? 'системная' : next === 'light' ? 'светлая' : 'тёмная'));
    try {
      const data = await api('/api/preferences', {
        method: 'POST',
        body: JSON.stringify({ theme: next }),
      });
      state.preferences = data.preferences;
    } catch {
      // Тема применяется сразу, даже если сервер недоступен.
    }
  });

  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-close-modal]')) {
      closeCompose();
      el.settingsModal.hidden = true;
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!el.composeModal.hidden) closeCompose();
      if (!el.settingsModal.hidden) el.settingsModal.hidden = true;
    }
    if (event.key === 'c' && !event.ctrlKey && !event.metaKey) {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      event.preventDefault();
      openCompose();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveViewState();
    else void loadState();
  });
}

async function main() {
  restoreViewState();
  bindEvents();
  applyTheme();
  await loadState();
}

void main();
