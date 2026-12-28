'use strict';

const $ = id => document.getElementById(id);
const session = Array.from(crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, '0')).join('');
const tabs = [$('export'), $('import')];
const encrypted = $('encrypted');
const writeEnabled = $('write-enabled');
const dialog = $('confirm');
const MAX_BACKUP = 20 * 1024 * 1024;

let importing = false;
let writesEnabled = false;
let busy = false;
let revision = null;
let items = [];
let byId = new Map();
let pendingRollback = false;
let languagePref = 'auto';
let hostLanguage = null;
let uiLanguage = 'zh-Hans';
let feedbackState = null;
let notices = [];
const selected = new Set();
const groups = [];
const expanded = new Set();

function normalizeLanguage(raw) {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toLowerCase().replace(/_/g, '-');
  if (!code) return null;
  if (code === 'zh' || code.startsWith('zh-')) {
    if (/(?:hant|tw|hk|mo)/.test(code)) return 'zh-Hant';
    return 'zh-Hans';
  }
  if (code === 'en' || code.startsWith('en-')) return 'en';
  return null;
}

function browserLanguage() {
  const list = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language];
  for (const item of list) {
    const mapped = normalizeLanguage(item);
    if (mapped) return mapped;
  }
  return 'en';
}

function dictFor(lang) {
  return window.CMI18N?.dict?.[lang] || window.CMI18N?.dict?.['zh-Hans'] || {};
}

function t(key, args = []) {
  const dict = dictFor(uiLanguage);
  const fallback = dictFor('zh-Hans');
  const pattern = typeof dict[key] === 'string' ? dict[key] : typeof fallback[key] === 'string' ? fallback[key] : key;
  return pattern.replace(/\{(\d+)\}/g, (_, i) => {
    const value = args[Number(i)];
    return value && typeof value === 'object' && typeof value.key === 'string' ? t(value.key, value.args || []) : String(value ?? '');
  });
}

function localized(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof value.key === 'string') return t(value.key, value.args || []);
  return '';
}

function hasTranslation(key) {
  return typeof key === 'string' && (key in dictFor(uiLanguage) || key in dictFor('zh-Hans'));
}

function applyStaticText() {
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll('[data-i18n-title]')) node.title = t(node.dataset.i18nTitle);
  for (const node of document.querySelectorAll('[data-i18n-aria]')) node.setAttribute('aria-label', t(node.dataset.i18nAria));
  for (const node of document.querySelectorAll('[data-i18n-placeholder]')) node.placeholder = t(node.dataset.i18nPlaceholder);
  document.title = t('app.title');
  document.documentElement.lang = uiLanguage === 'zh-Hans' ? 'zh-CN' : uiLanguage === 'zh-Hant' ? 'zh-TW' : 'en';
  const keyRevealText = $('key-reveal').checked ? 'keyAsk.hide' : 'keyAsk.show';
  $('key-reveal-text').textContent = t(keyRevealText);
  const showRevealText = $('key-show-reveal').checked ? 'keyShow.hide' : 'keyShow.show';
  $('key-show-reveal-text').textContent = t(showRevealText);
}

function computeLanguage() {
  if (languagePref !== 'auto') return languagePref;
  return hostLanguage || browserLanguage();
}

function applyLanguage() {
  const next = computeLanguage();
  const changed = next !== uiLanguage;
  uiLanguage = next;
  applyStaticText();
  if (changed) {
    renderGroups();
    renderNotices();
  }
  update();
}

