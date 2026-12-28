// The page. It only draws what the Node entry returns and asks its own routes for everything.

import { createScanQueue } from './scan-queue.js';
import { diffViewState, validateDiffSelection } from './diff-view.js';
import { UNDO_VISIBLE_MS, filterHistory, formatScanTime, normalizeRetention, paginate } from './history-view.js';
import { groupCoverage, groupFindings, inputKindLabel, levelSummary, mergeCommands, visibleRows } from './report-view.js';

const PAGE_SUFFIX = '/inspector';
const VIEW_KEY = 'skill-inspector:view';
const FALLBACK_LEVELS = ['需人工判断', '需关注', '提示'];
const LIST_ROWS = 5;
const FILE_LIST_LIMIT = 20;
const COVERAGE_FILE_LIMIT = 50;
const SVG_NS = 'http://www.w3.org/2000/svg';

const page = window.location.pathname.replace(/\/+$/, '');
const BASE = page.endsWith(PAGE_SUFFIX) ? page.slice(0, -PAGE_SUFFIX.length) : page;
const api = (path) => `${BASE}/api${path}`;

const state = {
  report: null,
  reportId: '',
  rules: [],
  levels: FALLBACK_LEVELS,
  allHistory: [],
  matchedIds: new Set(),
  historyPage: 1,
  historyPageSize: 10,
  retention: normalizeRetention(undefined),
  historyQuery: '',
  historySource: 'all',
  historyFrom: '',
  historyTo: '',
  historyFavoriteOnly: false,
  // The filter the current list was loaded with; a request that fails falls back to it.
  applied: { q: '', source: 'all', favorite: false, from: '', to: '' },
  selection: new Set(),
  selectionBusy: false,
  historyConfirm: null,
  historyBusy: false,
  historyWriting: false,
  historyRequest: 0,
  undo: null,
  undoTimer: undefined,
  statusText: '',
  statusState: 'idle',
  statusIsDelete: false,
  diff: null,
  tab: 'overview',
  levelFilter: '',
  ruleFilter: '',
  // What the reader opened: finding groups, finding rows, coverage groups and list rows.
  groupState: new Map(),
  openFindings: new Set(),
  openCoverage: new Set(),
  openRows: new Set(),
  coverageOpen: false,
  showAll: { commands: false, network: false, outside: false },
  baseId: '',
  headId: '',
  busy: false,
};

// Requests that arrive while a scan runs wait here instead of being dropped.
const queue = createScanQueue();

const elements = {
  form: document.getElementById('scan-form'),
  pathInput: document.getElementById('path-input'),
  scanButton: document.getElementById('scan-button'),
  statusBar: document.querySelector('.status-bar'),
  status: document.getElementById('status'),
  statusAction: document.getElementById('status-action'),
  hostNote: document.getElementById('host-note'),
  introButton: document.getElementById('intro-button'),
  introPanel: document.getElementById('intro-panel'),
  tabs: [...document.querySelectorAll('.tabs [data-tab]')],
  views: {
    overview: document.getElementById('view-overview'),
    findings: document.getElementById('view-findings'),
    history: document.getElementById('view-history'),
  },
  levelTiles: document.getElementById('level-tiles'),
  overviewEmpty: document.querySelector('.overview-empty'),
  reportBody: document.querySelector('.report-body'),
  reportPath: document.querySelector('.report-path'),
  reportMeta: document.querySelector('.report-meta'),
  coverageText: document.querySelector('.coverage-text'),
  coverageToggle: document.getElementById('coverage-toggle'),
  coverageDetail: document.getElementById('coverage-detail'),
  lists: {
    commands: document.getElementById('commands-list'),
    network: document.getElementById('network-list'),
    outside: document.getElementById('outside-list'),
  },
  counts: {
    commands: document.querySelector('[data-count="commands"]'),
    network: document.querySelector('[data-count="network"]'),
    outside: document.querySelector('[data-count="outside"]'),
  },
  more: {
    commands: document.querySelector('[data-more="commands"]'),
    network: document.querySelector('[data-more="network"]'),
    outside: document.querySelector('[data-more="outside"]'),
  },
  permissionsLine: document.getElementById('permissions-line'),
  findingsFilters: document.querySelector('.filters'),
  levelFilter: document.getElementById('level-filter'),
  ruleFilter: document.getElementById('rule-filter'),
  findingsCount: document.getElementById('findings-count'),
  findingsList: document.getElementById('findings-list'),
  diffBase: document.getElementById('diff-base'),
  diffHead: document.getElementById('diff-head'),
  diffButton: document.getElementById('diff-button'),
  diffSummary: document.getElementById('diff-summary'),
  diffList: document.getElementById('diff-list'),
  historyToolbar: document.getElementById('history-toolbar'),
  historySearch: document.getElementById('history-search'),
  historyFrom: document.getElementById('history-from'),
  historyTo: document.getElementById('history-to'),
  historyDateClear: document.getElementById('history-date-clear'),
  historySource: document.getElementById('history-source'),
  historyFavorite: document.getElementById('history-favorite'),
  historySelectAll: document.getElementById('history-select-all'),
  historyRetention: document.getElementById('history-retention'),
  historyActionsBar: document.getElementById('history-actions-bar'),
  historySelectedCount: document.getElementById('history-selected-count'),
  historyBulkFavorite: document.getElementById('history-bulk-favorite'),
  historyBulkDelete: document.getElementById('history-bulk-delete'),
  historySelectionClear: document.getElementById('history-selection-clear'),
  historyCount: document.getElementById('history-count'),
  historyPage: document.getElementById('history-page'),
  historyPrev: document.getElementById('history-prev'),
  historyNext: document.getElementById('history-next'),
  historyClear: document.getElementById('history-clear'),
  historyList: document.getElementById('history-list'),
  historyEmpty: document.getElementById('history-empty'),
  historyConfirm: document.getElementById('history-confirm'),
  historyConfirmText: document.getElementById('history-confirm-text'),
  historyConfirmOk: document.getElementById('history-confirm-ok'),
  historyConfirmCancel: document.getElementById('history-confirm-cancel'),
  exportActions: document.querySelector('.button-row.actions'),
  exportMarkdown: document.getElementById('export-markdown'),
  exportJson: document.getElementById('export-json'),
  handOff: document.getElementById('hand-off'),
};

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function svgElement(className, size, paths, filled = false) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  for (const definition of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', definition);
    path.setAttribute('fill', filled ? 'currentColor' : 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.5');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
  }
  return svg;
}

