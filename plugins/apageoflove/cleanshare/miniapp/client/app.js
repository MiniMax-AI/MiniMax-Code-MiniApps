import { formats, readFile, textError } from './imports.js';
import { historyPanel } from './history.js';
import { imageTools } from './images.js';
import { label, queueView } from './queue.js';
import { redact } from './redact.js';
import { makeZip, outputName } from './zip.js';

const $ = id => document.getElementById(id);
const source = $('source');
const preview = $('preview');
const split = matchMedia('(min-width: 960px)');
const desktop = matchMedia('(min-width: 760px)');
const limit = 20;
const items = [];
const terms = [];
let selected = null;
let importController = new AbortController();
let imports = Promise.resolve();
let importing = 0;
let nextId = 1;
let zipJob = null;
const images = imageTools(items, terms, () => selected, render, updateQueue);
const queue = queueView(items, { select, remove, render });
const archive = historyPanel(save);
$('history').onclick = () => archive.open();

const pendingNotices = [];
function notify(message) {
  const notices = $('notices');
  if (notices.childElementCount >= 3) {
    pendingNotices.push(message);
    return;
  }
  const notice = document.createElement('p');
  notice.textContent = message;
  notices.append(notice);
  setTimeout(() => {
    if (!notice.isConnected) return;
    notice.remove();
    if (pendingNotices.length) notify(pendingNotices.shift());
  }, 6000);
}

function updateQueue() {
  $('clear').disabled = !items.length && !terms.length && !importing;
  $('new-text').disabled = $('add-files').disabled = items.length >= limit;
  queue.update(selected);
}

function remove(item) {
  const index = items.indexOf(item);
  if (index < 0) return;
  items.splice(index, 1);
  item.row.remove();
  item.approval = null;
  if (item.kind === 'image') images.dispose(item);
  if (selected === item) selected = items[index] || items.at(-1) || null;
  if (!selected && drawer.open) drawer.close();
  render();
  if (!selected) source.focus();
  else if (drawer.open || desktop.matches) selected.row.querySelector('.entry').focus();
}

function addItem(kind, data, showPreview) {
  if (items.length >= limit) {
    notify('队列最多容纳 20 项');
    return;
  }
  const item = { id: nextId++, kind, source: data, preview: showPreview, approval: null, mode: 'mask' };
  if (kind === 'image') images.prepare(item);
  items.push(item);
  queue.add(item);
  updateQueue();
  return item;
}

function select(item) {
  if ($('drawer').open) $('drawer').close();
  if (item !== selected) {
    source.scrollTop = preview.scrollTop = 0;
    selected = item;
  }
  render();
  item.row.scrollIntoView({ block: 'nearest' });
}

function addText(text, showPreview) {
  const error = textError(text);
  if (error) return notify(error);
  const item = addItem('text', text, showPreview);
  if (!item) return;
  select(item);
  if (!showPreview) source.focus();
}

function result(item) {
  if (item.result === undefined) {
    try {
      item.result = redact(item.source, terms, item.mode);
    } catch {
      item.result = null;
    }
  }
  return item.result;
}

function inPreview(item) {
  return item.preview || (item.kind === 'text' && split.matches);
}

function canConfirm(item) {
  if (!inPreview(item) || item.approval || item.working) return false;
  return item.kind === 'image' || Boolean(item.source && result(item));
}

function updateActions() {
  updateQueue();
  const confirmed = items.filter(item => item.approval?.blob).length;
  $('batch').disabled = !confirmed || Boolean(zipJob);
  $('batch-label').textContent = zipJob ? '正在打包' : `批量导出 ${confirmed}`;
  $('confirm').disabled = !selected || !canConfirm(selected);
  $('confirm-label').textContent = selected?.approval?.blob ? '已确认' : selected?.approval ? '准备中' : '确认预览';
  $('download').disabled = !selected?.approval?.blob;
  $('confirm').classList.toggle('primary', !$('confirm').disabled);
  $('download').classList.toggle('primary', !$('download').disabled);
}