function renderNotices() {
  const texts = notices.map(localized);
  $('notices').replaceChildren(...texts.map(text => element('li', '', text)));
  $('notices').hidden = !texts.length;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setFeedback(key = '', args = [], tone = '') {
  feedbackState = key ? { key, args, tone } : null;
  renderFeedback();
}

function renderFeedback() {
  const node = $('feedback');
  if (!feedbackState) {
    delete node.dataset.tone;
    node.textContent = '';
    return;
  }
  node.dataset.tone = feedbackState.tone;
  node.textContent = t(feedbackState.key, feedbackState.args);
}

async function request(action, fields = {}, keepalive = false) {
  const response = await fetch('/api/' + action, {
    method: 'POST',
    mode: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Config-Manager': '1' },
    body: JSON.stringify({ session, ...fields }),
    keepalive,
  });
  const result = await response.json();
  if (!response.ok || result.ok !== true) throw result;
  return result;
}

// Keep backend diagnostics, paths and request data out of the status area.
async function run(workingKey, workingArgs, failureKey, operation) {
  if (busy) return;
  busy = true;
  setFeedback(workingKey, workingArgs, 'busy');
  update();
  try {
    await operation();
  } catch (error) {
    if (error?.cancelled) setFeedback('feedback.cancelled');
    else if (typeof error?.code === 'string' && hasTranslation(error.code)) setFeedback(error.code, error.args || [], 'error');
    else setFeedback(failureKey, [], 'error');
  } finally {
    busy = false;
    update();
  }
}

function selectable(item) {
  return !importing || (writesEnabled && (item.status === 'new' || item.status === 'conflict'));
}

function choose(item, checked) {
  if (!checked) {
    selected.delete(item.id);
    return;
  }
  // Follow prerequisites only when selecting. Never silently discard dependents.
  while (item && selectable(item) && !selected.has(item.id)) {
    selected.add(item.id);
    if (!importing && item.group === 'providers' && !items.some(m => m.group === 'models' && m.requires === item.id && selected.has(m.id))) {
      for (const m of items) if (m.group === 'models' && m.requires === item.id) selected.add(m.id);
    }
    item = byId.get(item.requires);
  }
}

function checkbox(name, onChange) {
  const node = element('input');
  node.type = 'checkbox';
  if (name) node.setAttribute('aria-label', name);
  node.addEventListener('change', () => {
    onChange(node.checked);
    setFeedback('');
    update();
  });
  return node;
}

function badgeKey(status) {
  return { new: 'badge.new', conflict: 'badge.conflict', unchanged: 'badge.unchanged', unavailable: 'badge.unavailable' }[status] || null;
}

function row(item) {
  const labelText = localized(item.label);
  const label = element('label', 'item');
  const input = checkbox(labelText, checked => choose(item, checked));
  input.disabled = !selectable(item);
  const copy = element('span', 'copy');
  copy.append(element('strong', '', labelText));
  const detailText = localized(item.detail);
  if (detailText) copy.append(element('span', '', detailText));
  const parent = byId.get(item.requires);
  if (parent && parent.status !== 'unchanged') copy.append(element('span', '', t('needs', [localized(parent.label)])));
  label.append(input, copy);
  const badges = element('span', 'badges');
  if (item.sensitive) badges.append(element('span', 'badge', t('badge.sensitive')));
  if (importing) {
    const key = badgeKey(item.status);
    const badge = element('span', 'badge', key ? t(key) : t('badge.unavailable'));
    if (item.status === 'conflict') badge.dataset.tone = 'warning';
    if (item.status === 'new') badge.dataset.tone = 'success';
    badges.append(badge);
  }
  if (badges.childElementCount) label.append(badges);
  return { id: item.id, label, input };
}

function addGroup(name, entries) {
  const card = element('section', 'card');
  const head = element('div', 'group-head');
  const heading = element('h3');
  const title = t('group.' + name);
  const toggle = element('button', 'disclosure', title);
  const body = element('div');
  body.id = 'group-' + groups.length;
  toggle.setAttribute('aria-controls', body.id);
  const open = !expanded.has(name);
  body.hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
  toggle.addEventListener('click', () => {
    body.hidden = !body.hidden;
    toggle.setAttribute('aria-expanded', String(!body.hidden));
    if (body.hidden) expanded.add(name); else expanded.delete(name);
  });
  heading.append(toggle);
  const count = element('span', 'count');
  const all = element('label', 'all');
  const check = checkbox(t('check.allAria', [title]), checked => {
    for (const item of entries) if (selectable(item)) choose(item, checked);
  });
  all.append(check, t('check.all'));
  head.append(heading, count, all);
  const rows = entries.map(row);
  for (const entry of rows) body.append(entry.label);
  card.append(head, body);
  $('groups').append(card);
  groups.push({ rows, count, check });
}

function renderGroups() {
  const categories = new Map();
  for (const item of items) {
    if (!categories.has(item.group)) categories.set(item.group, []);
    categories.get(item.group).push(item);
  }
  groups.length = 0;
  $('groups').replaceChildren();
  for (const [name, entries] of categories) addGroup(name, entries);
}

function populate(data, keepSelection = false) {
  const previous = new Set(selected);
  selected.clear();
  revision = data?.revision ?? null;
  if (typeof data?.writes_enabled === 'boolean') writesEnabled = data.writes_enabled;
  if (typeof data?.pending_rollback === 'boolean') pendingRollback = data.pending_rollback;
  items = data?.items ?? [];
  byId = new Map(items.map(item => [item.id, item]));
  for (const item of items) {
    if (!importing && (keepSelection ? previous.has(item.id) : !item.sensitive)) selected.add(item.id);
  }
  renderGroups();
  notices = data?.notices ?? [];
  renderNotices();
}

function selection() {
  const chosen = items.filter(item => selected.has(item.id));
  const sensitive = chosen.filter(item => item.sensitive).length;
  const conflicts = chosen.filter(item => item.status === 'conflict').length;
  const missing = chosen.some(item => item.requires && !selected.has(item.requires)
    && byId.get(item.requires)?.status !== 'unchanged');
  let warning = '';
  if (importing && revision !== null && !writesEnabled) {
    warning = t('warning.writeOff');
  } else if (!importing && sensitive && !encrypted.checked) {
    warning = t('warning.keepSensitive');
  } else if (missing) {
    warning = t('warning.missing');
  }
  if (!warning && !importing && chosen.some(m => m.group === 'providers' &&
    !chosen.some(other => other.group === 'models' && other.requires === m.id))) {
    warning = t('warning.providerNeedsModel');
  }
  return { sensitive, conflicts, warning };
}

function update() {
  const picking = importing && revision === null;
  const { sensitive, conflicts, warning } = selection();
  for (const tab of tabs) {
    const active = tab.id === (importing ? 'import' : 'export');
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    tab.disabled = busy;
    if (active) $('workspace').setAttribute('aria-labelledby', tab.id);
  }
  $('protection').hidden = importing;
  $('write-permission').hidden = !importing;
  writeEnabled.checked = writesEnabled;
  $('write-permission').setAttribute('aria-disabled', String(busy));
  writeEnabled.disabled = busy;
  $('save-hint').textContent = encrypted.checked ? t('encrypt.hintOn') : t('encrypt.hintOff');
  $('picker').hidden = !picking;
  $('inventory').hidden = $('actions').hidden = picking;
  $('choose').disabled = $('refresh').disabled = encrypted.disabled = $('groups').disabled = busy;
  $('list-title').textContent = importing ? t('list.import') : t('list.local');
  $('refresh-text').textContent = importing ? t('refresh.reselect') : t('refresh.refresh');
  $('preview-hint').hidden = !importing;
  $('total').textContent = revision === null ? '' : t('total', [groups.length, items.length]);
  $('empty').hidden = !!items.length || busy;
  $('empty').textContent = revision === null ? t('empty.notLoaded')
    : importing ? t('empty.noItems') : t('empty.none');
  for (const { rows, count, check } of groups) {
    let n = 0;
    let available = 0;
    for (const { id, input } of rows) {
      input.disabled = !selectable(byId.get(id));
      if (selectable(byId.get(id))) available++;
      input.checked = selected.has(id);
      if (input.checked) n++;
    }
    check.disabled = busy || available === 0;
    check.checked = available > 0 && n === available;
    check.indeterminate = n > 0 && n < available;
    count.textContent = n + ' / ' + rows.length;
  }
  $('warning').textContent = warning;
  $('selected').textContent = t('selected.count', [selected.size]);
  $('summary').textContent = importing
    ? t('summary.import', [selected.size - conflicts, conflicts])
    : t(encrypted.checked ? 'summary.exportEnc' : 'summary.exportPlain', [sensitive]);
  $('submit').textContent = importing ? t('submit.apply') : t('submit.export');
  $('submit').disabled = busy || !selected.size || !!warning || revision === null || (importing && !writesEnabled);
  $('language').value = languagePref;
  renderFeedback();
}

function openConfirm(title, body, okLabel) {
  return new Promise(resolve => {
    dialog.returnValue = '';
    $('confirm-title').textContent = title;
    $('confirm-body').textContent = body;
    $('confirm-ok').textContent = okLabel;
    const onClose = () => {
      dialog.removeEventListener('close', onClose);
      resolve(dialog.returnValue === 'apply');
    };
    dialog.addEventListener('close', onClose);
    dialog.showModal();
  });
}

function openRollbackChoice() {
  const node = $('rollback');
  return new Promise(resolve => {
    node.returnValue = '';
    const onClose = () => {
      node.removeEventListener('close', onClose);
      resolve(node.returnValue || 'cancel');
    };
    node.addEventListener('close', onClose);
    node.showModal();
  });
}

function askKey() {
  const node = $('key-ask');
  const input = $('key-input');
  const reveal = $('key-reveal');
  const error = $('key-error');
  return new Promise(resolve => {
    input.value = '';
    input.type = 'password';
    reveal.checked = false;
    $('key-reveal-text').textContent = t('keyAsk.show');
    error.hidden = true;
    error.textContent = '';
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      node.removeEventListener('close', onClose);
      form.removeEventListener('submit', onSubmit);
      $('key-cancel').onclick = null;
      reveal.onchange = null;
      input.value = '';
      resolve(value);
      if (node.open) node.close();
    };
    const form = $('key-ask-form');
    const onSubmit = event => {
      event.preventDefault();
      const value = input.value.trim();
      if (!value) {
        error.textContent = t('keyAsk.empty');
        error.hidden = false;
        input.focus();
        return;
      }
      finish(value);
    };
    const onClose = () => finish(null);
    form.addEventListener('submit', onSubmit);
    node.addEventListener('close', onClose);
    $('key-cancel').onclick = () => finish(null);
    reveal.onchange = () => {
      input.type = reveal.checked ? 'text' : 'password';
      $('key-reveal-text').textContent = t(reveal.checked ? 'keyAsk.hide' : 'keyAsk.show');
    };
    node.showModal();
    input.focus();
  });
}