function chevron() {
  const svg = svgElement('chevron', 12, ['M5 2.5 9.5 6 5 9.5']);
  svg.setAttribute('viewBox', '0 0 12 12');
  return svg;
}

const STAR_PATH = 'M8 1.9l1.85 3.9 4.25.55-3.1 2.95.8 4.2L8 11.55 4.2 13.5l.8-4.2L1.9 6.35l4.25-.55z';
const TRASH_PATHS = ['M2.8 4.4h10.4', 'M6.3 4.4V2.9h3.4v1.5', 'M4.2 4.4l.6 8.7h6.4l.6-8.7', 'M6.9 6.9v4', 'M9.1 6.9v4'];

function setStatus(message, stateName = 'idle') {
  state.statusText = message;
  state.statusState = stateName;
  state.statusIsDelete = false;
  renderStatus();
}

function renderStatus() {
  const hasAction = state.undo !== null;
  elements.status.textContent = state.statusText;
  elements.status.dataset.state = state.statusState;
  elements.statusAction.hidden = !hasAction;
  elements.statusBar.classList.toggle('is-empty', state.statusText === '' && !hasAction);
}

function setInputInvalid(invalid) {
  if (invalid) elements.pathInput.setAttribute('aria-invalid', 'true');
  else elements.pathInput.removeAttribute('aria-invalid');
}

async function request(path, options) {
  const response = await fetch(api(path), {
    headers: { 'content-type': 'application/json' },
    ...options,
  });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const failure = new Error(payload.message || `请求失败（${response.status}）。`);
    failure.code = payload.error;
    throw failure;
  }
  return payload;
}

/* ---------------- view state ---------------- */

function saveView() {
  try {
    window.localStorage.setItem(
      VIEW_KEY,
      JSON.stringify({
        tab: state.tab,
        levelFilter: state.levelFilter,
        ruleFilter: state.ruleFilter,
        historyQuery: state.historyQuery,
        historySource: state.historySource,
      }),
    );
  } catch {
    // Storage can be refused; the page works without it.
  }
}

function restoreView() {
  try {
    const raw = window.localStorage.getItem(VIEW_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (typeof saved.levelFilter === 'string') state.levelFilter = saved.levelFilter;
    if (typeof saved.ruleFilter === 'string') state.ruleFilter = saved.ruleFilter;
    if (typeof saved.historyQuery === 'string') state.historyQuery = saved.historyQuery;
    if (['all', 'directory', 'zip', 'github'].includes(saved.historySource)) state.historySource = saved.historySource;
    if (typeof saved.tab === 'string' && elements.views[saved.tab]) state.tab = saved.tab;
  } catch {
    // A damaged record is ignored.
  }
}

// The Host may reload a hidden page without notice, so the view state is saved the moment the page
// becomes hidden (docs/runtime.md: do not rely on beforeunload or unload).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') saveView();
  if (document.visibilityState === 'visible' && elements.pathInput.value === state.report?.input?.path) {
    elements.pathInput.value = '';
  }
});

/* ---------------- tabs ---------------- */

function showTab(name) {
  state.tab = name;
  for (const key of Object.keys(elements.views)) {
    elements.views[key].hidden = key !== name;
  }
  for (const button of elements.tabs) {
    button.setAttribute('aria-selected', button.dataset.tab === name ? 'true' : 'false');
  }
  saveView();
}

/* ---------------- rendering ---------------- */

function clear(element) {
  while (element.firstChild) element.removeChild(element.firstChild);
}

function resetOpen() {
  state.groupState.clear();
  state.openFindings.clear();
  state.openCoverage.clear();
  state.openRows.clear();
  state.coverageOpen = false;
  state.showAll = { commands: false, network: false, outside: false };
}

function render() {
  renderTabs();
  renderOverview();
  renderFilters();
  renderFindings();
  renderHistory();
  renderStatus();
}

function renderTabs() {
  showTab(state.tab);
}

function tile(level, value) {
  const box = node('div', 'tile');
  box.dataset.level = level;
  const dot = node('span', 'level-dot');
  dot.dataset.level = level;
  box.append(node('div', 'tile-value', String(value)), dot, node('span', 'tile-label', level));
  return box;
}

function fileList(files, limit) {
  const list = node('ul', 'file-list');
  for (const file of files.slice(0, limit)) list.append(node('li', '', file));
  if (files.length > limit) list.append(node('li', 'file-more', `还有 ${files.length - limit} 个`));
  return list;
}

function renderOverview() {
  const report = state.report;
  clear(elements.levelTiles);
  const levels = report ? report.summary.levels : {};
  for (const level of state.levels) elements.levelTiles.append(tile(level, levels[level] ?? 0));
  elements.overviewEmpty.hidden = report !== null;
  elements.reportBody.hidden = report === null;
  elements.exportActions.hidden = report === null;
  if (!report) return;

  elements.reportPath.textContent = report.input.path;
  elements.reportPath.title = report.input.path;
  elements.reportMeta.textContent = ` · ${inputKindLabel(report.input.kind)} · ${formatScanTime(report.scannedAt)}`;

  const summary = report.summary;
  elements.coverageText.textContent = `${summary.files} 个文件：逐行分析 ${summary.analyzed}，未逐行分析 ${summary.files - summary.analyzed}`;
  elements.coverageToggle.setAttribute('aria-expanded', String(state.coverageOpen));
  elements.coverageDetail.hidden = !state.coverageOpen;
  clear(elements.coverageDetail);
  if (state.coverageOpen) {
    for (const group of groupCoverage(report)) {
      const open = state.openCoverage.has(group.key);
      const block = node('div', 'coverage-group');
      const toggle = node('button', 'group-toggle');
      toggle.type = 'button';
      toggle.dataset.key = group.key;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.append(chevron(), node('span', 'coverage-text', group.text), node('span', 'count', ` ${group.count}`));
      block.append(toggle);
      if (open) {
        const list = node('ul', 'file-list');
        for (const item of group.files.slice(0, COVERAGE_FILE_LIMIT)) {
          const itemNode = node('li');
          itemNode.append(node('code', '', `${item.file}${item.suffix}`));
          list.append(itemNode);
        }
        if (group.files.length > COVERAGE_FILE_LIMIT) list.append(node('li', 'file-more', `还有 ${group.files.length - COVERAGE_FILE_LIMIT} 个`));
        block.append(list);
      }
      elements.coverageDetail.append(block);
    }
  }

  renderAggregateList('commands', mergeCommands(report.commands).map((row) => ({ name: row.label, count: row.count, files: row.files, entries: row.entries })));
  renderAggregateList('network', report.network.map((row) => ({ name: row.host, count: row.count, files: row.files })));
  renderAggregateList('outside', report.outsidePaths.map((row) => ({ name: row.path, count: row.count, files: row.files, api: row.kind === 'api' })));

  const permissions = report.permissions;
  if (permissions.status === 'not-applicable') {
    elements.permissionsLine.textContent = '不适用：被扫包里没有 miniapp/miniapp.json。';
  } else {
    const declared = permissions.declared.length > 0 ? permissions.declared.join('、') : '无';
    const undeclared = permissions.undeclared.length > 0 ? permissions.undeclared.length : 0;
    elements.permissionsLine.textContent = `清单：${permissions.manifest}；声明：${declared}；检测到调用 ${permissions.used.length} 处，其中未声明 ${undeclared} 处。`;
  }
}