function showText(item) {
  const showOriginal = !item || !item.preview || split.matches;
  const showResult = item && inPreview(item);
  $('text-mode').value = item?.mode || 'mask';
  $('mask-selection').hidden = !showOriginal;
  $('show-source').setAttribute('aria-pressed', String(showOriginal));
  $('show-preview').setAttribute('aria-pressed', String(Boolean(showResult)));
  $('source-pane').hidden = !showOriginal;
  $('preview-pane').hidden = !showResult;
  const value = showOriginal && item ? item.source : '';
  if (source.value !== value) source.value = value;
  const text = showResult ? result(item)?.text ?? '无法完成脱敏，请缩短文本或减少自定义词。' : '';
  if (preview.textContent !== text) preview.textContent = text;
}

function render() {
  const image = selected?.kind === 'image';
  $('app').classList.toggle('empty', !selected);
  $('item-bar').hidden = $('actions').hidden = !selected;
  $('item-name').textContent = selected ? label(selected) : '';
  $('terms-label').textContent = terms.length ? `自定义词 ${terms.length}` : '自定义词';
  $('text-controls').hidden = image || !selected;
  if (!image && !$('image-editor').hidden) images.show(null);
  $('image-editor').hidden = !image;
  $('text-editor').hidden = image;
  let pending = 0;
  if (image) {
    source.value = preview.textContent = '';
    pending = images.show(selected);
  } else {
    showText(selected);
  }
  const hint = $('review-hint');
  hint.hidden = !selected || !canConfirm(selected);
  if (!hint.hidden) {
    const count = image ? selected.boxes.length : selected.result.count;
    const status = pending ? `${pending} 处未采纳的建议不会遮挡` : image
      ? (count ? `已添加 ${count} 个遮挡框` : '当前图片没有遮挡')
      : (count ? `已替换 ${count} 处` : '没有匹配到敏感内容');
    const storage = hasEdits(selected) ? '确认后在本机保留最近 30 份副本，可在历史中删除。' : '未脱敏，不存入历史。';
    hint.textContent = `${status}，请核对遗漏。${storage}`;
  } else {
    hint.textContent = '';
  }
  updateActions();
}

source.addEventListener('input', () => {
  if (selected?.kind === 'image' || $('source-pane').hidden) return;
  const error = textError(source.value);
  if (error) {
    source.value = selected?.source ?? '';
    notify(error);
    return;
  }
  if (!selected) {
    if (source.value) select(addItem('text', source.value, false));
    return;
  }
  selected.source = source.value;
  selected.result = undefined;
  selected.approval = null;
  render();
});

function setPreview(enabled) {
  selected.preview = enabled;
  render();
  if (!enabled && selected.kind === 'text') source.focus();
}
$('show-source').onclick = () => setPreview(false);
$('show-preview').onclick = () => setPreview(true);
$('image-preview').onclick = () => {
  if (selected.preview) selected.guides = 'matches';
  setPreview(!selected.preview);
};
$('text-mode').onchange = () => {
  selected.mode = $('text-mode').value;
  selected.result = undefined;
  selected.approval = null;
  setPreview(true);
};
$('mask-selection').onclick = () => {
  const term = source.value.slice(source.selectionStart,source.selectionEnd);
  if (!term.trim()) { source.focus(); return notify('先在原文中选中要遮挡的词。'); }
  if (term.length > 160 || [...term].length > 80 || /[\r\n]/.test(term)) return notify('请选中同一行内不超过 80 个字的内容。');
  if (!terms.includes(term)) {
    if (terms.length >= 30) return notify('最多可添加 30 个自定义词。');
    terms.push(term);
    termsChanged();
    notify('已加入自定义词，同名内容会一起匹配。');
  }
  setPreview(true);
};
split.addEventListener('change', render);