function showKey(key) {
  const node = $('key-show');
  const input = $('key-value');
  const reveal = $('key-show-reveal');
  const status = $('key-copy-status');
  return new Promise(resolve => {
    input.value = key;
    input.type = 'password';
    reveal.checked = false;
    $('key-show-reveal-text').textContent = t('keyShow.show');
    status.textContent = '';
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      node.removeEventListener('close', onClose);
      $('key-accept').onclick = null;
      $('key-show-cancel').onclick = null;
      $('key-copy').onclick = null;
      reveal.onchange = null;
      input.value = '';
      resolve(value);
      if (node.open) node.close();
    };
    const onClose = () => finish(false);
    node.addEventListener('close', onClose);
    $('key-accept').onclick = () => finish(true);
    $('key-show-cancel').onclick = () => finish(false);
    reveal.onchange = () => {
      input.type = reveal.checked ? 'text' : 'password';
      $('key-show-reveal-text').textContent = t(reveal.checked ? 'keyShow.hide' : 'keyShow.show');
    };
    $('key-copy').onclick = async () => {
      try {
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(key);
        else {
          input.type = 'text';
          input.focus();
          input.select();
          if (!document.execCommand('copy')) throw new Error('copy');
        }
        status.textContent = t('keyShow.copied');
      } catch {
        status.textContent = t('keyShow.copyFail');
        input.focus();
        input.select();
      }
    };
    node.showModal();
    input.focus();
    input.select();
  });
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function downloadBackup(filename, base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const blob = new Blob([bytes], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function scan(successKey = '', successArgs = []) {
  const refresh = revision !== null;
  await run(refresh ? 'working.scanSuccess' : 'working.scan', [], 'fail.scan', async () => {
    const data = await request('scan');
    if (typeof data.language === 'string' && window.CMI18N?.languages?.includes(data.language) && data.language !== languagePref) {
      languagePref = data.language;
      try { localStorage.setItem('cm-language', languagePref); } catch {}
      applyLanguage();
    }
    populate(data, refresh);
    setFeedback(successKey, successArgs, successKey ? 'success' : '');
  });
}

async function discard() {
  if (importing && revision !== null) {
    try { await request('cancel'); } catch {}
  }
  populate(null);
}

async function switchTab(next) {
  if (busy || next === importing) return;
  await run('working.switch', [], 'fail.clearPreview', async () => {
    await discard();
    importing = next;
    encrypted.checked = true;
    setFeedback('');
    if (next) {
      const data = await request('scan');
      writesEnabled = data.writes_enabled === true;
      pendingRollback = data.pending_rollback === true;
    }
  });
  tabs[Number(importing)].focus();
  if (!importing) await scan();
}

async function previewFile(file) {
  if (busy) return;
  if (!file || !file.name.toLowerCase().endsWith('.mcodebackup')) {
    setFeedback('fail.fileType', [], 'error');
    return;
  }
  if (file.size > MAX_BACKUP) {
    setFeedback('fail.fileSize', [], 'error');
    return;
  }
  await run('working.preview', [], 'fail.preview', async () => {
    await discard();
    update();
    let base64;
    try {
      base64 = toBase64(await file.arrayBuffer());
    } catch {
      throw { code: 'err.unreadableFile' };
    }
    let key = '';
    let pendingChoice;
    for (;;) {
      try {
        const result = await request('preview', { data: base64, key, ...(pendingChoice ? { pendingChoice } : {}) });
        populate(result);
        // The write switch controls selection, not whether the backup contains changes.
        if (!writesEnabled) setFeedback('');
        else if (items.some(selectable)) setFeedback('feedback.previewReady', [], 'success');
        else setFeedback('feedback.previewNone');
        return;
      } catch (error) {
        if (error?.code === 'err.keyRequired') {
          const entered = await askKey();
          if (entered === null) throw { cancelled: true };
          key = entered;
          continue;
        }
        if (error?.code === 'err.pendingRollback') {
          const decision = await openRollbackChoice();
          if (decision === 'cancel') throw { cancelled: true };
          if (decision === 'rollback') {
            await request('rollback');
            pendingRollback = false;
            pendingChoice = undefined;
            continue;
          }
          pendingChoice = 'preview';
          continue;
        }
        throw error;
      }
    }
  });
}

function chooseFile() {
  if (busy) return;
  const input = $('file');
  input.value = '';
  input.click();
}

function applyWritePreference(requested) {
  run(requested ? 'working.writeOn' : 'working.writeOff', [], 'fail.writeSetting', async () => {
    const result = await request('write-preference', { enabled: requested, confirmed: requested });
    writesEnabled = result.writes_enabled === true;
    if (!writesEnabled) selected.clear();
    const message = result.message && typeof result.message === 'object'
      ? result.message : { key: writesEnabled ? 'feedback.writesOn' : 'feedback.writesOff' };
    setFeedback(message.key, message.args || [], writesEnabled ? 'warning' : '');
  });
}

async function submit() {
  if (busy || revision === null || !selected.size || selection().warning) return;
  const fields = { revision, ids: [...selected] };
  if (!importing) {
    await run('working.export', [], 'fail.export', async () => {
      const result = await request('export', { ...fields, encrypted: encrypted.checked });
      if (result.key) {
        const saved = await showKey(result.key);
        if (!saved) {
          setFeedback('feedback.exportCancelled');
          return;
        }
      }
      downloadBackup(result.filename, result.data);
      setFeedback('feedback.exported', [fields.ids.length], 'success');
    });
    return;
  }
  let applied = 0;
  await run('working.apply', [], 'fail.apply', async () => {
    const preview = await request('apply-preview', fields);
    const body = [...(preview.warnings || []).map(localized), t('apply.question')].join('\n\n');
    const ok = await openConfirm(t('apply.title'), body, t('apply.confirm'));
    if (!ok) {
      setFeedback('feedback.applyCancelled');
      return;
    }
    await request('apply', { ...fields, confirmed: true });
    applied = fields.ids.length;
  });
  if (applied) {
    populate(null);
    importing = false;
    encrypted.checked = true;
    await scan('feedback.applied', [applied]);
    $('export').focus();
  }
}

function applyHostLanguage(raw) {
  const mapped = normalizeLanguage(raw);
  if (mapped) {
    hostLanguage = mapped;
    applyLanguage();
  }
}

function initLanguage() {
  try {
    const stored = localStorage.getItem('cm-language');
    if (stored && window.CMI18N?.languages?.includes(stored)) languagePref = stored;
  } catch {}
  $('language').value = languagePref;
  const hostUi = window.miniapp?.host?.ui;
  let subscription = null;
  if (hostUi?.subscribe) {
    try {
      subscription = hostUi.subscribe(
        state => applyHostLanguage(state?.language),
        { onError: () => {} },
      );
    } catch {}
  } else if (hostUi?.getState) {
    hostUi.getState().then(state => applyHostLanguage(state?.language)).catch(() => {});
  }
  window.addEventListener('pagehide', () => {
    try { subscription?.dispose?.(); } catch {}
  }, { once: true });
  applyLanguage();
}

tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => switchTab(index === 1));
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? false : event.key === 'End' ? true : !importing;
    switchTab(next);
  });
});
encrypted.addEventListener('change', () => { setFeedback(''); update(); });
writeEnabled.addEventListener('change', async () => {
  const requested = writeEnabled.checked;
  if (!requested) {
    applyWritePreference(false);
    return;
  }
  const ok = await openConfirm(t('writeConfirm.title'), t('writeConfirm.body'), t('writeConfirm.ok'));
  if (!ok) {
    writeEnabled.checked = false;
    return;
  }
  applyWritePreference(true);
});
$('refresh').addEventListener('click', () => importing ? chooseFile() : scan());
$('choose').addEventListener('click', chooseFile);
$('file').addEventListener('change', () => {
  const file = $('file').files && $('file').files[0];
  if (file) previewFile(file);
});
$('submit').addEventListener('click', submit);
$('language').addEventListener('change', event => {
  const value = event.target.value;
  if (!window.CMI18N?.languages?.includes(value)) return;
  languagePref = value;
  try { localStorage.setItem('cm-language', value); } catch {}
  applyLanguage();
  request('set-language', { language: value }).catch(() => {});
});
window.addEventListener('pagehide', () => {
  if (importing && revision !== null && !busy) request('cancel', {}, true).catch(() => {});
});

initLanguage();
scan();