function renderAggregateList(name, rows) {
  elements.counts[name].textContent = String(rows.length);
  const list = elements.lists[name];
  clear(list);
  for (const row of visibleRows(rows, state.showAll[name], LIST_ROWS)) {
    const key = `${name}:${row.name}`;
    const open = state.openRows.has(key);
    const item = node('li', 'list-row');
    const toggle = node('button', 'row-toggle');
    toggle.type = 'button';
    toggle.dataset.row = key;
    toggle.setAttribute('aria-expanded', String(open));
    const label = node('span', 'row-name', row.name);
    label.title = row.name;
    toggle.append(chevron(), label, node('span', 'row-meta', ` ${row.count} 处 · ${row.files.length} 个文件`));
    item.append(toggle);
    if (open) {
      const detail = node('div', 'row-detail');
      if (row.api) detail.append(node('p', 'row-note', '运行时解析'));
      for (const entry of row.entries ?? []) {
        const location = entry.first ? `${entry.first.file}:${entry.first.line}` : '';
        detail.append(node('p', 'row-note', location));
        const snippet = node('pre');
        snippet.textContent = entry.snippet;
        detail.append(snippet);
      }
      detail.append(fileList(row.files, FILE_LIST_LIMIT));
      item.append(detail);
    }
    list.append(item);
  }
  const more = elements.more[name];
  more.hidden = rows.length <= LIST_ROWS;
  clear(more);
  more.append(document.createTextNode(state.showAll[name] ? `只显示前 ${LIST_ROWS} 条` : `显示全部 ${rows.length} 条`), chevron());
  more.setAttribute('aria-expanded', String(state.showAll[name]));
}

function renderFilters() {
  const levelValue = state.levelFilter;
  clear(elements.levelFilter);
  elements.levelFilter.append(new Option('全部级别', ''));
  for (const level of state.levels) elements.levelFilter.append(new Option(level, level));
  elements.levelFilter.value = state.levels.includes(levelValue) ? levelValue : '';
  state.levelFilter = elements.levelFilter.value;

  const ruleValue = state.ruleFilter;
  clear(elements.ruleFilter);
  elements.ruleFilter.append(new Option('全部规则', ''));
  for (const rule of state.rules) {
    elements.ruleFilter.append(new Option(`${rule.title}（${rule.id}）`, rule.id));
  }
  elements.ruleFilter.value = state.rules.some((rule) => rule.id === ruleValue) ? ruleValue : '';
  state.ruleFilter = elements.ruleFilter.value;
}

function findingItem(finding, groupKey, groupTitle, extra) {
  const key = `${groupKey}\n${finding.id}\n${finding.file}\n${finding.line}`;
  const open = state.openFindings.has(key);
  const item = node('li', 'finding-item');
  const row = node('button', 'finding-row');
  row.type = 'button';
  row.dataset.finding = key;
  row.dataset.level = finding.level;
  row.setAttribute('aria-expanded', String(open));
  const location = finding.line > 0 ? `${finding.file}:${finding.line}` : finding.file;
  const code = node('code', 'finding-loc', location);
  code.title = location;
  row.append(code, node('span', 'finding-match', finding.match));
  item.append(row);
  if (!open) return item;

  const detail = node('div', 'finding-detail');
  if (typeof finding.title === 'string' && finding.title !== groupTitle) detail.append(node('p', 'finding-title-line', finding.title));
  detail.append(node('p', 'finding-detail-text', finding.detail));
  if (finding.snippet !== finding.match) {
    const snippet = node('pre', 'finding-snippet');
    snippet.textContent = finding.snippet;
    detail.append(snippet);
  }
  if (finding.context) {
    detail.append(node('p', 'finding-context-label', `上下文 第 ${finding.context.startLine}–${finding.context.endLine} 行，> 为命中行`));
    const context = node('pre', 'finding-context');
    context.textContent = finding.context.text;
    detail.append(context);
  }
  detail.append(node('p', 'finding-rule', `规则 ${finding.rule}${finding.inTests ? ' · 来自测试目录' : ''}`));
  if (extra) extra(detail);
  item.append(detail);
  return item;
}

function groupIsOpen(key, level) {
  return state.groupState.has(key) ? state.groupState.get(key) : level !== '提示';
}

function appendFindingGroups(container, findings, scope, extraFor) {
  for (const group of groupFindings(findings, state.levels)) {
    const key = `${scope}${group.level}\n${group.rule}`;
    const open = groupIsOpen(key, group.level);
    const section = node('section', 'finding-group');
    section.dataset.level = group.level;
    section.dataset.rule = group.rule;
    const toggle = node('button', 'group-toggle');
    toggle.type = 'button';
    toggle.dataset.group = key;
    toggle.dataset.level = group.level;
    toggle.setAttribute('aria-expanded', String(open));
    const dot = node('span', 'level-dot');
    dot.dataset.level = group.level;
    const levelName = node('span', 'level-name', group.level);
    levelName.dataset.level = group.level;
    toggle.append(chevron(), dot, levelName, node('span', 'finding-group-title', ` ${group.title}`), node('span', 'count', ` ${group.findings.length} 条`));
    const list = node('ul', 'finding-items');
    list.hidden = !open;
    if (open) {
      for (const finding of group.findings) list.append(findingItem(finding, key, group.title, extraFor ? extraFor(finding) : undefined));
    }
    section.append(toggle, list);
    container.append(section);
  }
}