// Serialize file decodes to enforce the total pixel limit across import gestures.
function addFiles(fileList) {
  const files = Array.from(fileList);
  if (!files.length) return;
  const { signal } = importController;
  const previous = selected;
  importing++;
  updateQueue();
  imports = imports.then(async () => {
    let first = true;
    for (const file of files) {
      if (signal.aborted) return;
      if (items.length >= limit) return notify('队列最多容纳 20 项，其余文件未加入');
      const used = items.reduce((sum, item) => item.kind === 'image'
        ? sum + item.source.width * item.source.height : sum, 0);
      const data = await readFile(file, used, signal);
      if (signal.aborted || items.length >= limit) {
        if (data.kind === 'image') data.source.close();
        if (!signal.aborted) notify('队列最多容纳 20 项，其余文件未加入');
        return;
      }
      if (data.error) {
        const name = file.name.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 120);
        notify(`${name || '此文件'} 无法加入，${data.error}。${formats}。`);
        continue;
      }
      const item = addItem(data.kind, data.source, data.kind === 'text');
      if (!selected || (first && selected === previous)) select(item);
      first = false;
    }
  }).catch(() => {
    if (!signal.aborted) notify('文件读取失败，请重新添加。');
  }).finally(() => {
    if (signal.aborted) return;
    importing--;
    updateQueue();
  });
}

$('add-files').onclick = () => $('files').click();
$('files').onchange = event => {
  addFiles(event.target.files);
  event.target.value = '';
};
$('new-text').onclick = () => addText('', false);
document.addEventListener('paste', event => {
  if (!event.clipboardData || document.querySelector('dialog[open]')) return;
  const data = event.clipboardData;
  if (data.files.length) {
    event.preventDefault();
    addFiles(data.files);
  } else if (event.target !== source || !selected) {
    event.preventDefault();
    const text = data.getData('text/plain');
    if (text) addText(text, true);
  }
});
document.addEventListener('dragover', event => {
  event.preventDefault();
  if (event.dataTransfer.types.includes('Files') && !document.querySelector('dialog[open]')) {
    event.dataTransfer.dropEffect = 'copy';
    $('drop-hint').hidden = false;
  }
});
document.addEventListener('dragleave', event => {
  if (!event.relatedTarget) $('drop-hint').hidden = true;
});
document.addEventListener('drop', event => {
  event.preventDefault();
  $('drop-hint').hidden = true;
  if (!document.querySelector('dialog[open]')) addFiles(event.dataTransfer.files);
});

function listTerms() {
  $('term-list').replaceChildren();
  $('term-error').hidden = true;
  terms.forEach((term, i) => {
    const row = document.createElement('li');
    const text = document.createElement('bdi');
    text.textContent = term;
    const remove = document.createElement('button');
    remove.className = 'quiet push';
    remove.textContent = '删除';
    remove.setAttribute('aria-label', `删除第 ${i + 1} 个词`);
    remove.onclick = () => {
      terms.splice(i, 1);
      termsChanged();
    };
    row.append(text, remove);
    $('term-list').append(row);
  });
}

function termsChanged() {
  for (const item of items) {
    if (item.kind === 'text') {
      item.approval = null;
      item.result = undefined;
    } else if (item.lines) {
      item.approval = null;
      images.match(item);
    }
  }
  render();
  if ($('terms-dialog').open) { listTerms(); $('term').focus(); }
}
$('terms').onclick = () => {
  listTerms();
  $('terms-dialog').showModal();
};
$('term-form').onsubmit = event => {
  event.preventDefault();
  const term = $('term').value;
  let error = '';
  if (!term.trim()) error = '请输入要遮挡的词。';
  else if (term.length > 160 || [...term].length > 80) error = '每个词最多 80 个字符。';
  else if (terms.includes(term)) error = '这个词已添加。';
  else if (terms.length >= 30) error = '最多可添加 30 个词。';
  if (error) {
    $('term-error').hidden = false;
    $('term-error').textContent = error;
    return;
  }
  terms.push(term);
  $('term').value = '';
  termsChanged();
};
$('terms-dialog').onclose = () => {
  $('term').value = '';
  $('term-list').replaceChildren();
};

