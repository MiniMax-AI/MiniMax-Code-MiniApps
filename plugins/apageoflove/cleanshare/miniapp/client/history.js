import { outputName } from './zip.js';

const maxBytes = 256 * 1024 * 1024;
const dates = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false });

function validEntry(entry) {
  return entry && typeof entry.id === 'string' && /^[\w-]+$/.test(entry.id) &&
    (entry.kind === 'text' || entry.kind === 'image') && typeof entry.at === 'string' &&
    Number.isFinite(Date.parse(entry.at)) && Number.isSafeInteger(entry.bytes) &&
    entry.bytes >= 0 && entry.bytes <= maxBytes;
}

async function request(method, { entry, body, signal } = {}) {
  const path = entry ? `/history/${encodeURIComponent(entry.id)}` : '/history';
  const headers = { 'X-CleanShare': '1' };
  if (body) headers['Content-Type'] = body.type;
  const response = await fetch(path, {
    method, headers, body, signal, mode: 'same-origin', redirect: 'error', cache: 'no-store',
    // Omit the page URL without suppressing the Origin required by POST and DELETE.
    credentials: 'omit', referrer: '', referrerPolicy: 'same-origin',
  });
  if (!response.ok) throw new Error();
  if (method === 'GET' && entry) {
    const blob = await response.blob();
    const mime = entry.kind === 'image' ? 'image/png' : 'text/plain';
    if (blob.size !== entry.bytes || blob.type.split(';')[0].trim() !== mime) throw new Error();
    return blob;
  }
  return response.json();
}