function renderFindings() {
  const report = state.report;
  elements.findingsFilters.hidden = report === null;
  clear(elements.findingsList);
  if (!report) {
    elements.findingsCount.textContent = '';
    return;
  }
  const visible = report.findings.filter((finding) => {
    if (state.levelFilter !== '' && finding.level !== state.levelFilter) return false;
    if (state.ruleFilter !== '' && finding.rule !== state.ruleFilter) return false;
    return true;
  });
  elements.findingsCount.textContent = `${visible.length} / ${report.findings.length} 条`;
  if (visible.length === 0) {
    elements.findingsList.append(node('p', 'empty', '这个筛选条件下没有发现'));
    return;
  }
  appendFindingGroups(elements.findingsList, visible, '', undefined);
}

/* ---------------- history ---------------- */

function entryById(id) {
  return state.allHistory.find((entry) => entry.id === id);
}

function historyInput(entry) {
  return entry.canonicalUrl || entry.inputPath || entry.root || '';
}

function historyRow(entry, busy) {
  const selected = state.selection.has(entry.id);
  const favorite = entry.favorite === true;
  const row = node('li', 'history-row');
  row.dataset.id = entry.id;
  row.dataset.selected = String(selected);
  row.dataset.favorite = String(favorite);

  const checkCell = node('label', 'history-check-cell');
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.className = 'history-check';
  check.checked = selected;
  check.disabled = busy || state.selectionBusy;
  check.dataset.id = entry.id;
  check.setAttribute('aria-label', '选择这份报告');
  checkCell.append(check);

  const pathText = historyInput(entry);
  const open = node('button', 'history-open');
  open.type = 'button';
  open.dataset.id = entry.id;
  open.title = pathText;
  const path = node('span', 'history-path', pathText);
  path.title = pathText;
  open.append(path);

  const star = node('button', 'history-favorite');
  star.type = 'button';
  star.dataset.id = entry.id;
  star.disabled = busy || state.selectionBusy;
  star.setAttribute('aria-pressed', String(favorite));
  star.setAttribute('aria-label', favorite ? '取消收藏' : '收藏这份报告');
  star.append(svgElement('icon star', 16, [STAR_PATH], favorite));

  const remove = node('button', 'history-delete');
  remove.type = 'button';
  remove.dataset.id = entry.id;
  remove.disabled = busy || state.selectionBusy;
  remove.setAttribute('aria-label', '删除这份报告');
  remove.append(svgElement('icon trash', 16, TRASH_PATHS));

  const meta = node('div', 'history-meta');
  const time = node('time', '', formatScanTime(entry.scannedAt));
  time.dateTime = entry.scannedAt;
  meta.append(node('span', '', inputKindLabel(entry.kind)), document.createTextNode(' · '), time, document.createTextNode(' · '), node('span', '', levelSummary(entry.levels, FALLBACK_LEVELS)));

  row.append(checkCell, open, star, remove, meta);
  return row;
}

function invalidDateRange() {
  return state.historyFrom !== '' && state.historyTo !== '' && state.historyFrom > state.historyTo;
}

// Always recheck the selection at the point of use, including when a previous page is still drawn.
function selectedHistoryIds() {
  if (state.historyBusy || state.historyWriting || invalidDateRange()) return [];
  return [...state.selection].filter((id) => state.matchedIds.has(id));
}

function renderHistory() {
  const filtered = filterHistory(state.allHistory, state.applied).filter((entry) => state.matchedIds.has(entry.id));
  const page = paginate(filtered, state.historyPage, state.historyPageSize);
  state.historyPage = page.page;
  for (const id of state.selection) {
    if (!state.matchedIds.has(id)) state.selection.delete(id);
  }
  const busy = state.historyBusy || state.historyWriting || invalidDateRange();

  clear(elements.historyList);
  elements.historyEmpty.hidden = page.entries.length > 0;
  elements.historyEmpty.textContent = busy && state.allHistory.length === 0
    ? '正在读取历史…'
    : state.allHistory.length === 0
      ? '还没有历史'
      : '这个筛选条件下没有报告';
  elements.historySearch.value = state.historyQuery;
  elements.historySource.value = state.historySource;
  elements.historyRetention.value = String(state.retention);
  elements.historyFrom.value = state.historyFrom;
  elements.historyTo.value = state.historyTo;
  elements.historyDateClear.disabled = state.historyFrom === '' && state.historyTo === '';
  elements.historyFavorite.checked = state.historyFavoriteOnly;
  for (const entry of page.entries) elements.historyList.append(historyRow(entry, busy));

  elements.historyCount.textContent = `${page.total} / ${state.allHistory.length} 份`;
  elements.historyPage.textContent = `${page.page} / ${page.totalPages} 页`;
  elements.historyPrev.disabled = busy || page.page <= 1;
  elements.historyNext.disabled = busy || page.page >= page.totalPages;
  elements.historyClear.disabled = busy || state.selectionBusy || state.allHistory.length === 0;
  elements.historyRetention.disabled = busy || state.selectionBusy;
  elements.historyToolbar.setAttribute('aria-busy', String(state.historyBusy || state.historyWriting));

  const total = state.matchedIds.size;
  const selected = [...state.selection];
  elements.historySelectAll.disabled = busy || state.selectionBusy || total === 0;
  elements.historySelectAll.checked = total > 0 && selected.length === total;
  elements.historySelectAll.indeterminate = selected.length > 0 && selected.length < total;
  elements.historyActionsBar.hidden = selected.length === 0 || invalidDateRange();
  elements.historyActionsBar.setAttribute('aria-busy', state.selectionBusy ? 'true' : 'false');
  elements.historySelectedCount.textContent = `已选 ${selected.length} 份`;
  const allFavorite = selected.length > 0 && selected.every((id) => entryById(id)?.favorite === true);
  elements.historyBulkFavorite.textContent = allFavorite ? '取消收藏' : '收藏';
  elements.historyBulkFavorite.disabled = busy || state.selectionBusy;
  elements.historyBulkDelete.disabled = busy || state.selectionBusy;

  elements.historyConfirm.hidden = state.historyConfirm === null || busy;
  if (state.historyConfirm !== null) {
    elements.historyConfirmText.textContent = state.historyConfirm.text;
    elements.historyConfirmOk.textContent = state.historyConfirm.action === 'retention' ? '按此上限保留' : '确认删除';
    elements.historyConfirmOk.disabled = busy;
    elements.historyConfirmCancel.disabled = busy;
  }

  const compareRoot = state.report?.input.compareRoot ?? state.report?.input.root;
  const view = diffViewState(state.allHistory, compareRoot, state);
  elements.diffSummary.textContent = state.diff === null ? view.message : elements.diffSummary.textContent;
  fillSelect(elements.diffBase, view.available, view.baseId);
  fillSelect(elements.diffHead, view.available, view.headId);
  // A selection that no longer exists clears the comparison; paging and favourites keep it.
  if (view.baseId !== state.baseId || view.headId !== state.headId) state.diff = null;
  state.baseId = view.baseId;
  state.headId = view.headId;
  renderDiff();
}