function hasEdits(item) {
  return item.kind === 'image' ? item.boxes.length > 0 : result(item)?.count > 0 && result(item).text !== item.source;
}

// An approval owns one immutable output. Any relevant change drops the token,
// including while PNG encoding or a batch export is still in flight.
$('confirm').onclick = async () => {
  const item = selected;
  if (!item || !canConfirm(item)) return;
  const approval = {};
  item.approval = approval;
  $('review-hint').hidden = true;
  updateActions();
  try {
    const blob = item.kind === 'image' ? await images.png(item)
      : new Blob([result(item).text], { type: 'text/plain;charset=utf-8' });
    if (item.approval !== approval) return;
    if (!blob) throw new Error();
    approval.blob = blob;
    updateActions();
    if (hasEdits(item)) {
      try {
        await archive.store(blob);
      } catch {
        if (item.approval === approval) notify('这份副本没存进历史，请先下载保存。');
      }
    }
  } catch {
    if (item.approval !== approval) return;
    item.approval = null;
    if (selected === item) render();
    notify(`${label(item)} 导出准备失败，请重新确认。`);
  }
};

const downloads = new Set();
function save(blob, name) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  downloads.add(url);
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => {
    if (downloads.delete(url)) URL.revokeObjectURL(url);
  }, 1000);
}
$('download').onclick = () => {
  if (selected?.approval?.blob) save(selected.approval.blob, outputName(selected.id, selected.kind));
};
$('batch').onclick = async () => {
  if (zipJob) return;
  const job = items.filter(item => item.approval?.blob).map(item => ({ item, approval: item.approval }));
  if (!job.length) return;
  zipJob = job;
  updateActions();
  try {
    const blob = await makeZip(job.map(({ item, approval }) => ({ id: item.id, kind: item.kind, blob: approval.blob })));
    if (job !== zipJob) return;
    if (job.some(({ item, approval }) => item.approval !== approval)) return notify('已确认项有变动，请重新批量导出。');
    save(blob, 'cleanshare.zip');
  } catch {
    if (job === zipJob) notify('打包失败，请重试或逐项下载。');
  } finally {
    if (job === zipJob) {
      zipJob = null;
      updateActions();
    }
  }
};

$('info').onclick = () => $('intro').showModal();
$('clear').onclick = () => $('clear-dialog').showModal();
for (const button of document.querySelectorAll('[data-close]')) {
  button.onclick = () => button.closest('dialog').close();
}
const drawer = $('drawer');
$('open-queue').onclick = () => {
  drawer.append($('queue'));
  drawer.showModal();
  $('entries').querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
};
$('close-queue').onclick = () => drawer.close();
drawer.onclick = event => {
  if (event.target === drawer) drawer.close();
};
drawer.onclose = () => {
  if (!drawer.open) $('workspace').prepend($('queue'));
};
desktop.addEventListener('change', () => {
  if (desktop.matches && drawer.open) drawer.close();
});

function clearAll() {
  importController.abort();
  importController = new AbortController();
  imports = Promise.resolve();
  importing = 0;
  zipJob = null;
  nextId = 1;
  queue.forget();
  for (const url of downloads) URL.revokeObjectURL(url);
  downloads.clear();
  for (const item of items) {
    item.approval = null;
    if (item.kind === 'image') images.dispose(item);
  }
  selected = null;
  items.length = terms.length = 0;
  $('entries').replaceChildren();
  pendingNotices.length = 0;
  $('notices').replaceChildren();
  $('term-list').replaceChildren();
  $('files').value = $('term').value = '';
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  render();
  source.focus();
}
$('clear-all').onclick = clearAll;
window.addEventListener('pagehide', () => { archive.close(); clearAll(); });
if (/Mac|iPhone|iPad|iPod/.test(navigator.platform)) $('paste-key').textContent = '⌘';
render();
if (document.activeElement === document.body) source.focus({ preventScroll: true });
