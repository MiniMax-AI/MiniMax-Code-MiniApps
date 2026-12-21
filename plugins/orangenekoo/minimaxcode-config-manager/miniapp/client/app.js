'use strict';

const $ = id => document.getElementById(id);
const session = Array.from(crypto.getRandomValues(new Uint8Array(16)),
  byte => byte.toString(16).padStart(2, '0')).join('');
const tabs = [$('export'), $('import')];
const encrypted = $('encrypted');
const writeEnabled = $('write-enabled');
const dialog = $('confirm');
let importing = false;
let writesEnabled = false;
let busy = false;
let revision = null;
let items = [];
let byId = new Map();
const selected = new Set();
const groups = [];

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function feedback(text, tone = '') {
  $('feedback').dataset.tone = tone;
  $('feedback').textContent = text;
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
async function run(working, failure, operation) {
  if (busy) return;
  busy = true;
  feedback(working, 'busy');
  update();
  try {
    await operation();
  } catch (error) {
    if (error?.cancelled) feedback('操作已取消。');
    else feedback(typeof error?.error === 'string' ? error.error : failure, 'error');
  } finally {
    busy = false;
    update();
  }
}

function selectable(item) {
  return !importing || (writesEnabled && (item.status === '新增' || item.status === '冲突'));
}

function choose(item, checked) {
  if (!checked) {
    selected.delete(item.id);
    return;
  }
  // Follow prerequisites only when selecting. Never silently discard dependents.
  while (item && selectable(item) && !selected.has(item.id)) {
    selected.add(item.id);
    if (!importing && item.group === '模型与供应商' && !items.some(m => m.group === '模型选择' && m.requires === item.id && selected.has(m.id))) {
      for (const m of items) if (m.group === '模型选择' && m.requires === item.id) selected.add(m.id);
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
    feedback('');
    update();
  });
  return node;
}

function row(item) {
  const label = element('label', 'item');
  const input = checkbox('', checked => choose(item, checked));
  input.disabled = !selectable(item);
  const copy = element('span', 'copy');
  copy.append(element('strong', '', item.label));
  if (item.detail) copy.append(element('span', '', item.detail));
  const parent = byId.get(item.requires);
  if (parent && parent.status !== '不变') copy.append(element('span', '', '需要：' + parent.label));
  label.append(input, copy);
  const badges = element('span', 'badges');
  if (item.sensitive) badges.append(element('span', 'badge', '敏感'));
  if (importing) {
    const badge = element('span', 'badge', item.status || '不可用');
    if (item.status === '冲突') badge.dataset.tone = 'warning';
    if (item.status === '新增') badge.dataset.tone = 'success';
    badges.append(badge);
  }
  if (badges.childElementCount) label.append(badges);
  return { id: item.id, label, input };
}

function addGroup(name, entries) {
  const card = element('section', 'card');
  const head = element('div', 'group-head');
  const heading = element('h3');
  const toggle = element('button', 'disclosure', name);
  const body = element('div');
  body.id = 'group-' + groups.length;
  toggle.setAttribute('aria-controls', body.id);
  toggle.setAttribute('aria-expanded', 'true');
  toggle.addEventListener('click', () => {
    body.hidden = !body.hidden;
    toggle.setAttribute('aria-expanded', String(!body.hidden));
  });
  heading.append(toggle);
  const count = element('span', 'count');
  const all = element('label', 'all');
  const check = checkbox('全选' + name, checked => {
    for (const item of entries) if (selectable(item)) choose(item, checked);
  });
  all.append(check, '全选');
  head.append(heading, count, all);
  const rows = entries.map(row);
  for (const entry of rows) body.append(entry.label);
  card.append(head, body);
  $('groups').append(card);
  groups.push({ rows, count, check });
}

function populate(data, keepSelection = false) {
  const previous = new Set(selected);
  selected.clear();
  revision = data?.revision ?? null;
  if (typeof data?.writes_enabled === 'boolean') writesEnabled = data.writes_enabled;
  items = data?.items ?? [];
  byId = new Map(items.map(item => [item.id, item]));
  const categories = new Map();
  for (const item of items) {
    if (!importing && (keepSelection ? previous.has(item.id) : !item.sensitive)) {
      selected.add(item.id);
    }
    if (!categories.has(item.group)) categories.set(item.group, []);
    categories.get(item.group).push(item);
  }
  groups.length = 0;
  $('groups').replaceChildren();
  for (const [name, entries] of categories) addGroup(name, entries);
  const notices = data?.notices ?? [];
  $('notices').replaceChildren(...notices.map(text => element('li', '', text)));
  $('notices').hidden = !notices.length;
}

function selection() {
  const chosen = items.filter(item => selected.has(item.id));
  const sensitive = chosen.filter(item => item.sensitive).length;
  const conflicts = chosen.filter(item => item.status === '冲突').length;
  const missing = chosen.some(item => item.requires && !selected.has(item.requires)
    && byId.get(item.requires)?.status !== '不变');
  let warning = '';
  if (importing && revision !== null && !writesEnabled) {
    warning = '写入本机配置当前关闭。你仍可预览；启用开关后才能选择并应用项目。';
  } else if (!importing && sensitive && !encrypted.checked) {
    warning = '已保留敏感项。请开启加密，或取消勾选所有敏感项后再导出。';
  } else if (missing) {
    warning = '缺少依赖项。请勾选所需配置，或取消勾选依赖它的项目。';
  }
  if (!warning && !importing && chosen.some(m => m.group === '模型与供应商' &&
    !chosen.some(other => other.group === '模型选择' && other.requires === m.id))) {
    warning = '每个选中的供应商至少需要一个模型。';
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
  $('save-hint').textContent = encrypted.checked
    ? '保存位置和密钥均在系统窗口中设置。敏感项必须加密。'
    : '文件将以明文保存。请在系统窗口中选择安全的保存位置。';
  $('picker').hidden = !picking;
  $('inventory').hidden = $('actions').hidden = picking;
  $('choose').disabled = $('refresh').disabled = encrypted.disabled = $('groups').disabled = busy;
  $('list-title').textContent = importing ? '导入预览' : '本机配置';
  $('refresh-text').textContent = importing ? '重新选择文件' : '刷新';
  $('preview-hint').hidden = !importing;
  $('total').textContent = revision === null ? '' : groups.length + ' 类 · ' + items.length + ' 项';
  $('empty').hidden = !!items.length || busy;
  $('empty').textContent = revision === null ? '尚未读取配置，请点击刷新。'
    : importing ? '文件中没有配置项。' : '未发现可导出的配置。';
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
  $('selected').textContent = '已选 ' + selected.size + ' 项';
  $('summary').textContent = importing
    ? '新增 ' + (selected.size - conflicts) + ' 项 · 覆盖 ' + conflicts + ' 项'
    : (encrypted.checked ? '加密' : '明文') + '导出 · 敏感 ' + sensitive + ' 项';
  $('submit').textContent = importing ? '应用配置' : '导出配置';
  $('submit').disabled = busy || !selected.size || !!warning || revision === null || (importing && !writesEnabled);
}

async function scan(success = '') {
  const refresh = revision !== null;
  await run(success + '正在读取本机配置…', success + '读取失败，请检查配置访问权限后刷新。', async () => {
    populate(await request('scan'), refresh);
    feedback(success, success ? 'success' : '');
  });
}

async function discard() {
  if (importing && revision !== null) await request('cancel');
  populate(null);
}

async function switchTab(next) {
  if (busy || next === importing) return;
  await run('正在切换…', '未能清除导入预览，请重试。', async () => {
    await discard();
    importing = next;
    encrypted.checked = true;
    feedback('');
    if (next) writesEnabled = (await request('scan')).writes_enabled === true;
  });
  tabs[Number(importing)].focus();
  if (!importing) await scan();
}

function preview() {
  return run('请在系统窗口中选择文件，按提示输入密钥…',
    '预览失败，请检查文件和密钥后重新选择。', async () => {
      await discard();
      update();
      populate(await request('preview'));
      feedback(items.some(selectable) ? '预览已就绪，请勾选要导入的项目。' : '没有可应用的更改。');
    });
}

async function submit() {
  if (busy || revision === null || !selected.size || selection().warning) return;
  const fields = { revision, ids: [...selected] };
  if (!importing) {
    await run('请在系统窗口中完成保存…', '导出失败，请刷新配置并检查保存位置。', async () => {
      await request('export', { ...fields, encrypted: encrypted.checked });
      feedback('已成功导出 ' + fields.ids.length + ' 项配置。', 'success');
    });
    return;
  }
  await run('正在应用所选配置…', '未能确认导入结果。请检查本机配置并重新预览。', async () => {
    await request('apply', fields);
    populate(null);
    importing = false;
    encrypted.checked = true;
  });
  if (!importing) {
    await scan('已导入 ' + fields.ids.length + ' 项配置。');
    $('export').focus();
  }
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
encrypted.addEventListener('change', () => { feedback(''); update(); });
writeEnabled.addEventListener('change', () => {
  const requested = writeEnabled.checked;
  run(requested ? '请在系统窗口中确认启用本机配置写入…' : '正在关闭本机配置写入…',
    '未能保存写入设置，请刷新后重试。', async () => {
      const result = await request('write-preference', { enabled: requested });
      writesEnabled = result.writes_enabled === true;
      if (!writesEnabled) selected.clear();
      feedback(result.message || (writesEnabled ? '已启用本机配置写入。' : '已关闭本机配置写入。'), writesEnabled ? 'warning' : '');
    });
});
$('refresh').addEventListener('click', () => importing ? preview() : scan());
$('choose').addEventListener('click', preview);
$('submit').addEventListener('click', () => {
  if (!importing) return submit();
  const { conflicts } = selection();
  $('confirm-body').textContent = '将新增 ' + (selected.size - conflicts) + ' 项配置，覆盖 '
    + conflicts + ' 项本机配置。未勾选的项目不会写入。';
  dialog.returnValue = '';
  dialog.showModal();
});
dialog.addEventListener('close', () => {
  if (dialog.returnValue === 'apply') submit();
  else feedback('已取消应用，保留当前选择。');
});
window.addEventListener('pagehide', () => {
  if (importing && revision !== null && !busy) request('cancel', {}, true).catch(() => {});
});
scan();