function fillSelect(select, entries, selected) {
  clear(select);
  select.append(new Option('（选一份报告）', ''));
  for (const entry of entries) {
    select.append(new Option(`${formatScanTime(entry.scannedAt)} · ${entry.findings} 条发现`, entry.id));
  }
  select.value = selected;
}

function renderDiff() {
  const diff = state.diff;
  clear(elements.diffList);
  if (!diff) {
    elements.diffSummary.textContent = diffViewState(
      state.allHistory,
      state.report?.input.compareRoot ?? state.report?.input.root,
      state,
    ).message;
    return;
  }
  if (!diff.sameRoot) {
    elements.diffSummary.textContent = '这两份报告不是同一个真实路径，差异只作参考';
  } else {
    elements.diffSummary.textContent = `新增 ${diff.counts.added} 条，消失 ${diff.counts.removed} 条，变更 ${diff.counts.changed} 条`;
  }
  const changed = diff.changed.flatMap((entry) => entry.after.map((finding, index) => ({ finding, before: entry.before[index] })));
  const sections = [
    ['新增', diff.added, undefined],
    ['消失', diff.removed, undefined],
    ['变更', changed.map((item) => item.finding), (finding) => {
      const item = changed.find((candidate) => candidate.finding === finding);
      if (item?.before === undefined) return undefined;
      return (detail) => {
        detail.append(node('p', 'finding-context-label', '上一次：'));
        const previous = node('pre', 'finding-snippet');
        previous.textContent = item.before.snippet;
        detail.append(previous);
      };
    }],
  ];
  for (const [title, findings, extraFor] of sections) {
    const block = node('div', 'diff-group');
    block.append(node('h3', '', `${title}（${findings.length}）`));
    if (findings.length === 0) block.append(node('p', 'empty', '没有。'));
    else appendFindingGroups(block, findings, `diff:${title}:`, extraFor);
    elements.diffList.append(block);
  }
}

/* ---------------- history actions ---------------- */