function size(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

function element(tag, id, text = '') {
  const node = document.createElement(tag);
  if (id) node.id = id;
  node.textContent = text;
  return node;
}

function button(id, label, action, style = '') {
  const node = element('button', id, label);
  node.type = 'button';
  node.className = style;
  node.addEventListener('click', action);
  return node;
}

export function historyPanel(save) {
  const dialog = element('dialog', 'history-dialog');
  const header = element('header');
  const title = element('h2', 'history-title', '历史');
  const back = button('history-back', '返回', () => showList(current?.row), 'quiet');
  const dismiss = button('history-close', '关闭', close, 'quiet push');
  header.append(back, title, dismiss);
  const status = element('p', 'history-status');
  status.setAttribute('role', 'status');
  const list = element('div', 'history-list');
  const preview = element('div', 'history-preview');
  preview.tabIndex = 0;
  preview.setAttribute('role', 'region');
  preview.setAttribute('aria-label', '脱敏副本');
  const footer = element('footer');
  const hint = element('span', null, '本机最多保留 30 份，合计不超过 256 MiB。');
  hint.className = 'hint';
  const clear = button('history-clear', '清空历史', ask, 'quiet push');
  const remove = button('history-delete', '删除', ask, 'quiet');
  const download = button('history-download', '下载', downloadCopy, 'primary push');
  footer.append(hint, clear, remove, download);

  const question = element('dialog', 'history-question');
  const prompt = element('h2', 'history-prompt');
  const actions = element('div');
  actions.className = 'dialog-actions';
  const cancel = button('history-cancel', '取消', () => question.close());
  const confirm = button('history-confirm', '确认删除', deleteCopies, 'primary');
  actions.append(cancel, confirm);
  question.setAttribute('aria-labelledby', prompt.id);
  question.append(prompt, element('p', null, '删除后无法恢复。'), actions);
  dialog.setAttribute('aria-labelledby', title.id);
  dialog.append(header, status, list, preview, footer, question);
  document.body.append(dialog);
  dialog.addEventListener('close', () => {
    if (!dialog.open) close();
  });

  let writes = Promise.resolve();
  let controller;
  let current = null;
  let copy = null;
  let imageUrl = null;

  // Keep confirmed writes in order across panel closes. Only the caller sees its own failure.
  function write(operation) {
    const pending = writes.then(operation);
    writes = pending.catch(() => {});
    return pending;
  }

  function store(blob) {
    const pending = write(async () => {
      if (!(blob instanceof Blob) || blob.size > maxBytes ||
          !['text/plain;charset=utf-8', 'image/png'].includes(blob.type)) throw new Error();
      const { entry } = await request('POST', { body: blob });
      if (!validEntry(entry) || entry.bytes !== blob.size ||
          entry.kind !== (blob.type === 'image/png' ? 'image' : 'text')) throw new Error();
      return entry;
    });
    // A late image export can change the list, including evicting the oldest copy.
    if (dialog.open) loadList();
    return pending;
  }

  function dropCopy() {
    if (imageUrl) URL.revokeObjectURL(imageUrl);
    imageUrl = copy = null;
    preview.replaceChildren();
    preview.hidden = true;
    download.disabled = true;
  }

  function release() {
    controller?.abort();
    if (question.open) question.close();
    current = null;
    status.textContent = '';
    dropCopy();
  }

  function showList(focus = dismiss) {
    release();
    title.textContent = '历史';
    back.hidden = remove.hidden = download.hidden = true;
    list.hidden = hint.hidden = clear.hidden = false;
    if (dialog.open) focus.focus();
  }

  async function loadList() {
    showList();
    list.replaceChildren();
    clear.disabled = true;
    status.textContent = '正在读取历史…';
    controller = new AbortController();
    const { signal } = controller;
    try {
      await writes;
      if (signal.aborted) return;
      const { entries } = await request('GET', { signal });
      if (signal.aborted || !dialog.open) return;
      if (!Array.isArray(entries) || entries.length > 30 || !entries.every(validEntry)) throw new Error();
      list.replaceChildren(...entries.map((entry, index) => {
        const row = button(null, '', () => view({ entry, index, row }), 'history-entry');
        const date = element('time', null, dates.format(new Date(entry.at)));
        date.dateTime = entry.at;
        row.append(element('span', null, entry.kind === 'image' ? 'PNG' : 'TXT'), date,
          element('span', null, size(entry.bytes)));
        return row;
      }));
      clear.disabled = !entries.length;
      status.textContent = entries.length ? '' : '暂无历史记录';
    } catch {
      if (!signal.aborted) status.textContent = '无法读取历史，请重新打开。';
    }
  }

  async function view(target) {
    if (!dialog.open || list.hidden || target.row.parentNode !== list) return;
    release();
    current = target;
    const { entry } = target;
    title.textContent = entry.kind === 'image' ? 'PNG 副本' : 'TXT 副本';
    list.hidden = hint.hidden = clear.hidden = true;
    back.hidden = remove.hidden = download.hidden = false;
    back.focus();
    status.textContent = '正在读取副本…';
    controller = new AbortController();
    const { signal } = controller;
    try {
      const blob = await request('GET', { entry, signal });
      if (signal.aborted || !dialog.open) return;
      let content;
      if (entry.kind === 'image') {
        content = element('img');
        content.alt = '脱敏图片';
        content.draggable = false;
        imageUrl = URL.createObjectURL(blob);
        content.src = imageUrl;
        await content.decode();
      } else {
        content = element('pre');
        content.textContent = await blob.text();
      }
      if (signal.aborted || !dialog.open) return;
      preview.replaceChildren(content);
      preview.hidden = false;
      preview.scrollTop = 0;
      status.textContent = '';
      copy = blob;
      download.disabled = false;
    } catch {
      if (signal.aborted) return;
      dropCopy();
      status.textContent = '无法查看这份副本。';
    }
  }

  function downloadCopy() {
    if (!copy || !current) return;
    try {
      save(copy, outputName(current.index + 1, current.entry.kind));
    } catch {
      status.textContent = '下载失败，请重试。';
    }
  }

  function ask(event) {
    if (question.open || !dialog.open || event.currentTarget.hidden) return;
    prompt.textContent = current ? '删除这份副本？' : '清空本机历史？';
    confirm.textContent = current ? '确认删除' : '确认清空';
    question.showModal();
    cancel.focus();
  }

  async function deleteCopies() {
    if (!question.open) return;
    const target = current;
    showList();
    list.hidden = true;
    clear.disabled = true;
    let focus = target?.row;
    status.textContent = target ? '正在删除…' : '正在清空…';
    controller = new AbortController();
    const { signal } = controller;
    try {
      await write(async () => {
        const result = await request('DELETE', { entry: target?.entry });
        if (result.ok !== true) throw new Error();
      });
      if (signal.aborted || !dialog.open) return;
      if (target) {
        focus = target.row.nextElementSibling || target.row.previousElementSibling;
        target.row.remove();
      } else {
        list.replaceChildren();
      }
      status.textContent = list.childElementCount ? '' : '暂无历史记录';
    } catch {
      if (signal.aborted) return;
      status.textContent = target ? '删除失败，请重新打开历史查看。' : '清空失败，请重新打开历史查看。';
    }
    list.hidden = false;
    clear.disabled = !list.childElementCount;
    focus?.focus();
  }

  function open() {
    if (dialog.open) return;
    const loading = loadList();
    dialog.showModal();
    return loading;
  }

  function close() {
    release();
    list.replaceChildren();
    if (dialog.open) dialog.close();
  }

  return { open, store, close };
}