function setDateInvalid(invalid) {
  for (const input of [elements.historyFrom, elements.historyTo]) {
    if (invalid) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
}

let searchTimer;

function changeHistoryFilter(debounce = false) {
  // Invalidate the previous request now, even when the next search is still waiting to run.
  window.clearTimeout(searchTimer);
  state.historyRequest += 1;
  state.selection.clear();
  state.historyConfirm = null;
  const invalid = invalidDateRange();
  setDateInvalid(invalid);
  if (invalid) {
    state.historyBusy = false;
    renderHistory();
    setStatus('起始日期晚于结束日期', 'error');
    return;
  }
  if (state.statusText === '起始日期晚于结束日期') setStatus('');
  if (debounce) {
    state.historyBusy = true;
    renderHistory();
    searchTimer = window.setTimeout(() => void loadHistory(1), 250);
  } else {
    void loadHistory(1);
  }
}

function askClear() {
  if (state.allHistory.length === 0) return;
  const favorites = state.allHistory.filter((entry) => entry.favorite === true).length;
  state.historyConfirm = {
    action: 'clear',
    text: `清空全部报告（${state.allHistory.length} 份${favorites > 0 ? `，其中 ${favorites} 份收藏` : ''}）？报告文件和差异选择会一起删除，无法恢复`,
  };
  renderHistory();
  elements.historyConfirmCancel.focus();
}

function askRetention(limit) {
  if (limit === state.retention) return;
  const plain = state.allHistory.filter((entry) => entry.favorite !== true).length;
  const favorites = state.allHistory.length - plain;
  const removed = Math.max(0, plain - limit);
  if (limit > state.retention || removed === 0) {
    void changeRetention(limit).catch((error) => setStatus(error.message, 'error'));
    return;
  }
  state.historyConfirm = {
    action: 'retention',
    limit,
    text: `把保留上限降到 ${limit} 份？超出的 ${removed} 份最旧报告及文件会立即删除，无法恢复${favorites > 0 ? '；已收藏的报告不受影响' : ''}`,
  };
  renderHistory();
  elements.historyConfirmCancel.focus();
}

function cancelHistoryConfirm() {
  state.historyConfirm = null;
  render();
}

async function changeRetention(limit) {
  state.historyWriting = true;
  renderHistory();
  try {
    const payload = await request('/history/retention', {
      method: 'POST',
      body: JSON.stringify({ limit }),
    });
    state.retention = normalizeRetention(payload.retention);
    if (payload.removed?.includes(state.reportId)) clearReportState();
    state.historyConfirm = null;
    await loadHistory(1);
  } finally {
    state.historyWriting = false;
    render();
  }
}

async function confirmHistoryAction() {
  const pending = state.historyConfirm;
  if (pending === null || state.historyBusy || state.historyWriting) return;
  try {
    if (pending.action === 'retention') {
      try {
        await changeRetention(pending.limit);
        setStatus(`保留上限已改为 ${pending.limit} 份`, 'success');
      } catch (error) {
        state.historyConfirm = null;
        setStatus(error.message, 'error');
        render();
      }
      return;
    }
    state.historyWriting = true;
    renderHistory();
    await request('/history', { method: 'DELETE' });
    clearUndo();
    clearReportState();
    state.selection.clear();
    setStatus('全部报告已清空', 'success');
    state.historyConfirm = null;
    await loadHistory(1);
  } catch (error) {
    state.historyConfirm = null;
    setStatus(error.message, 'error');
  } finally {
    state.historyWriting = false;
    render();
  }
}

function clearUndo() {
  window.clearTimeout(state.undoTimer);
  state.undoTimer = undefined;
  state.undo = null;
}

// The undo button belongs to the latest delete only; a new delete replaces it.
function showUndo(ids, currentId, undoMs, text) {
  clearUndo();
  state.undo = { ids, currentId };
  state.statusText = text;
  state.statusState = 'idle';
  state.statusIsDelete = true;
  const windowMs = typeof undoMs === 'number' ? undoMs : UNDO_VISIBLE_MS;
  state.undoTimer = window.setTimeout(() => {
    state.undo = null;
    state.undoTimer = undefined;
    if (state.statusIsDelete) {
      state.statusText = '';
      state.statusState = 'idle';
      state.statusIsDelete = false;
    }
    renderStatus();
  }, Math.min(windowMs, UNDO_VISIBLE_MS));
  renderStatus();
}

function afterDelete(deleted, missing, undoMs, single) {
  for (const id of deleted) state.selection.delete(id);
  const currentId = deleted.includes(state.reportId) ? state.reportId : '';
  if (currentId) clearReportState();
  const text = single
    ? '已删除'
    : `已删除 ${deleted.length} 份${missing.length > 0 ? `，${missing.length} 份已不存在` : ''}`;
  showUndo(deleted, currentId, undoMs, text);
}

async function deleteSingle(id) {
  if (state.historyBusy || state.selectionBusy || entryById(id) === undefined) return;
  state.selectionBusy = true;
  renderHistory();
  try {
    const payload = await request(`/reports/${encodeURIComponent(id)}`, { method: 'DELETE' });
    afterDelete([id], [], payload.undoMs, true);
  } catch (error) {
    setStatus(error.message, 'error');
  } finally {
    state.selectionBusy = false;
    await loadHistory();
  }
}

async function deleteSelected() {
  const ids = selectedHistoryIds();
  if (ids.length === 0 || state.historyBusy || state.selectionBusy) return;
  state.selectionBusy = true;
  renderHistory();
  try {
    const payload = await request('/history/delete', { method: 'POST', body: JSON.stringify({ ids }) });
    state.selection.clear();
    if (payload.deleted.length > 0) afterDelete(payload.deleted, payload.missing, payload.undoMs, false);
    else setStatus(`已删除 0 份，${payload.missing.length} 份已不存在`);
  } catch (error) {
    setStatus(error.message, 'error');
  } finally {
    state.selectionBusy = false;
    await loadHistory();
  }
}

async function undoLastDelete() {
  const pending = state.undo;
  if (pending === null || state.historyBusy || state.selectionBusy) return;
  clearUndo();
  renderStatus();
  try {
    const payload = await request('/history/restore', { method: 'POST', body: JSON.stringify({ ids: pending.ids }) });
    if (!state.reportId && pending.currentId && payload.restored.includes(pending.currentId)) {
      await openHistoryReport(pending.currentId);
    }
    setStatus('已恢复', 'success');
    await loadHistory();
  } catch (error) {
    if (error?.code === 'undo_expired') setStatus('撤销已过期，没能恢复', 'error');
    else if (error?.code === 'retention_limit') setStatus('保留上限不够，这些报告没有恢复', 'error');
    else setStatus(error.message, 'error');
  }
}

function applyFavorite(id, favorite) {
  const entry = entryById(id);
  if (entry === undefined) return;
  entry.favorite = favorite;
  entry.favoritedAt = favorite ? new Date().toISOString() : null;
}

async function setFavorites(ids, favorite) {
  if (ids.length === 0 || state.historyBusy || state.selectionBusy) return;
  state.selectionBusy = true;
  renderHistory();
  try {
    const payload = await request('/history/favorite', { method: 'POST', body: JSON.stringify({ ids, favorite }) });
    for (const id of payload.updated) applyFavorite(id, favorite);
    if (!favorite && state.applied.favorite) {
      for (const id of payload.updated) state.matchedIds.delete(id);
    }
    if (payload.missing.length > 0) {
      for (const id of payload.missing) state.selection.delete(id);
      state.selectionBusy = false;
      await loadHistory();
      return;
    }
  } catch (error) {
    setStatus(error.message, 'error');
  } finally {
    state.selectionBusy = false;
    renderHistory();
  }
}

async function openHistoryReport(id) {
  try {
    const report = await request(`/reports/${encodeURIComponent(id)}`);
    state.report = report;
    state.reportId = id;
    state.diff = null;
    state.baseId = '';
    state.headId = '';
    resetOpen();
    elements.pathInput.value = report.input?.path ?? '';
    state.levels = Object.keys(report.summary?.levels ?? {});
    if (state.levels.length === 0) state.levels = FALLBACK_LEVELS;
    render();
    showTab(report.findings?.length > 0 ? 'findings' : 'overview');
    setStatus('已打开历史报告', 'success');
  } catch (error) {
    setStatus(error.message, 'error');
  }
}

async function loadHistory(requestedPage = state.historyPage) {
  window.clearTimeout(searchTimer);
  state.historyRequest += 1;
  const current = state.historyRequest;
  const requested = new URLSearchParams({
    q: state.historyQuery,
    source: state.historySource,
    page: String(requestedPage),
    pageSize: String(state.historyPageSize),
  });
  if (state.historyFrom !== '') requested.set('from', state.historyFrom);
  if (state.historyTo !== '') requested.set('to', state.historyTo);
  if (state.historyFavoriteOnly) requested.set('favorite', '1');
  state.historyBusy = true;
  renderHistory();
  try {
    const payload = await request(`/history?${requested.toString()}`);
    if (current !== state.historyRequest) return;
    // Commit the page and its matches together. Until then the user still sees the last good page.
    state.allHistory = payload.allEntries ?? [];
    state.matchedIds = new Set(payload.matchedIds);
    state.historyPage = payload.page ?? requestedPage;
    state.historyPageSize = payload.pageSize ?? state.historyPageSize;
    state.retention = normalizeRetention(payload.retention);
    state.applied = {
      q: state.historyQuery,
      source: state.historySource,
      favorite: state.historyFavoriteOnly,
      from: state.historyFrom,
      to: state.historyTo,
    };
    setDateInvalid(false);
  } catch (error) {
    if (current !== state.historyRequest) return;
    // Keep the list that is on screen and put the controls back to the filter it was loaded with.
    state.historyQuery = state.applied.q;
    state.historySource = state.applied.source;
    state.historyFavoriteOnly = state.applied.favorite;
    state.historyFrom = state.applied.from;
    state.historyTo = state.applied.to;
    setStatus(error.message, 'error');
  } finally {
    if (current === state.historyRequest) {
      state.historyBusy = false;
      render();
    }
  }
}

function onDateChange() {
  state.historyFrom = elements.historyFrom.value;
  state.historyTo = elements.historyTo.value;
  changeHistoryFilter();
}

function clearDates() {
  state.historyFrom = '';
  state.historyTo = '';
  changeHistoryFilter();
}

/* ---------------- scan and diff actions ---------------- */

// A scan request: from the form, or from a file the Host opened. While one scan is running the
// next one waits in the queue and the status line says so, instead of being dropped.
async function scan(target) {
  const value = (target ?? elements.pathInput.value).trim();
  if (!value) {
    setInputInvalid(true);
    setStatus('请先填本地路径、.zip 或 GitHub 仓库地址', 'error');
    return;
  }
  const accepted = queue.submit(value);
  if (!accepted.started) {
    setStatus(`正在扫描，这个文件已经排上队（还有 ${queue.size} 个在等），当前这次扫完后自动开始：${value}`);
    return;
  }
  await runScan(accepted.value);
}

async function runScan(value) {
  state.busy = true;
  setInputInvalid(false);
  elements.scanButton.disabled = true;
  elements.scanButton.setAttribute('aria-busy', 'true');
  setStatus('扫描中…', 'loading');
  try {
    const payload = await request('/scan', { method: 'POST', body: JSON.stringify({ path: value }) });
    state.report = payload.report;
    state.reportId = payload.id;
    elements.pathInput.value = value;
    state.levels = Object.keys(payload.report.summary.levels);
    resetOpen();
    setStatus(`扫完：${payload.report.summary.findings} 条发现，${payload.report.summary.files} 个文件`, 'success');
    await loadHistory();
    saveView();
  } catch (error) {
    setInputInvalid(error?.code === 'invalid-path' || error?.code === 'invalid-github-url');
    setStatus(error.message, 'error');
  } finally {
    state.busy = false;
    elements.scanButton.disabled = false;
    elements.scanButton.removeAttribute('aria-busy');
    render();
    const next = queue.done();
    if (next !== undefined) void runScan(next);
  }
}

async function runDiff() {
  const selection = validateDiffSelection({ baseId: elements.diffBase.value, headId: elements.diffHead.value });
  if (!selection.ok) {
    state.baseId = '';
    state.headId = '';
    state.diff = null;
    setStatus(selection.message);
    renderDiff();
    return false;
  }
  state.baseId = selection.baseId;
  state.headId = selection.headId;
  try {
    state.diff = await request(`/diff?base=${encodeURIComponent(state.baseId)}&head=${encodeURIComponent(state.headId)}`);
    renderDiff();
    return true;
  } catch (error) {
    state.diff = null;
    setStatus(error.message);
    renderDiff();
    return false;
  }
}

function clearReportState() {
  state.report = null;
  state.reportId = '';
  state.diff = null;
  state.baseId = '';
  state.headId = '';
  resetOpen();
  elements.pathInput.value = '';
}

async function downloadText(path, filename, mime) {
  const response = await fetch(api(path));
  if (!response.ok) {
    let message = `导出失败（${response.status}）。`;
    try {
      message = (await response.json()).message || message;
    } catch {
      // Keep the generic message.
    }
    setStatus(message);
    return;
  }
  const text = await response.text();
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  setStatus(`已导出 ${filename}`);
}

// The page API that adds text to the chat input. It is feature detected: on a client without it the
// page says so instead of failing silently.
async function handToAgent() {
  if (!state.reportId) {
    setStatus('先扫一次，再把报告交给 Agent');
    return;
  }
  const composer = window.miniapp?.host?.composer;
  if (!composer?.append) {
    setStatus('这个宿主不能把文字加进聊天输入框，交给 Agent 不可用');
    return;
  }
  try {
    const payload = await request(`/reports/${state.reportId}/handoff`);
    const note = payload.truncated ? `内容超过 100,000 个 UTF-16 单元，已截断（共 ${payload.totalUnits}）` : '';
    await composer.append(payload.text);
    setStatus(`已加到聊天输入框，确认后再发送${note ? `；${note}` : ''}`);
  } catch (error) {
    if (error && error.code === 'USER_CANCELLED') setStatus('已取消');
    else setStatus(`没有加进去（${(error && error.code) || '未知'}`);
  }
}

/* ---------------- wiring ---------------- */

elements.form.addEventListener('submit', (event) => {
  event.preventDefault();
  void scan();
});

elements.introButton.addEventListener('click', () => {
  const open = elements.introPanel.hidden;
  elements.introPanel.hidden = !open;
  elements.introButton.setAttribute('aria-expanded', String(open));
});

for (const button of elements.tabs) {
  button.addEventListener('click', () => showTab(button.dataset.tab));
}

elements.levelFilter.addEventListener('change', () => {
  state.levelFilter = elements.levelFilter.value;
  saveView();
  renderFindings();
});

elements.ruleFilter.addEventListener('change', () => {
  state.ruleFilter = elements.ruleFilter.value;
  saveView();
  renderFindings();
});

elements.coverageToggle.addEventListener('click', () => {
  state.coverageOpen = !state.coverageOpen;
  renderOverview();
});

elements.coverageDetail.addEventListener('click', (event) => {
  const toggle = event.target instanceof Element ? event.target.closest('button[data-key]') : null;
  if (!(toggle instanceof HTMLButtonElement)) return;
  const key = toggle.dataset.key;
  if (state.openCoverage.has(key)) state.openCoverage.delete(key);
  else state.openCoverage.add(key);
  renderOverview();
  elements.coverageDetail.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus();
});

for (const name of Object.keys(elements.lists)) {
  elements.lists[name].addEventListener('click', (event) => {
    const toggle = event.target instanceof Element ? event.target.closest('button[data-row]') : null;
    if (!(toggle instanceof HTMLButtonElement)) return;
    const key = toggle.dataset.row;
    if (state.openRows.has(key)) state.openRows.delete(key);
    else state.openRows.add(key);
    renderOverview();
    elements.lists[name].querySelector(`[data-row="${CSS.escape(key)}"]`)?.focus();
  });
  elements.more[name].addEventListener('click', () => {
    state.showAll[name] = !state.showAll[name];
    renderOverview();
    elements.more[name].focus();
  });
}

function onGroupClick(event, container) {
  const target = event.target instanceof Element ? event.target : null;
  if (target === null) return;
  const group = target.closest('button[data-group]');
  if (group instanceof HTMLButtonElement) {
    const key = group.dataset.group;
    state.groupState.set(key, !groupIsOpen(key, group.dataset.level));
    render();
    container.querySelector(`[data-group="${CSS.escape(key)}"]`)?.focus();
    return;
  }
  const row = target.closest('button[data-finding]');
  if (row instanceof HTMLButtonElement) {
    const key = row.dataset.finding;
    if (state.openFindings.has(key)) state.openFindings.delete(key);
    else state.openFindings.add(key);
    render();
    container.querySelector(`[data-finding="${CSS.escape(key)}"]`)?.focus();
  }
}

elements.findingsList.addEventListener('click', (event) => onGroupClick(event, elements.findingsList));
elements.diffList.addEventListener('click', (event) => onGroupClick(event, elements.diffList));

elements.diffBase.addEventListener('change', () => {
  state.baseId = elements.diffBase.value;
  state.diff = null;
  renderDiff();
});
elements.diffHead.addEventListener('change', () => {
  state.headId = elements.diffHead.value;
  state.diff = null;
  renderDiff();
});
elements.diffButton.addEventListener('click', () => {
  void runDiff();
});

elements.exportMarkdown.addEventListener('click', () => {
  if (!state.reportId) {
    setStatus('先扫一次，再导出');
    return;
  }
  void downloadText(`/reports/${state.reportId}/markdown`, `skill-inspector-${state.reportId}.md`, 'text/markdown');
});
elements.exportJson.addEventListener('click', () => {
  if (!state.reportId) {
    setStatus('先扫一次，再导出');
    return;
  }
  void downloadText(`/reports/${state.reportId}`, `skill-inspector-${state.reportId}.json`, 'application/json');
});

elements.historySearch.addEventListener('input', () => {
  state.historyQuery = elements.historySearch.value;
  changeHistoryFilter(true);
  saveView();
});
elements.historySource.addEventListener('change', () => {
  state.historySource = elements.historySource.value;
  changeHistoryFilter();
  saveView();
});
elements.historyFavorite.addEventListener('change', () => {
  state.historyFavoriteOnly = elements.historyFavorite.checked;
  changeHistoryFilter();
});
elements.historyFrom.addEventListener('change', onDateChange);
elements.historyTo.addEventListener('change', onDateChange);
elements.historyDateClear.addEventListener('click', clearDates);

elements.historySelectAll.addEventListener('change', () => {
  if (elements.historySelectAll.disabled) return;
  state.selection = elements.historySelectAll.checked ? new Set(state.matchedIds) : new Set();
  renderHistory();
});
elements.historySelectionClear.addEventListener('click', () => {
  state.selection.clear();
  renderHistory();
});
elements.historyBulkFavorite.addEventListener('click', () => {
  const ids = selectedHistoryIds();
  const allFavorite = ids.length > 0 && ids.every((id) => entryById(id)?.favorite === true);
  void setFavorites(ids, !allFavorite);
});
elements.historyBulkDelete.addEventListener('click', () => void deleteSelected());

elements.historyRetention.addEventListener('change', () => {
  askRetention(normalizeRetention(elements.historyRetention.value));
});
elements.historyPrev.addEventListener('click', () => {
  if (state.historyPage <= 1) return;
  state.historyConfirm = null;
  void loadHistory(state.historyPage - 1);
});
elements.historyNext.addEventListener('click', () => {
  state.historyConfirm = null;
  void loadHistory(state.historyPage + 1);
});

elements.historyClear.addEventListener('click', askClear);
elements.historyConfirmOk.addEventListener('click', () => void confirmHistoryAction());
elements.historyConfirmCancel.addEventListener('click', cancelHistoryConfirm);
elements.historyList.addEventListener('change', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || !target.classList.contains('history-check')) return;
  if (target.disabled || !state.matchedIds.has(target.dataset.id)) return;
  if (target.checked) state.selection.add(target.dataset.id);
  else state.selection.delete(target.dataset.id);
  renderHistory();
});
elements.historyList.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target.closest('button') : null;
  if (!(target instanceof HTMLButtonElement)) return;
  const id = target.dataset.id;
  if (target.classList.contains('history-open')) void openHistoryReport(id);
  else if (target.classList.contains('history-favorite')) {
    const entry = entryById(id);
    if (entry !== undefined) void setFavorites([id], entry.favorite !== true);
  } else if (target.classList.contains('history-delete')) void deleteSingle(id);
});

elements.statusAction.addEventListener('click', () => void undoLastDelete());
elements.handOff.addEventListener('click', () => void handToAgent());

async function loadRules() {
  try {
    const payload = await request('/rules');
    state.rules = payload.rules ?? [];
    state.levels = payload.levels ?? FALLBACK_LEVELS;
    renderFilters();
    renderOverview();
  } catch (error) {
    setStatus(error.message);
  }
}

function describeHost() {
  const bridge = window.miniapp;
  // One sentence at most, for the first capability that is missing.
  const note = !bridge
    ? '不在 MiniMax Code 里打开，不会随文件打开自动扫描'
    : !bridge.host?.composer?.append
      ? '这个宿主不能把文字加进聊天输入框，交给 Agent 不可用'
      : !bridge.files?.subscribe
        ? '这个宿主不支持文件打开事件，需要手动填路径'
        : '';
  elements.hostNote.textContent = note;
  elements.hostNote.title = note;
  if (!bridge) return;
  const files = bridge.files;
  if (files?.subscribe) {
    const subscription = files.subscribe(
      (event) => {
        for (const file of event.files ?? []) void scan(file.path);
      },
      { onError: (error) => setStatus(`接收文件打开事件失败（${error.code}）`) },
    );
    window.addEventListener('pagehide', () => subscription?.dispose(), { once: true });
  }
}

restoreView();
render();
describeHost();
void loadRules().then(loadHistory);
