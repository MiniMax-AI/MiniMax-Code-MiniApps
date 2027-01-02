(() => {
  'use strict';

  const ROW_H = 28;
  const ROW_H_IMG = 48;
  const VISIBLE_BUFFER = 20;
  const POLL_MS = 150;

  const LS_THEME = 'sfsf.theme';
  const LS_SHOW_IMAGE = 'sfsf.showImagePreview';
  const LS_TARGET_DIR = 'sfsf.targetDir';
  const LS_POLICY = 'sfsf.policy';
  const LS_UNDO_POLICY = 'sfsf.undoPolicy';
  const LS_EXPORT_DIR = 'sfsf.exportDir';
  const LS_EXPORT_FORMAT = 'sfsf.exportFormat';

  const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'ico']);
  const POLICY_HINTS = {
    rename: '→ a.txt 会变成 a (1).txt、a (2).txt …',
    skip: '→ 目标已有同名文件时跳过，源文件留在原处',
    overwrite: '→ 目标已有同名文件时直接覆盖（不可撤销）',
  };
  const UNDO_POLICY_HINTS = {
    skip: '→ 原位置已有同名文件时跳过该文件，文件留在移动后的位置；可换策略再次撤销',
    rename: '→ 原位置已有同名文件时还原为 a (1).txt 等新名称（不会覆盖原位置文件）',
    overwrite: '→ 原位置已有同名文件时直接覆盖（被覆盖的文件不可恢复，请谨慎）',
  };
  const SOURCE_LABELS = {
    config: '已保存配置',
    env: '环境变量',
    default: '默认安装位置',
    PATH: 'PATH',
  };
  const THEME_IDS = ['auto', 'light', 'dark', 'green', 'cream', 'blue', 'purple', 'pink'];
  const THEME_LABELS = {
    auto: '跟随系统',
    light: '白天模式',
    dark: '夜晚护眼',
    green: '豆沙绿',
    cream: '暖阳米',
    blue: '静海蓝',
    purple: '暮云紫',
    pink: '晨雾粉',
  };

  const SUN_SVG =
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1"/></svg>';
  const MOON_SVG =
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M13.2 10.1A5.6 5.6 0 0 1 5.9 2.8a5.6 5.6 0 1 0 7.3 7.3z"/></svg>';
  const PALETTE_SVG =
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8a6.2 6.2 0 1 0 0 12.4c1 0 1.6-.6 1.6-1.4 0-.4-.2-.8-.2-1.2 0-.8.6-1.4 1.5-1.4h1.2c1.2 0 2.1-.9 2.1-2.2A6.2 6.2 0 0 0 8 1.8z"/><circle cx="4.9" cy="8.2" r=".9" fill="currentColor" stroke="none"/><circle cx="6.4" cy="5.3" r=".9" fill="currentColor" stroke="none"/><circle cx="9.4" cy="4.6" r=".9" fill="currentColor" stroke="none"/></svg>';
  const CHECK_SMALL_SVG =
    '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 8.5l3 3 7-7"/></svg>';
  const CHECK_CIRCLE_SVG =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M5.2 8.2l1.9 1.9 3.7-3.8"/></svg>';
  const FOLDER_SVG =
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.8l1.5 1.5h4.7A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7z"/></svg>';
  const THUMB_FALLBACK_SVG =
    '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.5"/><path d="M2.6 11l3.2-3.2 2.2 2.2 2.4-2.4 3 3"/><circle cx="10.6" cy="5.6" r="1"/></svg>';
  const EMPTY_ICON_SVG =
    '<svg viewBox="0 0 48 48" width="44" height="44" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 8h9l7 7v22a3 3 0 0 1-3 3H20a3 3 0 0 1-3-3V11a3 3 0 0 1 3-3z"/><path d="M29 8v7h7"/><circle cx="24" cy="26" r="5"/><path d="M28 30l5 5"/></svg>';

  const $ = (id) => document.getElementById(id);

  const dom = {
    engineBadge: $('engineBadge'),
    engineBadgeText: $('engineBadgeText'),
    engineSettingsBtn: $('engineSettingsBtn'),

    scanForm: $('scanForm'),
    patternInput: $('patternInput'),
    startScanBtn: $('startScanBtn'),
    startScanLabel: $('startScanLabel'),
    stopScanBtn: $('stopScanBtn'),
    keywordInput: $('keywordInput'),
    keywordCount: $('keywordCount'),
    scanStatusMain: $('scanStatusMain'),
    scanStatusSide: $('scanStatusSide'),
    marqueeWrap: $('marqueeWrap'),

    saveProfileToggleBtn: $('saveProfileToggleBtn'),
    saveProfileForm: $('saveProfileForm'),
    profileNameInput: $('profileNameInput'),
    saveProfileSubmitBtn: $('saveProfileSubmitBtn'),
    saveProfileCancelBtn: $('saveProfileCancelBtn'),
    profileStatus: $('profileStatus'),
    profileList: $('profileList'),
    profileEmpty: $('profileEmpty'),
    historyDetails: $('historyDetails'),
    historySummary: $('historySummary'),
    historyList: $('historyList'),
    historyEmpty: $('historyEmpty'),
    clearHistoryBtn: $('clearHistoryBtn'),

    opsHistoryDetails: $('opsHistoryDetails'),
    opsHistorySummary: $('opsHistorySummary'),
    opsHistoryList: $('opsHistoryList'),
    opsHistoryEmpty: $('opsHistoryEmpty'),
    clearOpsHistoryBtn: $('clearOpsHistoryBtn'),

    refreshDrivesBtn: $('refreshDrivesBtn'),
    selectAllDrivesBtn: $('selectAllDrivesBtn'),
    selectNoDrivesBtn: $('selectNoDrivesBtn'),
    driveSelectedCount: $('driveSelectedCount'),
    driveList: $('driveList'),

    optionsDetails: $('optionsDetails'),
    includeHiddenChk: $('includeHiddenChk'),
    fetchSizeChk: $('fetchSizeChk'),
    imagePreviewChk: $('imagePreviewChk'),
    maxDepthInput: $('maxDepthInput'),
    maxResultsInput: $('maxResultsInput'),
    excludeInput: $('excludeInput'),
    excludeHint: $('excludeHint'),
    patternHint: $('patternHint'),

    advancedFilterDetails: $('advancedFilterDetails'),
    advancedFilterSummary: $('advancedFilterSummary'),
    advancedFilterHint: $('advancedFilterHint'),
    clearAdvancedFilterBtn: $('clearAdvancedFilterBtn'),
    minSizeInput: $('minSizeInput'),
    maxSizeInput: $('maxSizeInput'),
    mtimeAfterInput: $('mtimeAfterInput'),
    mtimeBeforeInput: $('mtimeBeforeInput'),
    extIncludeInput: $('extIncludeInput'),
    extExcludeInput: $('extExcludeInput'),
    pathIncludeInput: $('pathIncludeInput'),
    pathExcludeInput: $('pathExcludeInput'),

    showLogChk: $('showLogChk'),
    clearLogBtn: $('clearLogBtn'),
    logPanel: $('logPanel'),
    logTruncated: $('logTruncated'),
    logPre: $('logPre'),

    tableWrap: $('tableWrap'),
    tableScroll: $('tableScroll'),
    tableHeader: $('tableHeader'),
    rowsLayer: $('rowsLayer'),
    tableEmpty: $('tableEmpty'),
    engineSetup: $('engineSetup'),
    hoverPathBar: $('hoverPathBar'),

    themePicker: $('themePicker'),
    themeToggle: $('themeToggle'),
    themeIcon: $('themeIcon'),
    themeLabel: $('themeLabel'),
    themeMenu: $('themeMenu'),
    selectionSummary: $('selectionSummary'),
    selectAllBtn: $('selectAllBtn'),
    invertBtn: $('invertBtn'),
    clearSelBtn: $('clearSelBtn'),
    deleteBtn: $('deleteBtn'),
    moveBtn: $('moveBtn'),
    copyPathsBtn: $('copyPathsBtn'),
    exportBtn: $('exportBtn'),
    undoBtn: $('undoBtn'),

    deleteConfirmModal: $('deleteConfirmModal'),
    deleteConfirmCloseBtn: $('deleteConfirmCloseBtn'),
    deleteConfirmSummary: $('deleteConfirmSummary'),
    deletePreviewList: $('deletePreviewList'),
    deleteConfirmError: $('deleteConfirmError'),
    deleteCancelBtn: $('deleteCancelBtn'),
    deleteConfirmBtn: $('deleteConfirmBtn'),

    moveConfirmModal: $('moveConfirmModal'),
    moveConfirmCloseBtn: $('moveConfirmCloseBtn'),
    moveConfirmSummary: $('moveConfirmSummary'),
    moveTargetInput: $('moveTargetInput'),
    moveBrowseBtn: $('moveBrowseBtn'),
    movePolicyHint: $('movePolicyHint'),
    movePreviewList: $('movePreviewList'),
    moveConfirmError: $('moveConfirmError'),
    moveOpenFolderBtn: $('moveOpenFolderBtn'),
    moveCancelBtn: $('moveCancelBtn'),
    moveConfirmBtn: $('moveConfirmBtn'),

    pickerModal: $('pickerModal'),
    pickerCloseBtn: $('pickerCloseBtn'),
    pickerUpBtn: $('pickerUpBtn'),
    pickerRoots: $('pickerRoots'),
    pickerGoForm: $('pickerGoForm'),
    pickerPathInput: $('pickerPathInput'),
    pickerCurrent: $('pickerCurrent'),
    pickerError: $('pickerError'),
    pickerList: $('pickerList'),
    pickerHint: $('pickerHint'),
    pickerCancelBtn: $('pickerCancelBtn'),
    pickerChooseBtn: $('pickerChooseBtn'),

    engineModal: $('engineModal'),
    engineModalCloseBtn: $('engineModalCloseBtn'),
    modalEngineInfo: $('modalEngineInfo'),
    modalEngineError: $('modalEngineError'),
    modalEngineForm: $('modalEngineForm'),
    modalEnginePathInput: $('modalEnginePathInput'),
    modalEngineConnectBtn: $('modalEngineConnectBtn'),
    modalEngineRedetectBtn: $('modalEngineRedetectBtn'),
    modalEngineDefaultPath: $('modalEngineDefaultPath'),
    modalEngineCandidates: $('modalEngineCandidates'),

    moveProgressModal: $('moveProgressModal'),
    moveProgressTitle: $('moveProgressTitle'),
    moveProgressBar: $('moveProgressBar'),
    moveProgressFill: $('moveProgressFill'),
    moveProgressCount: $('moveProgressCount'),
    moveProgressCurrent: $('moveProgressCurrent'),
    moveProgressHint: $('moveProgressHint'),
    moveStopBtn: $('moveStopBtn'),

    undoConfirmModal: $('undoConfirmModal'),
    undoConfirmCloseBtn: $('undoConfirmCloseBtn'),
    undoConfirmSummary: $('undoConfirmSummary'),
    undoOverwriteWarning: $('undoOverwriteWarning'),
    undoPolicyHint: $('undoPolicyHint'),
    undoPreviewList: $('undoPreviewList'),
    undoConfirmError: $('undoConfirmError'),
    undoCancelBtn: $('undoCancelBtn'),
    undoConfirmBtn: $('undoConfirmBtn'),

    exportModal: $('exportModal'),
    exportCloseBtn: $('exportCloseBtn'),
    exportScopeSelectedLabel: $('exportScopeSelectedLabel'),
    exportScopeViewLabel: $('exportScopeViewLabel'),
    exportDirInput: $('exportDirInput'),
    exportBrowseBtn: $('exportBrowseBtn'),
    exportError: $('exportError'),
    exportResult: $('exportResult'),
    exportResultText: $('exportResultText'),
    exportOpenFolderBtn: $('exportOpenFolderBtn'),
    exportCancelBtn: $('exportCancelBtn'),
    exportConfirmBtn: $('exportConfirmBtn'),

    propsModal: $('propsModal'),
    propsCloseBtn: $('propsCloseBtn'),
    propsList: $('propsList'),
    propsCopyPathBtn: $('propsCopyPathBtn'),
    propsRevealBtn: $('propsRevealBtn'),

    previewModal: $('previewModal'),
    previewCloseIconBtn: $('previewCloseIconBtn'),
    previewCloseBtn: $('previewCloseBtn'),
    previewMeta: $('previewMeta'),
    previewBody: $('previewBody'),
    previewError: $('previewError'),
    previewPropsBtn: $('previewPropsBtn'),
    previewOpenBtn: $('previewOpenBtn'),

    toast: $('toast'),

    noticeModal: $('noticeModal'),
    noticeText: $('noticeText'),
    noticeOkBtn: $('noticeOkBtn'),

    contextMenu: $('contextMenu'),
    ctxPreviewBtn: $('ctxPreviewBtn'),
    ctxOpenBtn: $('ctxOpenBtn'),
    ctxOpenFolderBtn: $('ctxOpenFolderBtn'),
    ctxRevealBtn: $('ctxRevealBtn'),
    ctxCopyPathBtn: $('ctxCopyPathBtn'),
    ctxCopyNameBtn: $('ctxCopyNameBtn'),
    ctxCopySelectedBtn: $('ctxCopySelectedBtn'),
    ctxMoveBtn: $('ctxMoveBtn'),
    ctxDeleteBtn: $('ctxDeleteBtn'),
    ctxPropsBtn: $('ctxPropsBtn'),

    setupError: $('setupError'),
    setupForm: $('setupForm'),
    setupPathInput: $('setupPathInput'),
    setupConnectBtn: $('setupConnectBtn'),
    setupRedetectBtn: $('setupRedetectBtn'),
    setupDefaultPath: $('setupDefaultPath'),
    setupCandidates: $('setupCandidates'),
  };

  const ADVANCED_FILTER_FIELDS = [
    ['min_size_mb', dom.minSizeInput],
    ['max_size_mb', dom.maxSizeInput],
    ['mtime_after', dom.mtimeAfterInput],
    ['mtime_before', dom.mtimeBeforeInput],
    ['ext_include', dom.extIncludeInput],
    ['ext_exclude', dom.extExcludeInput],
    ['path_include', dom.pathIncludeInput],
    ['path_exclude', dom.pathExcludeInput],
  ];

  const state = {
    phase: 'loading',
    engine: null,
    status: null,

    pendingOptionKeys: new Set(),
    optionTimers: new Map(),

    drives: [],
    driveSel: new Set(),

    showImagePreview: readStorage(LS_SHOW_IMAGE) === '1',

    logExpanded: false,
    logLines: [],
    logSince: 0,
    logTruncated: false,
    logFetching: false,
    logFetchAgain: false,
    logEpoch: 0,

    rows: [],
    rowsStart: 0,
    rowsVersion: -1,
    rowsFetched: false,
    rowsFetchKey: '',
    rowsLoading: false,
    rowsSeq: 0,
    hoverPath: '',

    localNotice: null,
    noticeOpen: false,
    noticeReturnFocus: null,

    targetDir: readStorage(LS_TARGET_DIR) || '',
    policy: normalizePolicy(readStorage(LS_POLICY)),
    moveConfirmOpen: false,
    moveConfirmBusy: false,
    movePreview: null,
    movePreviewLoading: false,
    moveError: '',
    moveReturnFocus: null,
    moveProgressVisible: false,

    deleteConfirmOpen: false,
    deleteConfirmBusy: false,
    deletePreview: null,
    deletePreviewLoading: false,
    deletePreviewSeq: 0,
    deleteError: '',
    deleteReturnFocus: null,

    pickerOpen: false,
    pickerTarget: 'move',
    picker: { path: '', parent: null, roots: [], dirs: [], truncated: false },
    pickerLoading: false,
    pickerError: '',
    pickerSeq: 0,

    engineModalOpen: false,
    engineModalError: '',
    engineConnectError: '',
    engineConnecting: false,
    engineReturnFocus: null,
    engineCandidates: [],
    setupPathDirty: false,

    contextMenu: { open: false, path: '', name: '', row: null, x: 0, y: 0 },
    contextMenuPointerDown: false,
    contextMenuPointerDownAt: 0,

    searchState: { profiles: [], recent: [] },
    searchLoaded: false,
    searchLoading: false,
    profileFormOpen: false,
    profileStatus: '',
    copyBusy: false,

    undoConfirmOpen: false,
    undoConfirmBusy: false,
    undoPolicy: normalizeUndoPolicy(readStorage(LS_UNDO_POLICY)),
    undoPreview: null,
    undoPreviewLoading: false,
    undoPreviewSeq: 0,
    undoError: '',
    undoReturnFocus: null,

    exportOpen: false,
    exportBusy: false,
    exportError: '',
    exportResult: null,
    exportReturnFocus: null,
    exportScope: 'selected',
    exportFormat: normalizeExportFormat(readStorage(LS_EXPORT_FORMAT)),
    exportDir: readStorage(LS_EXPORT_DIR) || '',

    propsOpen: false,
    propsRow: null,
    propsReturnFocus: null,

    previewOpen: false,
    previewLoading: false,
    previewData: null,
    previewError: '',
    previewRow: null,
    previewReturnFocus: null,
    previewSeq: 0,

    toastTimer: null,

    actionInFlight: 0,
    mutationChain: Promise.resolve(),
    pollTimer: null,
    pollInFlight: false,
    statusFetchInFlight: false,
  };

  const themeMedia = window.matchMedia('(prefers-color-scheme: dark)');

  // ---------------------------------------------------------------- 工具函数

  function readStorage(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function writeStorage(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // 本地存储不可用时忽略
    }
  }

  function normalizePolicy(value) {
    return value === 'skip' || value === 'overwrite' || value === 'rename' ? value : 'rename';
  }

  function normalizeUndoPolicy(value) {
    return value === 'skip' || value === 'overwrite' || value === 'rename' ? value : 'skip';
  }

  function normalizeExportFormat(value) {
    return value === 'csv' || value === 'json' || value === 'txt' ? value : 'csv';
  }

  function parentDirOf(path) {
    const value = String(path || '').replace(/[\\/]+$/, '');
    const idx = Math.max(value.lastIndexOf('\\'), value.lastIndexOf('/'));
    if (idx < 0) return '';
    if (idx === 2 && /^[A-Za-z]:$/.test(value.slice(0, 2))) return `${value.slice(0, 2)}\\`;
    return value.slice(0, idx) || value.slice(0, idx + 1);
  }

  function formatHistoryTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function showToast(message) {
    if (!message) return;
    dom.toast.textContent = message;
    dom.toast.hidden = false;
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      state.toastTimer = null;
      dom.toast.hidden = true;
    }, 2400);
  }

  async function writeClipboard(text) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // 回退到选区复制
    }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.left = '-9999px';
      area.style.top = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(area);
      return ok;
    } catch {
      return false;
    }
  }

  async function copyText(text, successMessage) {
    if (!text) return;
    const ok = await writeClipboard(text);
    showToast(ok ? successMessage : '复制失败，请检查剪贴板权限');
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => {
      switch (ch) {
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

  function humanCount(value) {
    const n = Number(value) || 0;
    if (n < 10000) return String(n);
    if (n < 100000000) return `${(n / 10000).toFixed(1)} 万`;
    return `${(n / 100000000).toFixed(2)} 亿`;
  }

  function isImagePath(path) {
    const match = /\.([A-Za-z0-9]+)$/.exec(path || '');
    return Boolean(match && IMAGE_EXT.has(match[1].toLowerCase()));
  }

  function normalizePathKey(value) {
    return String(value || '')
      .trim()
      .replace(/^"(.*)"$/, '$1')
      .replace(/\//g, '\\')
      .toLowerCase();
  }

  function samePath(a, b) {
    return normalizePathKey(a) === normalizePathKey(b);
  }

  function currentRowH() {
    return state.showImagePreview ? ROW_H_IMG : ROW_H;
  }

  function isBusy(status = state.status) {
    return Boolean(
      status &&
        (status.scan?.running ||
          status.move?.running ||
          status.undo?.running ||
          status.delete?.running),
    );
  }

  // ---------------------------------------------------------------- 主题

  function savedTheme() {
    const value = readStorage(LS_THEME);
    return value && value !== 'auto' && THEME_IDS.includes(value) ? value : null;
  }

  function selectedTheme() {
    return savedTheme() || 'auto';
  }

  function effectiveTheme() {
    const saved = savedTheme();
    if (saved) return saved;
    return themeMedia.matches ? 'dark' : 'light';
  }

  function themeIconHtml(theme) {
    if (theme === 'dark') return MOON_SVG;
    if (theme === 'light') return SUN_SVG;
    return PALETTE_SVG;
  }

  function applyTheme() {
    const selected = selectedTheme();
    if (selected === 'auto') {
      delete document.documentElement.dataset.theme;
    } else {
      document.documentElement.dataset.theme = selected;
    }
    const effective = effectiveTheme();
    const effectiveLabel = THEME_LABELS[effective] || effective;
    const shownLabel = selected === 'auto' ? effectiveLabel : THEME_LABELS[selected] || effectiveLabel;
    dom.themeLabel.textContent = shownLabel;
    dom.themeIcon.innerHTML = themeIconHtml(effective);
    const hint = selected === 'auto' ? `跟随系统（当前${effectiveLabel}）` : shownLabel;
    dom.themeToggle.setAttribute('aria-label', `当前主题：${hint}，点击打开主题配色菜单`);
    dom.themeToggle.title = `主题配色：${hint}`;
    for (const item of dom.themeMenu.querySelectorAll('[data-theme-id]')) {
      item.setAttribute('aria-checked', item.dataset.themeId === selected ? 'true' : 'false');
    }
  }

  function openThemeMenu() {
    if (!dom.themeMenu.hidden) return;
    dom.themeMenu.hidden = false;
    dom.themeToggle.setAttribute('aria-expanded', 'true');
    const current =
      dom.themeMenu.querySelector('[data-theme-id][aria-checked="true"]') ||
      dom.themeMenu.querySelector('[data-theme-id]');
    if (current) current.focus({ preventScroll: true });
  }

  function closeThemeMenu(returnFocus = false) {
    if (dom.themeMenu.hidden) return;
    dom.themeMenu.hidden = true;
    dom.themeToggle.setAttribute('aria-expanded', 'false');
    if (returnFocus) dom.themeToggle.focus({ preventScroll: true });
  }

  function selectTheme(theme) {
    if (!THEME_IDS.includes(theme)) return;
    writeStorage(LS_THEME, theme);
    applyTheme();
    closeThemeMenu(true);
  }

  function onThemeMenuKeydown(event) {
    const items = Array.from(dom.themeMenu.querySelectorAll('[data-theme-id]'));
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      event.preventDefault();
      items[(index + 1 + items.length) % items.length].focus();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      event.preventDefault();
      items[(index - 1 + items.length) % items.length].focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0].focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1].focus();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      closeThemeMenu(true);
    }
  }

  // ---------------------------------------------------------------- API 与变更队列

  async function api(url, options = {}) {
    const init = { method: options.method || 'GET', cache: 'no-store', headers: {} };
    if (options.body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    let response;
    try {
      response = await fetch(url, init);
    } catch {
      const err = new Error('无法连接本地服务，请确认 Mini App 正在运行');
      err.status = 0;
      throw err;
    }
    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!response.ok) {
      const err = new Error((data && data.error) || `请求失败（${response.status}）`);
      err.status = response.status;
      throw err;
    }
    return data;
  }

  function handleActionError(err) {
    const message = (err && err.message) || '操作失败';
    state.localNotice = message;
    renderNoticeModal();
    if (err && (err.status === 503 || err.status === 0)) {
      void refreshStatusFromServer();
    }
  }

  function runMutation(task) {
    state.actionInFlight += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      state.actionInFlight = Math.max(0, state.actionInFlight - 1);
    };
    const run = state.mutationChain.then(async () => {
      try {
        await task();
      } catch (err) {
        handleActionError(err);
      } finally {
        release();
      }
    });
    state.mutationChain = run.catch(() => {});
    return run;
  }

  function clearPendingOptionTimers() {
    for (const timer of state.optionTimers.values()) clearTimeout(timer);
    state.optionTimers.clear();
    state.pendingOptionKeys.clear();
  }

  // ---------------------------------------------------------------- 状态应用

  function applyEnginePayload(payload) {
    if (!payload) return;
    const engine = payload.engine || null;
    const connected = Boolean(engine && engine.connected && payload.status);
    if (connected) {
      const wasConnected = state.phase === 'connected';
      state.phase = 'connected';
      state.engine = engine;
      state.engineConnectError = '';
      state.setupPathDirty = false;
      if (!wasConnected) {
        clearPendingOptionTimers();
        resetRowsState();
        resetLogState();
        state.localNotice = null;
        state.moveConfirmOpen = false;
        state.moveConfirmBusy = false;
        state.movePreview = null;
        state.moveError = '';
        state.deleteConfirmOpen = false;
        state.deleteConfirmBusy = false;
        state.deletePreview = null;
        state.deletePreviewLoading = false;
        state.deletePreviewSeq += 1;
        state.deleteError = '';
        state.pickerOpen = false;
        state.pickerSeq += 1;
        state.engineModalError = '';
        state.undoConfirmOpen = false;
        state.undoConfirmBusy = false;
        state.undoPreview = null;
        state.undoError = '';
        state.exportOpen = false;
        state.exportBusy = false;
        state.exportError = '';
        state.exportResult = null;
        state.propsOpen = false;
        state.propsRow = null;
        state.previewOpen = false;
        state.previewLoading = false;
        state.previewData = null;
        state.previewError = '';
        state.previewRow = null;
        state.previewSeq += 1;
        state.searchLoaded = false;
        state.profileFormOpen = false;
        state.profileStatus = '';
        closeContextMenu();
        void loadSearchState(false);
      }
      applyStatus(payload.status);
      if (state.logExpanded) void refreshLogs();
    } else {
      state.phase = 'disconnected';
      state.engine =
        engine || {
          connected: false,
          error: '引擎未连接',
          candidates: [],
          defaultInstallPath: '',
          defaultInstallDir: '',
          platform: '',
          arch: '',
          configuredPath: null,
        };
      if (state.status || state.rows.length) {
        clearPendingOptionTimers();
      }
      state.status = null;
      state.drives = [];
      state.driveSel = new Set();
      resetRowsState();
      state.moveConfirmOpen = false;
      state.moveConfirmBusy = false;
      state.movePreview = null;
      state.moveError = '';
      state.deleteConfirmOpen = false;
      state.deleteConfirmBusy = false;
      state.deletePreview = null;
      state.deletePreviewLoading = false;
      state.deletePreviewSeq += 1;
      state.deleteError = '';
      state.pickerOpen = false;
      state.pickerSeq += 1;
      state.engineModalError = '';
      state.undoConfirmOpen = false;
      state.undoConfirmBusy = false;
      state.undoPreview = null;
      state.undoError = '';
      state.exportOpen = false;
      state.exportBusy = false;
      state.exportError = '';
      state.exportResult = null;
      state.propsOpen = false;
      state.propsRow = null;
      state.previewOpen = false;
      state.previewLoading = false;
      state.previewData = null;
      state.previewError = '';
      state.previewRow = null;
      state.previewSeq += 1;
      state.profileFormOpen = false;
      state.localNotice = null;
      closeContextMenu();
      if (!state.setupPathDirty) {
        dom.setupPathInput.value = state.engine.configuredPath || '';
      }
      renderAll();
      schedulePoll();
    }
  }

  function resetRowsState() {
    state.rowsSeq += 1;
    state.rows = [];
    state.rowsStart = 0;
    state.rowsVersion = -1;
    state.rowsFetched = false;
    state.rowsFetchKey = '';
    state.rowsLoading = false;
    state.hoverPath = '';
  }

  function resetLogState() {
    state.logEpoch += 1;
    state.logLines = [];
    state.logSince = 0;
    state.logTruncated = false;
    dom.logPre.textContent = '';
    dom.logTruncated.hidden = true;
  }

  function applyStatus(status) {
    if (!status) return;
    const prevSelectionCount = state.status ? state.status.selection?.count || 0 : 0;
    state.status = status;
    state.drives = Array.isArray(status.drives) ? status.drives : [];
    if (!state.pendingOptionKeys.has('drives')) {
      state.driveSel = new Set(
        state.drives.filter((drive) => drive.selected).map((drive) => String(drive.letter)),
      );
    }

    let reloadPreview = false;
    let reloadDeletePreview = false;
    const newSelectionCount = status.selection?.count || 0;
    if (state.moveConfirmOpen) {
      if (status.move?.running || status.undo?.running || newSelectionCount === 0) {
        closeMoveConfirm();
      } else if (newSelectionCount !== prevSelectionCount) {
        reloadPreview = true;
      }
    }
    if (state.deleteConfirmOpen) {
      if (
        !state.deleteConfirmBusy &&
        (status.delete?.running ||
          status.move?.running ||
          status.undo?.running ||
          newSelectionCount === 0)
      ) {
        closeDeleteConfirm();
      } else if (newSelectionCount !== prevSelectionCount) {
        reloadDeletePreview = true;
      }
    }
    if (state.undoConfirmOpen && (status.undo?.running || !status.undo?.available)) {
      closeUndoConfirm();
    }

    syncOptionsFromStatus();
    renderAll();
    schedulePoll();
    syncRows();
    if (reloadPreview && state.moveConfirmOpen) void loadMovePreview();
    if (reloadDeletePreview && state.deleteConfirmOpen) void loadDeletePreview();
  }

  function syncOptionsFromStatus() {
    const opts = state.status?.options;
    if (!opts) return;
    const textFields = [
      ['pattern', dom.patternInput],
      ['keyword', dom.keywordInput],
      ['exclude', dom.excludeInput],
      ['max_depth', dom.maxDepthInput],
      ['max_results', dom.maxResultsInput],
    ];
    for (const [key, input] of ADVANCED_FILTER_FIELDS) textFields.push([key, input]);
    for (const [key, input] of textFields) {
      if (state.pendingOptionKeys.has(key)) continue;
      if (document.activeElement === input) continue;
      const value = opts[key] ?? '';
      if (input.value !== value) input.value = value;
    }
    const checkFields = [
      ['include_hidden', dom.includeHiddenChk],
      ['fetch_size', dom.fetchSizeChk],
    ];
    for (const [key, input] of checkFields) {
      if (state.pendingOptionKeys.has(key)) continue;
      const value = Boolean(opts[key]);
      if (input.checked !== value) input.checked = value;
    }
  }

  // ---------------------------------------------------------------- 整页渲染

  function renderAll() {
    renderPhase();
    renderHeaderBadge();
    renderToolbar();
    renderStatusArea();
    renderSearchProfiles();
    renderOpsHistory();
    renderDrives();
    renderOptions();
    renderTableHeader();
    renderTableLayout();
    renderRows();
    renderBottomBar();
    renderLogControls();
    if (state.phase === 'disconnected') renderEngineSetup();
    if (state.engineModalOpen) renderEngineModal();
    renderDeleteConfirm();
    renderMoveConfirm();
    renderUndoConfirm();
    renderExportModal();
    renderPreviewModal();
    renderPropsModal();
    renderMoveProgress();
    renderNoticeModal();
  }

  function renderPhase() {
    dom.engineSetup.hidden = state.phase !== 'disconnected';
    dom.tableWrap.hidden = state.phase === 'disconnected';
    if (state.phase !== 'connected') {
      dom.rowsLayer.innerHTML = '';
      dom.hoverPathBar.hidden = true;
    }
  }

  function renderHeaderBadge() {
    dom.engineBadge.classList.remove('status-pill--muted', 'status-pill--success', 'status-pill--danger');
    if (state.phase === 'loading') {
      dom.engineBadge.classList.add('status-pill--muted');
      dom.engineBadgeText.textContent = '正在连接引擎…';
      dom.engineBadge.title = '';
      dom.engineSettingsBtn.disabled = true;
    } else if (state.phase === 'connected') {
      dom.engineBadge.classList.add('status-pill--success');
      dom.engineBadgeText.textContent = `引擎已连接 · v${state.engine?.version || ''}`;
      dom.engineBadge.title = state.engine?.path || '';
      dom.engineSettingsBtn.disabled = false;
    } else {
      dom.engineBadge.classList.add('status-pill--danger');
      dom.engineBadgeText.textContent = '引擎未连接';
      dom.engineBadge.title = state.engine?.error || '';
      dom.engineSettingsBtn.disabled = false;
    }
  }

  function renderToolbar() {
    const connected = state.phase === 'connected';
    const running = Boolean(state.status?.scan?.running);
    dom.patternInput.disabled = !connected;
    dom.keywordInput.disabled = !connected;
    dom.startScanBtn.disabled = !connected || running;
    dom.startScanLabel.textContent = running ? '扫描中…' : '开始扫描';
    dom.stopScanBtn.disabled = !connected || !running;
    if (connected && state.status?.view) {
      dom.keywordCount.textContent = `${humanCount(state.status.view.total)} / ${humanCount(
        state.status.view.entries_total,
      )}`;
    } else {
      dom.keywordCount.textContent = '';
    }
  }

  function renderStatusArea() {
    const connected = state.phase === 'connected';
    const status = connected ? state.status : null;
    dom.marqueeWrap.hidden = true;

    if (!status) {
      if (state.phase === 'loading') {
        dom.scanStatusMain.textContent = '正在连接引擎…';
      } else if (state.phase === 'disconnected') {
        dom.scanStatusMain.textContent = '引擎未连接';
      } else {
        dom.scanStatusMain.textContent = '就绪';
      }
      dom.scanStatusSide.textContent = '';
      return;
    }

    const scan = status.scan || {};
    const del = status.delete || {};
    const mv = status.move || {};
    const un = status.undo || {};

    if (del.running) {
      dom.scanStatusMain.innerHTML = `<strong>正在把 ${escapeHtml(del.total)} 个文件删除到回收站…</strong>`;
    } else if (un.running) {
      dom.scanStatusMain.innerHTML = `<strong>正在撤销上一次移动…</strong>`;
    } else if (scan.running) {
      dom.marqueeWrap.hidden = false;
      dom.scanStatusMain.textContent = `${scan.status || '扫描中...'} · 扫描文件速度：平均 ${
        scan.avg_text || '-'
      } · 实时 ${scan.rate_text || '-'}`;
    } else if (scan.summary) {
      dom.scanStatusMain.innerHTML = `<span class="status-done-label">${CHECK_CIRCLE_SVG}完成</span><span class="status-summary-text" title="${escapeHtml(
        scan.summary,
      )}">${escapeHtml(scan.summary)}</span>`;
    } else {
      dom.scanStatusMain.textContent = scan.status || '就绪';
    }

    let side = '';
    if (un.running) {
      side = `正在撤销：${un.done || 0}/${un.total || 0}`;
    } else if (un.report) {
      side = `上次撤销：还原 ${un.report.moved} / 跳过 ${un.report.skipped} / 失败 ${un.report.failed}`;
    } else if (mv.running) {
      side = `正在移动：${mv.done || 0}/${mv.total || 0}`;
    } else if (mv.report) {
      side = `上次移动：成功 ${mv.report.moved} / 跳过 ${mv.report.skipped} / 失败 ${mv.report.failed}`;
    } else if (Array.isArray(scan.done_drives) && scan.done_drives.length) {
      side =
        '已完成盘：' +
        scan.done_drives
          .map((item) => String(item).replace(/\\+$/, ''))
          .sort()
          .join(' ');
    }
    dom.scanStatusSide.textContent = side;
  }

  // ---------------------------------------------------------------- 搜索方案与历史

  function normalizeSearchStatePayload(data) {
    if (!data || typeof data !== 'object') return { profiles: [], recent: [] };
    return {
      profiles: Array.isArray(data.profiles) ? data.profiles : [],
      recent: Array.isArray(data.recent) ? data.recent : [],
    };
  }

  async function loadSearchState(force = false) {
    if (state.searchLoading) return;
    if (state.searchLoaded && !force) return;
    state.searchLoading = true;
    try {
      const data = await api('/api/search-state');
      state.searchState = normalizeSearchStatePayload(data);
      state.searchLoaded = true;
    } catch {
      // 读取失败时保留现有内容
    } finally {
      state.searchLoading = false;
      renderSearchProfiles();
    }
  }

  function collectAdvancedOptions() {
    const out = {};
    for (const [key, input] of ADVANCED_FILTER_FIELDS) out[key] = input.value;
    return out;
  }

  function currentScanOptions() {
    return {
      pattern: dom.patternInput.value,
      keyword: dom.keywordInput.value,
      exclude: dom.excludeInput.value,
      include_hidden: dom.includeHiddenChk.checked,
      fetch_size: dom.fetchSizeChk.checked,
      max_depth: dom.maxDepthInput.value,
      max_results: dom.maxResultsInput.value,
      ...collectAdvancedOptions(),
      drives: [...state.driveSel],
    };
  }

  function applyOptionsToForm(options, label) {
    if (state.phase !== 'connected' || !options) return;
    const o = options;
    dom.patternInput.value = typeof o.pattern === 'string' ? o.pattern : '';
    dom.keywordInput.value = typeof o.keyword === 'string' ? o.keyword : '';
    dom.excludeInput.value = typeof o.exclude === 'string' ? o.exclude : '';
    dom.includeHiddenChk.checked = o.include_hidden !== false;
    dom.fetchSizeChk.checked = o.fetch_size !== false;
    dom.maxDepthInput.value = typeof o.max_depth === 'string' ? o.max_depth : '';
    dom.maxResultsInput.value = typeof o.max_results === 'string' ? o.max_results : '';
    for (const [key, input] of ADVANCED_FILTER_FIELDS) {
      input.value = typeof o[key] === 'string' ? o[key] : '';
    }
    const validLetters = new Set(state.drives.map((drive) => String(drive.letter)));
    const wanted = Array.isArray(o.drives) ? o.drives.map(String) : [];
    const filtered = wanted.filter((letter) => validLetters.has(letter));
    if (filtered.length) {
      state.driveSel = new Set(filtered);
    } else if (!wanted.length) {
      state.driveSel = new Set(validLetters);
    }
    renderDrives();
    const keys = [
      'pattern',
      'keyword',
      'exclude',
      'include_hidden',
      'fetch_size',
      'max_depth',
      'max_results',
      ...ADVANCED_FILTER_FIELDS.map(([key]) => key),
      'drives',
    ];
    for (const key of keys) state.pendingOptionKeys.add(key);
    runMutation(async () => {
      try {
        const status = await api('/api/options', { method: 'POST', body: currentScanOptions() });
        for (const key of keys) state.pendingOptionKeys.delete(key);
        applyStatus(status);
        showToast(label ? `已载入：${label}` : '已载入搜索条件');
      } catch (err) {
        for (const key of keys) state.pendingOptionKeys.delete(key);
        throw err;
      }
    });
  }

  function renderSearchProfiles() {
    const connected = state.phase === 'connected';
    dom.saveProfileToggleBtn.disabled = !connected || state.searchLoading;
    dom.saveProfileForm.hidden = !state.profileFormOpen;
    dom.profileNameInput.disabled = !connected || !state.profileFormOpen;
    dom.saveProfileSubmitBtn.disabled = !connected || !state.profileFormOpen;
    dom.saveProfileCancelBtn.disabled = !state.profileFormOpen;
    if (!state.profileFormOpen) dom.profileNameInput.value = '';

    const statusText = state.profileStatus || '';
    if (dom.profileStatus.textContent !== statusText) dom.profileStatus.textContent = statusText;
    dom.profileStatus.hidden = !statusText;

    const profiles = state.searchState.profiles || [];
    const recent = state.searchState.recent || [];
    dom.profileEmpty.hidden = profiles.length > 0;
    dom.historyEmpty.hidden = recent.length > 0;
    dom.historySummary.textContent = `最近搜索（${recent.length}）`;
    dom.clearHistoryBtn.disabled = !connected || recent.length === 0;

    const signature = `${connected ? 1 : 0}|${JSON.stringify(state.searchState)}`;
    if (dom.profileList.dataset.sig === signature) return;
    dom.profileList.dataset.sig = signature;

    const disabledAttr = connected ? '' : ' disabled';
    dom.profileList.innerHTML = profiles
      .map((profile) => {
        const o = profile.options || {};
        const driveCount = Array.isArray(o.drives) ? o.drives.length : 0;
        const metaBits = [o.pattern || '—', `${driveCount} 个盘`];
        if (o.keyword) metaBits.push(`关键词 ${o.keyword}`);
        const meta = metaBits.join(' · ');
        return `<li class="profile-item">
          <button class="profile-apply" type="button" data-profile-apply="${escapeHtml(profile.id)}" title="载入方案：${escapeHtml(meta)}"${disabledAttr}>
            <span class="profile-name">${escapeHtml(profile.name)}</span>
            <span class="profile-meta">${escapeHtml(meta)}</span>
          </button>
          <button class="profile-del icon-btn" type="button" data-profile-delete="${escapeHtml(profile.id)}" aria-label="删除方案 ${escapeHtml(profile.name)}" title="删除方案"${disabledAttr}>
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>
          </button>
        </li>`;
      })
      .join('');

    dom.historyList.innerHTML = recent
      .map((item, index) => {
        const o = item.options || {};
        const driveCount = Array.isArray(o.drives) ? o.drives.length : 0;
        const titleBits = [o.pattern || '—'];
        if (o.keyword) titleBits.push(`关键词 ${o.keyword}`);
        titleBits.push(`${driveCount} 个盘`);
        const time = formatHistoryTime(item.ts);
        return `<li class="profile-item">
          <button class="profile-apply" type="button" data-history-apply="${index}" title="载入这次搜索条件：${escapeHtml(titleBits.join(' · '))}"${disabledAttr}>
            <span class="profile-name">${escapeHtml(titleBits.join(' · '))}</span>
            <span class="profile-meta">${escapeHtml(time ? `${time} · 点击载入` : '点击载入')}</span>
          </button>
        </li>`;
      })
      .join('');
  }

  function renderOpsHistory() {
    const connected = state.phase === 'connected';
    const history = connected ? state.status?.history : null;
    const items = history && Array.isArray(history.items) ? history.items : [];
    const count = history && typeof history.count === 'number' ? history.count : items.length;
    dom.opsHistorySummary.textContent = `操作历史（${count}）`;
    dom.clearOpsHistoryBtn.disabled = !connected || count === 0;
    dom.opsHistoryEmpty.hidden = items.length > 0;

    const signature = connected ? JSON.stringify(items) : 'off';
    if (dom.opsHistoryList.dataset.sig === signature) return;
    dom.opsHistoryList.dataset.sig = signature;

    const kindLabels = { move: '移动', undo: '撤销', delete: '删除' };
    const statusLabels = { ok: '成功', partial: '部分完成', failed: '失败' };
    dom.opsHistoryList.innerHTML = items
      .map((item) => {
        const kind = String(item.kind || '');
        const status = String(item.status || 'ok');
        const kindLabel = kindLabels[kind] || kind || '操作';
        const statusLabel = statusLabels[status] || status;
        const logPath = item.log_path
          ? `<span class="ops-log mono" title="${escapeHtml(item.log_path)}">日志：${escapeHtml(
              item.log_path,
            )}</span>`
          : '';
        return `<li class="ops-history-item">
          <div class="ops-history-head">
            <span class="ops-kind ops-kind--${escapeHtml(kind)}">${escapeHtml(kindLabel)}</span>
            <span class="ops-status ops-status--${escapeHtml(status)}">${escapeHtml(statusLabel)}</span>
            <span class="ops-time">${escapeHtml(item.at || '')}</span>
          </div>
          <span class="ops-summary">${escapeHtml(item.summary || '')}</span>
          ${item.detail ? `<span class="ops-detail">${escapeHtml(item.detail)}</span>` : ''}
          ${logPath}
        </li>`;
      })
      .join('');
  }

  function setProfileFormOpen(open) {
    state.profileFormOpen = Boolean(open) && state.phase === 'connected';
    if (state.profileFormOpen) {
      state.profileStatus = '';
      dom.profileNameInput.value = (dom.patternInput.value || '').trim().slice(0, 60);
      renderSearchProfiles();
      setTimeout(() => {
        if (state.profileFormOpen) {
          dom.profileNameInput.focus();
          dom.profileNameInput.select();
        }
      }, 0);
    } else {
      renderSearchProfiles();
    }
  }

  async function submitSaveProfile() {
    if (state.phase !== 'connected') return;
    const name = dom.profileNameInput.value.trim();
    if (!name) {
      state.profileStatus = '请填写方案名称';
      renderSearchProfiles();
      dom.profileNameInput.focus();
      return;
    }
    try {
      const data = await api('/api/search-state/profiles', {
        method: 'POST',
        body: { name, options: currentScanOptions() },
      });
      state.searchState = normalizeSearchStatePayload(data);
      state.searchLoaded = true;
      state.profileFormOpen = false;
      state.profileStatus = `已保存方案「${name}」`;
      renderSearchProfiles();
      showToast(`已保存方案「${name}」`);
    } catch (err) {
      state.profileStatus = (err && err.message) || '保存方案失败';
      renderSearchProfiles();
    }
  }

  async function deleteSavedProfile(id) {
    if (state.phase !== 'connected') return;
    const target = state.searchState.profiles.find((item) => item.id === id);
    try {
      const data = await api('/api/search-state/profiles/delete', {
        method: 'POST',
        body: { id },
      });
      state.searchState = normalizeSearchStatePayload(data);
      state.profileStatus = target ? `已删除方案「${target.name}」` : '已删除方案';
      renderSearchProfiles();
      showToast(state.profileStatus);
    } catch (err) {
      state.profileStatus = (err && err.message) || '删除方案失败';
      renderSearchProfiles();
    }
  }

  async function clearRecentHistory() {
    if (state.phase !== 'connected') return;
    try {
      const data = await api('/api/search-state/recent/clear', { method: 'POST', body: {} });
      state.searchState = normalizeSearchStatePayload(data);
      state.profileStatus = '已清空搜索历史';
      renderSearchProfiles();
      showToast(state.profileStatus);
    } catch (err) {
      state.profileStatus = (err && err.message) || '清空历史失败';
      renderSearchProfiles();
    }
  }

  function renderDrives() {
    const connected = state.phase === 'connected';
    dom.refreshDrivesBtn.disabled = !connected;
    dom.selectAllDrivesBtn.disabled = !connected || state.drives.length === 0;
    dom.selectNoDrivesBtn.disabled = !connected || state.drives.length === 0;
    dom.driveSelectedCount.textContent = `已选 ${state.driveSel.size}`;

    const signature = connected
      ? state.drives.map((drive) => `${drive.letter}:${drive.done ? 1 : 0}`).join(',') || 'none'
      : `empty:${state.phase}`;

    if (dom.driveList.dataset.sig !== signature) {
      dom.driveList.dataset.sig = signature;
      if (!connected) {
        dom.driveList.innerHTML = '<li class="drive-empty">引擎未连接</li>';
      } else if (!state.drives.length) {
        dom.driveList.innerHTML = '<li class="drive-empty">未检测到硬盘</li>';
      } else {
        dom.driveList.innerHTML = state.drives
          .map((drive) => {
            const letter = escapeHtml(drive.letter);
            const checked = state.driveSel.has(String(drive.letter)) ? ' checked' : '';
            const done = drive.done
              ? `<span class="done-mark">${CHECK_SMALL_SVG}完成</span>`
              : '';
            return `<li class="drive-item"><label class="check-row"><input type="checkbox" data-drive="${letter}"${checked}><span class="drive-letter">${letter}:\\</span></label>${done}</li>`;
          })
          .join('');
      }
    }

    dom.driveList.querySelectorAll('input[data-drive]').forEach((checkbox) => {
      const letter = checkbox.dataset.drive;
      const shouldCheck = state.driveSel.has(letter);
      if (checkbox.checked !== shouldCheck) checkbox.checked = shouldCheck;
      checkbox.disabled = !connected;
    });
  }

  function renderOptions() {
    const connected = state.phase === 'connected';
    dom.includeHiddenChk.disabled = !connected;
    dom.fetchSizeChk.disabled = !connected;
    dom.maxDepthInput.disabled = !connected;
    dom.maxResultsInput.disabled = !connected;
    dom.excludeInput.disabled = !connected;
    dom.imagePreviewChk.checked = state.showImagePreview;
    for (const [, input] of ADVANCED_FILTER_FIELDS) input.disabled = !connected;

    const opts = connected ? state.status?.options : null;
    if (opts) {
      dom.excludeHint.textContent = `生效中：跳过 ${opts.exclude_count} 个目录（输入框内可左右滚动查看）`;
      dom.patternHint.textContent = `当前值 ${JSON.stringify(opts.pattern)} → 解析出 ${opts.pattern_count} 个模式`;
    } else {
      dom.excludeHint.textContent = '';
      dom.patternHint.textContent = '';
    }

    const activeCount = connected
      ? ADVANCED_FILTER_FIELDS.filter(([, input]) => input.value.trim() !== '').length
      : 0;
    dom.advancedFilterSummary.textContent = `高级筛选（${activeCount}）`;
    dom.clearAdvancedFilterBtn.disabled = !connected || activeCount === 0;
    const filterErrors = opts && Array.isArray(opts.filter_errors) ? opts.filter_errors : [];
    if (!connected) {
      dom.advancedFilterHint.textContent = '';
    } else if (filterErrors.length) {
      dom.advancedFilterHint.textContent = `筛选项有误（该项已忽略）：${filterErrors.join('；')}`;
    } else {
      dom.advancedFilterHint.textContent = '高级筛选在当前扫描结果中生效（不重新扫描）；大小筛选需要开启「读取文件大小」。';
    }
    dom.advancedFilterHint.classList.toggle('hint-text--warn', filterErrors.length > 0);

    dom.tableScroll.classList.toggle('has-thumbs', state.showImagePreview);
  }

  function renderLogControls() {
    dom.showLogChk.checked = state.logExpanded;
    dom.showLogChk.disabled = state.phase !== 'connected';
    dom.clearLogBtn.disabled = state.phase !== 'connected';
    dom.logPanel.hidden = !state.logExpanded;
    dom.logTruncated.hidden = !state.logTruncated;
  }

  function renderTableHeader() {
    const view = state.status?.view;
    const active = view?.sort_key || 'name';
    const asc = view ? Boolean(view.sort_asc) : true;
    const connected = state.phase === 'connected';
    dom.tableScroll.classList.toggle('has-thumbs', state.showImagePreview);
    dom.tableHeader.querySelectorAll('.th-cell').forEach((cell) => {
      const key = cell.dataset.sortCell;
      const isActive = key === active;
      if (isActive) {
        cell.setAttribute('aria-sort', asc ? 'ascending' : 'descending');
      } else {
        cell.removeAttribute('aria-sort');
      }
      const button = cell.querySelector('.th-btn');
      if (!button) return;
      button.disabled = !connected;
      const arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = isActive ? (asc ? '▲' : '▼') : '';
      button.title =
        key === 'elapsed'
          ? '点击按此列排序 · 耗时 = 扫描器访问该文件所花的时间（单位自动切换 ns / µs / ms）'
          : '点击按此列排序';
    });
  }

  function renderTableLayout() {
    const connected = state.phase === 'connected';
    const total = connected ? state.status?.view?.total || 0 : 0;
    const entriesTotal = connected ? state.status?.view?.entries_total || 0 : 0;
    const rowH = currentRowH();
    dom.rowsLayer.style.height = `${total * rowH}px`;
    dom.tableScroll.setAttribute('aria-rowcount', String(total + 1));

    if (state.phase === 'loading') {
      dom.tableEmpty.hidden = false;
      dom.tableEmpty.innerHTML =
        '<div class="spinner" aria-hidden="true"></div><p class="empty-title">正在连接本机引擎…</p><p class="empty-hint">正在探测可用的 sfsf-daemon 可执行文件。</p>';
      return;
    }
    if (state.phase === 'disconnected') {
      dom.tableEmpty.hidden = true;
      dom.tableEmpty.innerHTML = '';
      return;
    }
    if (total === 0) {
      dom.tableEmpty.hidden = false;
      if (entriesTotal === 0) {
        dom.tableEmpty.innerHTML = `<span class="empty-icon">${EMPTY_ICON_SVG}</span><p class="empty-title">还没有扫描结果</p><p class="empty-hint">在顶部填好通配符，点「开始扫描」即可并行搜索所有勾选的硬盘。</p>`;
      } else {
        dom.tableEmpty.innerHTML = `<span class="empty-icon">${EMPTY_ICON_SVG}</span><p class="empty-title">当前关键词下没有匹配结果</p><p class="empty-hint">调整顶部「关键词」即可重新筛选已扫描到的文件，无需重新扫盘。</p>`;
      }
    } else {
      dom.tableEmpty.hidden = true;
      dom.tableEmpty.innerHTML = '';
    }
  }

  function renderBottomBar() {
    const connected = state.phase === 'connected' && state.status;
    const status = connected ? state.status : null;
    const sel = status?.selection || { count: 0, bytes_known: false, bytes: null, bytes_text: null };
    const count = sel.count || 0;

    if (!connected) {
      dom.selectionSummary.textContent = '未选择';
    } else if (count === 0) {
      dom.selectionSummary.textContent = `共 ${humanCount(status.view?.entries_total || 0)} 个结果 · 未选择`;
    } else {
      const bytesText = sel.bytes_known ? sel.bytes_text || '0 B' : '大小未知';
      dom.selectionSummary.innerHTML = `<strong>已选 ${escapeHtml(humanCount(count))} 个文件（${escapeHtml(
        bytesText,
      )}）</strong>`;
    }

    const moveRunning = Boolean(status?.move?.running);
    const undoRunning = Boolean(status?.undo?.running);
    const deleteRunning = Boolean(status?.delete?.running);
    const scanRunning = Boolean(status?.scan?.running);
    const total = status?.view?.total || 0;
    const undoAvailable = Boolean(status?.undo?.available && (status.undo.count || 0) > 0);
    const busy = moveRunning || undoRunning || deleteRunning || scanRunning;

    dom.selectAllBtn.disabled = !connected || total === 0;
    dom.invertBtn.disabled = !connected || count === 0;
    dom.clearSelBtn.disabled = !connected || count === 0;
    dom.copyPathsBtn.disabled = !connected || count === 0 || state.copyBusy;
    dom.exportBtn.disabled = !connected || total === 0 || busy;
    dom.deleteBtn.disabled = !connected || count === 0 || deleteRunning || moveRunning || undoRunning;
    dom.deleteBtn.textContent = deleteRunning ? '删除中…' : '删除选中';
    dom.moveBtn.disabled = !connected || count === 0 || moveRunning || undoRunning || deleteRunning;
    dom.moveBtn.textContent = moveRunning ? '移动中…' : '移动到...';
    dom.undoBtn.disabled = !connected || !undoAvailable || busy;
    dom.undoBtn.textContent = undoRunning
      ? '撤销中…'
      : undoAvailable
        ? `撤销移动 (${status.undo.count})`
        : '撤销移动';
    dom.undoBtn.title = undoAvailable
      ? `把上一次成功移动的 ${status.undo.count} 个文件还原到原位置`
      : '把上一次成功移动的文件还原到原位置';
  }

  // ---------------------------------------------------------------- 虚拟列表

  function renderRows() {
    if (state.phase !== 'connected' || !state.status) {
      dom.rowsLayer.innerHTML = '';
      return;
    }
    const total = state.status.view.total;
    if (total === 0) {
      dom.rowsLayer.innerHTML = '';
      return;
    }
    const rowH = currentRowH();
    const fragment = document.createDocumentFragment();
    const rows = state.rows || [];
    const cursorId = state.status?.view?.cursor_id;
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const index = state.rowsStart + i;
      if (index >= total) break;
      const el = document.createElement('div');
      const isCursor = typeof cursorId === 'number' && row.id === cursorId;
      el.className = `table-row table-grid${row.selected ? ' is-selected' : ''}${isCursor ? ' is-cursor' : ''}`;
      el.setAttribute('role', 'row');
      el.setAttribute('aria-rowindex', String(index + 2));
      el.setAttribute('aria-selected', row.selected ? 'true' : 'false');
      el.dataset.id = String(row.id);
      el.dataset.index = String(index);
      el.dataset.path = row.path;
      el.style.height = `${rowH}px`;
      el.style.transform = `translateY(${index * rowH}px)`;
      el.innerHTML = buildRowHtml(row);
      fragment.appendChild(el);
    }
    dom.rowsLayer.replaceChildren(fragment);
  }

  function buildRowHtml(row) {
    const name = escapeHtml(row.name);
    const path = escapeHtml(row.path);
    const checked = row.selected ? ' checked' : '';
    const thumb = state.showImagePreview
      ? `<div class="cell cell-thumb" role="gridcell">${renderThumbHtml(row.path)}</div>`
      : '';
    return (
      `<div class="cell cell-check" role="gridcell"><input type="checkbox" data-row-check aria-label="选择 ${name}"${checked}></div>` +
      thumb +
      `<div class="cell cell-name" role="gridcell" title="${name}">${name}</div>` +
      `<div class="cell cell-size" role="gridcell">${escapeHtml(row.size_text)}</div>` +
      `<div class="cell cell-time" role="gridcell">${escapeHtml(row.time_text)}</div>` +
      `<div class="cell cell-path" role="gridcell" title="${path}">${path}</div>` +
      `<div class="cell cell-elapsed" role="gridcell">${escapeHtml(row.elapsed_text)}</div>`
    );
  }

  function renderThumbHtml(path) {
    if (!isImagePath(path)) return '';
    return `<span class="thumb-box"><img class="thumb-img" src="/api/thumb?path=${encodeURIComponent(
      path,
    )}" alt="" loading="lazy" decoding="async"></span>`;
  }

  function computeVisibleRange(total) {
    const headerH = dom.tableHeader.offsetHeight || 32;
    const rowH = currentRowH();
    const scrollTop = dom.tableScroll.scrollTop;
    const viewportH = Math.max(0, dom.tableScroll.clientHeight - headerH);
    const first = Math.max(0, Math.min(total, Math.floor(scrollTop / rowH)));
    let last = Math.ceil((scrollTop + viewportH) / rowH);
    last = Math.max(first, Math.min(total, last));
    return { first, last };
  }

  function syncRows(force = false) {
    if (state.phase !== 'connected' || !state.status) return;
    const total = state.status.view.total;
    if (total === 0) {
      if (state.rows.length) {
        state.rows = [];
        renderRows();
      }
      return;
    }
    const version = state.status.view.version;
    const { first, last } = computeVisibleRange(total);
    let start = Math.max(0, first - VISIBLE_BUFFER);
    let count = Math.min(400, Math.max(60, last - first + VISIBLE_BUFFER * 2));
    if (start + count > total) start = Math.max(0, total - count);

    const covered =
      state.rowsFetched &&
      state.rowsVersion === version &&
      state.rowsStart <= first &&
      state.rowsStart + state.rows.length >= last;
    if (!force && covered) return;

    const key = `${version}:${start}:${count}`;
    if (!force && state.rowsLoading && state.rowsFetchKey === key) return;

    state.rowsFetchKey = key;
    state.rowsLoading = true;
    const seq = ++state.rowsSeq;
    api(`/api/rows?start=${start}&count=${count}`)
      .then((data) => {
        if (seq !== state.rowsSeq) return;
        state.rowsLoading = false;
        state.rows = Array.isArray(data.rows) ? data.rows : [];
        state.rowsStart = data.start || 0;
        state.rowsVersion = data.version;
        state.rowsFetched = true;
        renderRows();
      })
      .catch((err) => {
        if (seq !== state.rowsSeq) return;
        state.rowsLoading = false;
        state.rowsFetchKey = '';
        if (err && (err.status === 503 || err.status === 0)) {
          void refreshStatusFromServer();
        }
      });
  }

  function setHoverPath(path) {
    const value = path || '';
    state.hoverPath = value;
    if (value && state.phase === 'connected') {
      dom.hoverPathBar.textContent = value;
      dom.hoverPathBar.title = value;
      dom.hoverPathBar.hidden = false;
    } else {
      dom.hoverPathBar.textContent = '';
      dom.hoverPathBar.title = '';
      dom.hoverPathBar.hidden = true;
    }
  }

  // ---------------------------------------------------------------- 日志

  async function refreshLogs() {
    if (state.phase !== 'connected') return;
    if (state.logFetching) {
      state.logFetchAgain = true;
      return;
    }
    state.logFetching = true;
    const epoch = state.logEpoch;
    try {
      const data = await api(`/api/logs?since=${state.logSince}`);
      if (epoch !== state.logEpoch) return;
      if (data.reset) {
        state.logLines = Array.isArray(data.lines) ? data.lines.slice() : [];
        dom.logPre.textContent = state.logLines.length ? `${state.logLines.join('\n')}\n` : '';
      } else if (Array.isArray(data.lines) && data.lines.length) {
        state.logLines.push(...data.lines);
        dom.logPre.append(document.createTextNode(`${data.lines.join('\n')}\n`));
      }
      state.logSince = data.version || 0;
      state.logTruncated = Boolean(data.truncated);
      dom.logTruncated.hidden = !state.logTruncated;
      if (state.logExpanded) {
        const pre = dom.logPre;
        const nearBottom = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40;
        if (nearBottom || data.reset) pre.scrollTop = pre.scrollHeight;
      }
    } catch {
      // 日志拉取失败不影响主流程，下一轮轮询重试
    } finally {
      state.logFetching = false;
      if (state.logFetchAgain) {
        state.logFetchAgain = false;
        void refreshLogs();
      }
    }
  }

  // ---------------------------------------------------------------- 提示弹窗

  function renderNoticeModal() {
    const text = state.localNotice || state.status?.notice || null;
    if (!text) {
      state.noticeOpen = false;
      if (!dom.noticeModal.hidden) {
        dom.noticeModal.hidden = true;
        const target = state.noticeReturnFocus;
        state.noticeReturnFocus = null;
        if (target && target.isConnected && typeof target.focus === 'function') {
          try {
            target.focus();
          } catch {
            // 忽略焦点恢复失败
          }
        }
      }
      return;
    }
    if (!state.noticeOpen) {
      state.noticeOpen = true;
      state.noticeReturnFocus = document.activeElement;
    }
    if (dom.noticeText.textContent !== text) dom.noticeText.textContent = text;
    dom.noticeModal.hidden = false;
    if (!dom.noticeModal.contains(document.activeElement)) {
      setTimeout(() => {
        if (!dom.noticeModal.hidden) dom.noticeOkBtn.focus();
      }, 0);
    }
  }

  function dismissNotice() {
    const hadServerNotice = Boolean(state.status?.notice);
    state.localNotice = null;
    if (state.status && state.status.notice) {
      state.status = { ...state.status, notice: null };
    }
    renderNoticeModal();
    if (hadServerNotice) {
      api('/api/notice/clear', { method: 'POST', body: {} })
        .then((status) => {
          if (state.phase === 'connected' && status && status.view) applyStatus(status);
        })
        .catch(() => {});
    }
  }

  // ---------------------------------------------------------------- 移动确认弹窗

  function renderMovePolicyHint() {
    dom.movePolicyHint.textContent = POLICY_HINTS[state.policy] || POLICY_HINTS.rename;
  }

  function updateMoveConfirmButtons() {
    const hasTarget = Boolean(state.targetDir.trim());
    dom.moveConfirmBtn.disabled =
      !hasTarget || state.moveConfirmBusy || Boolean(state.status?.move?.running);
    dom.moveConfirmBtn.textContent = state.moveConfirmBusy ? '正在启动…' : '确认移动';
    dom.moveOpenFolderBtn.disabled = !hasTarget || state.moveConfirmBusy;
  }

  function openMoveConfirm() {
    if (state.phase !== 'connected') return;
    const sel = state.status?.selection;
    if (!sel || (sel.count || 0) === 0) return;
    state.moveConfirmOpen = true;
    state.moveConfirmBusy = false;
    state.moveError = '';
    state.movePreview = null;
    state.movePreviewLoading = true;
    state.moveReturnFocus = document.activeElement;
    dom.moveTargetInput.value = state.targetDir;
    dom.moveConfirmModal.querySelectorAll('input[name="movePolicy"]').forEach((radio) => {
      radio.checked = radio.value === state.policy;
    });
    renderMovePolicyHint();
    renderMoveConfirm();
    renderMovePreview();
    setTimeout(() => {
      if (state.moveConfirmOpen) dom.moveTargetInput.focus();
    }, 0);
    void loadMovePreview();
  }

  function closeMoveConfirm() {
    if (!state.moveConfirmOpen) return;
    state.moveConfirmOpen = false;
    state.moveConfirmBusy = false;
    state.moveError = '';
    state.movePreview = null;
    state.movePreviewLoading = false;
    renderMoveConfirm();
    const target = state.moveReturnFocus;
    state.moveReturnFocus = null;
    if (target && target.isConnected && typeof target.focus === 'function') {
      try {
        target.focus();
      } catch {
        // 忽略焦点恢复失败
      }
    }
  }

  function renderMoveConfirm() {
    dom.moveConfirmModal.hidden = !state.moveConfirmOpen;
    if (!state.moveConfirmOpen) return;
    if (!dom.moveConfirmModal.contains(document.activeElement)) {
      // 由打开动作负责聚焦目标目录输入框
    }
    const sel = state.status?.selection;
    const count = sel?.count || 0;
    const bytes = sel ? (sel.bytes_known ? sel.bytes_text : '未知') : '-';
    dom.moveConfirmSummary.textContent = `将移动 ${count} 个文件，合计 ${bytes}`;
    dom.moveConfirmError.textContent = state.moveError || '';
    dom.moveConfirmError.hidden = !state.moveError;
    updateMoveConfirmButtons();
  }

  async function loadMovePreview() {
    state.movePreviewLoading = true;
    if (state.moveConfirmOpen) renderMovePreview();
    try {
      const data = await api('/api/selection/preview?limit=25');
      if (!state.moveConfirmOpen) return;
      state.movePreview = data;
      state.movePreviewLoading = false;
      renderMovePreview();
    } catch (err) {
      if (!state.moveConfirmOpen) return;
      state.movePreviewLoading = false;
      state.moveError = (err && err.message) || '加载预览失败';
      renderMovePreview();
      renderMoveConfirm();
    }
  }

  function renderMovePreview() {
    if (!state.moveConfirmOpen) return;
    if (state.movePreviewLoading) {
      dom.movePreviewList.innerHTML = '<li class="preview-empty">正在加载预览…</li>';
      return;
    }
    const preview = state.movePreview;
    if (!preview) {
      dom.movePreviewList.innerHTML = '<li class="preview-empty">暂无预览</li>';
      return;
    }
    const paths = Array.isArray(preview.paths) ? preview.paths : [];
    if (!paths.length) {
      dom.movePreviewList.innerHTML = '<li class="preview-empty">未选择文件</li>';
      return;
    }
    let html = paths.map((item) => `<li>${escapeHtml(item)}</li>`).join('');
    if (preview.more > 0) {
      html += `<li class="preview-more">... 其余 ${escapeHtml(preview.more)} 个未列出</li>`;
    }
    dom.movePreviewList.innerHTML = html;
  }

  async function confirmMove() {
    if (!state.moveConfirmOpen || state.moveConfirmBusy) return;
    const dst = state.targetDir.trim();
    if (!dst) {
      state.moveError = '请填写或选择目标目录';
      renderMoveConfirm();
      return;
    }
    state.moveConfirmBusy = true;
    state.moveError = '';
    renderMoveConfirm();
    try {
      const status = await api('/api/move/start', {
        method: 'POST',
        body: { dst_dir: dst, policy: state.policy },
      });
      state.moveConfirmBusy = false;
      state.moveConfirmOpen = false;
      state.movePreview = null;
      state.moveReturnFocus = null;
      applyStatus(status);
      void refreshLogs();
    } catch (err) {
      state.moveConfirmBusy = false;
      state.moveError = (err && err.message) || '移动启动失败';
      try {
        const cleared = await api('/api/notice/clear', { method: 'POST', body: {} });
        if (state.status) state.status = { ...state.status, notice: cleared?.notice ?? null };
      } catch {
        // 忽略清理提示失败
      }
      renderMoveConfirm();
    }
  }

  async function openFolder(path) {
    const target = String(path || '').trim();
    if (!target) return;
    try {
      await api('/api/open-folder', { method: 'POST', body: { path: target } });
    } catch (err) {
      state.moveError = (err && err.message) || '无法打开目标目录';
      renderMoveConfirm();
    }
  }

  // ---------------------------------------------------------------- 目录选择弹窗

  function openPicker(startPath, target = 'move') {
    state.pickerOpen = true;
    state.pickerTarget = target === 'export' ? 'export' : 'move';
    state.pickerError = '';
    state.pickerLoading = true;
    state.picker = { path: '', parent: null, roots: [], dirs: [], truncated: false };
    dom.pickerPathInput.value = '';
    dom.pickerModal.hidden = false;
    renderPicker();
    void loadPicker(startPath || '', { fallbackToRoot: true });
    setTimeout(() => {
      if (state.pickerOpen) dom.pickerList.focus();
    }, 0);
  }

  function closePicker() {
    if (!state.pickerOpen) return;
    const target = state.pickerTarget;
    state.pickerOpen = false;
    state.pickerSeq += 1;
    dom.pickerModal.hidden = true;
    if (target === 'export' && state.exportOpen && !state.exportBusy) {
      try {
        dom.exportBrowseBtn.focus();
      } catch {
        // 忽略聚焦失败
      }
    } else if (state.moveConfirmOpen) {
      try {
        dom.moveBrowseBtn.focus();
      } catch {
        // 忽略聚焦失败
      }
    }
  }

  async function loadPicker(path, options = {}) {
    const seq = ++state.pickerSeq;
    state.pickerLoading = true;
    state.pickerError = '';
    if (state.pickerOpen) renderPicker();
    try {
      const data = await api(`/api/fs/list?path=${encodeURIComponent(path || '')}`);
      if (seq !== state.pickerSeq || !state.pickerOpen) return;
      state.picker = data;
      state.pickerLoading = false;
      state.pickerError = '';
      dom.pickerPathInput.value = data.path || '';
      renderPicker();
    } catch (err) {
      if (seq !== state.pickerSeq || !state.pickerOpen) return;
      state.pickerLoading = false;
      if (options.fallbackToRoot && path) {
        await loadPicker('', { fallbackToRoot: false });
        return;
      }
      state.pickerError = (err && err.message) || '无法读取目录';
      renderPicker();
    }
  }

  function renderPicker() {
    dom.pickerModal.hidden = !state.pickerOpen;
    if (!state.pickerOpen) return;
    const data = state.picker;
    const loading = state.pickerLoading;

    const roots = Array.isArray(data.roots) ? data.roots : [];
    dom.pickerRoots.innerHTML = roots
      .map((root) => {
        const current = samePath(root, data.path) ? ' aria-current="true"' : '';
        return `<button class="root-btn" type="button" data-root="${escapeHtml(root)}"${current}>${escapeHtml(
          root,
        )}</button>`;
      })
      .join('');

    dom.pickerUpBtn.disabled = loading || !data.parent;
    dom.pickerUpBtn.dataset.parent = data.parent || '';

    if (loading && !data.path) {
      dom.pickerCurrent.textContent = '正在读取目录…';
    } else if (data.path) {
      dom.pickerCurrent.textContent = `当前目录：${data.path}`;
    } else {
      dom.pickerCurrent.textContent = '请选择磁盘，或在上方输入目录路径。';
    }

    dom.pickerError.textContent = state.pickerError || '';
    dom.pickerError.hidden = !state.pickerError;
    dom.pickerHint.textContent = data.truncated ? '目录过多，仅显示前 500 项' : '';

    if (loading) {
      dom.pickerList.innerHTML =
        '<div class="picker-empty"><div class="spinner" aria-hidden="true" style="margin:0 auto 8px"></div>正在读取目录…</div>';
    } else if (Array.isArray(data.dirs) && data.dirs.length) {
      dom.pickerList.innerHTML = data.dirs
        .map(
          (dir) =>
            `<button class="picker-item" type="button" data-dir="${escapeHtml(
              dir.path,
            )}" title="${escapeHtml(dir.path)}">${FOLDER_SVG}<span class="picker-item-name">${escapeHtml(
              dir.name,
            )}</span></button>`,
        )
        .join('');
    } else {
      dom.pickerList.innerHTML = '<div class="picker-empty">没有子目录</div>';
    }

    dom.pickerChooseBtn.disabled = loading || !data.path;
  }

  function choosePickerDirectory() {
    if (state.pickerLoading || !state.picker.path) return;
    if (state.pickerTarget === 'export') {
      state.exportDir = state.picker.path;
      writeStorage(LS_EXPORT_DIR, state.exportDir);
      dom.exportDirInput.value = state.exportDir;
      state.exportError = '';
      state.exportResult = null;
      renderExportModal();
      closePicker();
      if (state.exportOpen) {
        setTimeout(() => {
          if (state.exportOpen) dom.exportConfirmBtn.focus();
        }, 0);
      }
      return;
    }
    state.targetDir = state.picker.path;
    writeStorage(LS_TARGET_DIR, state.targetDir);
    dom.moveTargetInput.value = state.targetDir;
    state.moveError = '';
    updateMoveConfirmButtons();
    renderMoveConfirm();
    closePicker();
    if (state.moveConfirmOpen) {
      setTimeout(() => {
        if (state.moveConfirmOpen) dom.moveConfirmBtn.focus();
      }, 0);
    }
  }

  // ---------------------------------------------------------------- 引擎设置

  function engineCandidateHtml(candidates) {
    if (!candidates.length) {
      return '<li class="candidate-empty muted-text">未找到候选路径，请手动填写可执行文件路径。</li>';
    }
    return candidates
      .map((candidate, index) => {
        const source = SOURCE_LABELS[candidate.source] || candidate.source || '候选';
        const exists = Boolean(candidate.exists);
        const action = exists
          ? `<button class="btn btn-secondary btn-xs" type="button" data-candidate-index="${index}">连接</button>`
          : '';
        return `<li class="candidate-item"><span class="candidate-source">${escapeHtml(
          source,
        )}</span><span class="candidate-path">${escapeHtml(candidate.path)}</span><span class="candidate-state ${
          exists ? 'candidate-state--ok' : ''
        }">${exists ? '存在' : '未找到'}</span>${action}</li>`;
      })
      .join('');
  }

  function renderEngineControls() {
    const eng = state.engine || {};
    const baseError = state.phase === 'connected' ? '' : eng.error || '';
    const modalOpen = state.engineModalOpen;

    const setupError = state.engineConnectError || baseError;
    dom.setupError.textContent = setupError;
    dom.setupError.hidden = !setupError;
    dom.setupConnectBtn.disabled = state.engineConnecting;
    dom.setupConnectBtn.textContent = state.engineConnecting ? '正在连接…' : '连接引擎';
    dom.setupRedetectBtn.disabled = state.engineConnecting;

    const modalError = (modalOpen ? state.engineModalError : '') || baseError;
    dom.modalEngineError.textContent = modalError;
    dom.modalEngineError.hidden = !modalError;
    dom.modalEngineConnectBtn.disabled = state.engineConnecting;
    dom.modalEngineConnectBtn.textContent = state.engineConnecting
      ? '正在连接…'
      : state.phase === 'connected'
        ? '切换引擎'
        : '连接引擎';
    dom.modalEngineRedetectBtn.disabled = state.engineConnecting;
  }

  function renderEngineSetup() {
    if (state.phase !== 'disconnected') {
      dom.engineSetup.hidden = true;
      return;
    }
    dom.engineSetup.hidden = false;
    const eng = state.engine || {};
    dom.setupDefaultPath.textContent = eng.defaultInstallPath || '—';
    const candidates = Array.isArray(eng.candidates) ? eng.candidates : [];
    state.engineCandidates = candidates;
    dom.setupCandidates.innerHTML = engineCandidateHtml(candidates);
    renderEngineControls();
  }

  function renderEngineModal() {
    dom.engineModal.hidden = !state.engineModalOpen;
    if (!state.engineModalOpen) return;
    const eng = state.engine || {};
    if (state.phase === 'connected') {
      dom.modalEngineInfo.innerHTML = `已连接：<strong>v${escapeHtml(
        eng.version || '',
      )}</strong> · <code>${escapeHtml(eng.path || '')}</code>`;
    } else {
      const saved = eng.configuredPath
        ? ` · 已保存路径 <code>${escapeHtml(eng.configuredPath)}</code>`
        : '';
      dom.modalEngineInfo.innerHTML = `当前状态：<strong>未连接</strong>${saved}`;
    }
    dom.modalEngineDefaultPath.textContent = eng.defaultInstallPath || '—';
    const candidates = state.phase === 'connected' ? [] : Array.isArray(eng.candidates) ? eng.candidates : [];
    state.engineCandidates = candidates;
    if (candidates.length) {
      dom.modalEngineCandidates.innerHTML = engineCandidateHtml(candidates);
    } else {
      dom.modalEngineCandidates.innerHTML = `<li class="candidate-empty muted-text">${
        state.phase === 'connected'
          ? '已连接当前引擎。如需切换，填写新的可执行文件路径后点击「切换引擎」。'
          : '未找到候选路径，请手动填写可执行文件路径。'
      }</li>`;
    }
    renderEngineControls();
  }

  function openEngineModal() {
    if (state.phase === 'loading') return;
    state.engineModalOpen = true;
    state.engineModalError = '';
    state.engineReturnFocus = document.activeElement;
    const preferred =
      (state.phase === 'connected' ? state.engine?.path : state.engine?.configuredPath) || '';
    dom.modalEnginePathInput.value = preferred;
    renderEngineModal();
    setTimeout(() => {
      if (state.engineModalOpen) {
        dom.modalEnginePathInput.focus();
        dom.modalEnginePathInput.select();
      }
    }, 0);
  }

  function closeEngineModal(silent = false) {
    if (!state.engineModalOpen) return;
    state.engineModalOpen = false;
    state.engineModalError = '';
    dom.engineModal.hidden = true;
    const target = state.engineReturnFocus;
    state.engineReturnFocus = null;
    if (!silent && target && target.isConnected && typeof target.focus === 'function') {
      try {
        target.focus();
      } catch {
        // 忽略焦点恢复失败
      }
    }
  }

  function setEngineConnectError(message) {
    if (state.engineModalOpen) {
      state.engineModalError = message;
    } else {
      state.engineConnectError = message;
    }
    renderEngineControls();
  }

  async function connectEngine(rawPath) {
    const value = String(rawPath ?? '').trim();
    if (!value) {
      setEngineConnectError('请填写 sfsf-daemon 可执行文件路径');
      return;
    }
    if (state.engineConnecting) return;
    if (state.phase === 'connected' && samePath(value, state.engine?.path)) {
      setEngineConnectError('当前已连接该引擎，无需重复切换');
      return;
    }
    state.engineConnecting = true;
    state.engineConnectError = '';
    state.engineModalError = '';
    renderEngineControls();
    try {
      const payload = await api('/api/engine/config', { method: 'POST', body: { path: value } });
      state.engineConnecting = false;
      state.engineConnectError = '';
      state.engineModalError = '';
      state.phase = 'disconnected';
      state.status = null;
      state.setupPathDirty = false;
      closeEngineModal(true);
      applyEnginePayload(payload);
    } catch (err) {
      state.engineConnecting = false;
      setEngineConnectError((err && err.message) || '连接引擎失败');
    }
  }

  async function redetectEngine() {
    if (state.engineConnecting) return;
    state.engineConnecting = true;
    state.engineConnectError = '';
    state.engineModalError = '';
    renderEngineControls();
    try {
      const payload = await api('/api/engine/redetect', { method: 'POST', body: {} });
      state.engineConnecting = false;
      if (payload?.engine?.connected && state.engineModalOpen) closeEngineModal(true);
      applyEnginePayload(payload);
    } catch (err) {
      state.engineConnecting = false;
      setEngineConnectError((err && err.message) || '重新探测失败');
    }
  }

  // ---------------------------------------------------------------- 移动进度弹窗

  function renderMoveProgress() {
    const mv = state.status?.move;
    const un = state.status?.undo;
    const undoRunning = Boolean(state.phase === 'connected' && un && un.running);
    const moveRunning = Boolean(state.phase === 'connected' && mv && mv.running);
    const running = undoRunning || moveRunning;
    const wasVisible = state.moveProgressVisible;
    dom.moveProgressModal.hidden = !running;
    if (!running) {
      state.moveProgressVisible = false;
      if (wasVisible && state.phase === 'connected') {
        try {
          dom.tableScroll.focus({ preventScroll: true });
        } catch {
          // 忽略聚焦失败
        }
      }
      return;
    }
    state.moveProgressVisible = true;
    const source = undoRunning ? un : mv;
    dom.moveProgressTitle.textContent = undoRunning ? '正在撤销上一次移动' : '正在移动文件';
    dom.moveProgressHint.textContent = undoRunning
      ? '正在把文件还原到原位置；已还原的不会回滚，中途停止后剩余文件可再次撤销。'
      : '跨盘移动会先复制再删除源文件，请勿中途关机。';
    const total = source.total || 0;
    const done = source.done || 0;
    const fraction = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
    dom.moveProgressFill.style.width = `${fraction * 100}%`;
    dom.moveProgressBar.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
    dom.moveProgressCount.textContent = `${done}/${total} 已完成`;
    dom.moveProgressCurrent.textContent = source.current || '';
    dom.moveProgressCurrent.title = source.current || '';
  }

  // ---------------------------------------------------------------- 撤销确认弹窗

  function renderUndoPolicyHint() {
    dom.undoPolicyHint.textContent = UNDO_POLICY_HINTS[state.undoPolicy] || UNDO_POLICY_HINTS.skip;
  }

  function updateUndoButtons() {
    const available = Boolean(state.status?.undo?.available && (state.status?.undo?.count || 0) > 0);
    dom.undoConfirmBtn.disabled =
      state.undoConfirmBusy || Boolean(state.status?.undo?.running) || !available;
    dom.undoConfirmBtn.textContent = state.undoConfirmBusy ? '正在启动…' : '确认撤销';
  }

  function openUndoConfirm() {
    if (state.phase !== 'connected') return;
    const undo = state.status?.undo;
    if (!undo || !undo.available || (undo.count || 0) === 0) return;
    state.undoConfirmOpen = true;
    state.undoConfirmBusy = false;
    state.undoError = '';
    state.undoPreview = null;
    state.undoPreviewLoading = true;
    state.undoReturnFocus = document.activeElement;
    dom.undoConfirmModal.querySelectorAll('input[name="undoPolicy"]').forEach((radio) => {
      radio.checked = radio.value === state.undoPolicy;
    });
    renderUndoPolicyHint();
    renderUndoConfirm();
    setTimeout(() => {
      if (state.undoConfirmOpen) dom.undoConfirmBtn.focus();
    }, 0);
    void loadUndoPreview();
  }

  function closeUndoConfirm(silent = false) {
    if (!state.undoConfirmOpen) return;
    state.undoConfirmOpen = false;
    state.undoConfirmBusy = false;
    state.undoError = '';
    state.undoPreview = null;
    state.undoPreviewLoading = false;
    state.undoPreviewSeq += 1;
    dom.undoConfirmModal.hidden = true;
    const target = state.undoReturnFocus;
    state.undoReturnFocus = null;
    if (!silent && target && target.isConnected && typeof target.focus === 'function') {
      try {
        target.focus();
      } catch {
        // 忽略焦点恢复失败
      }
    }
  }

  async function loadUndoPreview() {
    const seq = ++state.undoPreviewSeq;
    state.undoPreviewLoading = true;
    if (state.undoConfirmOpen) renderUndoConfirm();
    try {
      const data = await api('/api/undo/preview?limit=20');
      if (seq !== state.undoPreviewSeq || !state.undoConfirmOpen) return;
      state.undoPreview = data;
    } catch (err) {
      if (seq !== state.undoPreviewSeq || !state.undoConfirmOpen) return;
      state.undoError = (err && err.message) || '加载待还原文件失败';
    } finally {
      if (seq === state.undoPreviewSeq && state.undoConfirmOpen) {
        state.undoPreviewLoading = false;
        renderUndoConfirm();
      }
    }
  }

  function renderUndoConfirm() {
    dom.undoConfirmModal.hidden = !state.undoConfirmOpen;
    if (!state.undoConfirmOpen) return;
    const undo = state.status?.undo || {};
    const count = undo.count || 0;
    const created = undo.created_at ? `（${undo.created_at} 移动）` : '';
    dom.undoConfirmSummary.textContent = `将把 ${count} 个文件还原到移动前的原位置${created}`;
    const overwritten = Math.max(
      Number(undo.overwritten) || 0,
      Number(state.undoPreview?.overwritten) || 0,
    );
    dom.undoOverwriteWarning.hidden = overwritten <= 0;
    renderUndoPolicyHint();
    dom.undoConfirmModal.querySelectorAll('input[name="undoPolicy"]').forEach((radio) => {
      radio.checked = radio.value === state.undoPolicy;
    });
    if (state.undoPreviewLoading) {
      dom.undoPreviewList.innerHTML = '<li class="preview-empty">正在加载待还原文件…</li>';
    } else if (!state.undoPreview) {
      dom.undoPreviewList.innerHTML = '<li class="preview-empty">暂无预览</li>';
    } else {
      const items = Array.isArray(state.undoPreview.items) ? state.undoPreview.items : [];
      if (!items.length) {
        dom.undoPreviewList.innerHTML = '<li class="preview-empty">没有待还原的文件</li>';
      } else {
        let html = items
          .map(
            (item) =>
              `<li><span class="undo-original">${escapeHtml(item.original)}</span><span class="undo-current">当前：${escapeHtml(
                item.current,
              )}</span></li>`,
          )
          .join('');
        if (state.undoPreview.more > 0) {
          html += `<li class="preview-more">... 其余 ${escapeHtml(state.undoPreview.more)} 个未列出</li>`;
        }
        dom.undoPreviewList.innerHTML = html;
      }
    }
    dom.undoConfirmError.textContent = state.undoError || '';
    dom.undoConfirmError.hidden = !state.undoError;
    updateUndoButtons();
  }

  async function confirmUndo() {
    if (!state.undoConfirmOpen || state.undoConfirmBusy) return;
    state.undoConfirmBusy = true;
    state.undoError = '';
    renderUndoConfirm();
    try {
      const status = await api('/api/undo/start', {
        method: 'POST',
        body: { policy: state.undoPolicy },
      });
      state.undoConfirmBusy = false;
      state.undoConfirmOpen = false;
      state.undoPreview = null;
      state.undoReturnFocus = null;
      dom.undoConfirmModal.hidden = true;
      applyStatus(status);
      void refreshLogs();
    } catch (err) {
      state.undoConfirmBusy = false;
      state.undoError = (err && err.message) || '撤销启动失败';
      try {
        const cleared = await api('/api/notice/clear', { method: 'POST', body: {} });
        if (state.status) state.status = { ...state.status, notice: cleared?.notice ?? null };
      } catch {
        // 忽略清理提示失败
      }
      renderUndoConfirm();
    }
  }

  // ---------------------------------------------------------------- 导出弹窗

  function openExportModal() {
    if (state.phase !== 'connected') return;
    const total = state.status?.view?.total || 0;
    const selCount = state.status?.selection?.count || 0;
    if (total === 0) {
      showToast('当前没有可导出的结果');
      return;
    }
    if (isBusy()) {
      showToast('正在执行其他操作，请稍候再导出');
      return;
    }
    state.exportOpen = true;
    state.exportBusy = false;
    state.exportError = '';
    state.exportResult = null;
    state.exportReturnFocus = document.activeElement;
    state.exportScope = selCount > 0 ? 'selected' : 'view';
    dom.exportDirInput.value = state.exportDir || '';
    renderExportModal();
    setTimeout(() => {
      if (state.exportOpen) dom.exportConfirmBtn.focus();
    }, 0);
    if (!state.exportDir.trim()) void loadDefaultExportDir();
  }

  async function loadDefaultExportDir() {
    try {
      const data = await api('/api/export/default-dir');
      if (!state.exportOpen || state.exportDir.trim()) return;
      const dir = typeof data?.path === 'string' ? data.path : '';
      if (!dir) return;
      state.exportDir = dir;
      dom.exportDirInput.value = dir;
      renderExportModal();
    } catch {
      // 无法获取默认目录时由用户手动选择
    }
  }

  function closeExportModal() {
    if (!state.exportOpen || state.exportBusy) return;
    state.exportOpen = false;
    state.exportError = '';
    state.exportResult = null;
    dom.exportModal.hidden = true;
    const target = state.exportReturnFocus;
    state.exportReturnFocus = null;
    if (target && target.isConnected && typeof target.focus === 'function') {
      try {
        target.focus();
      } catch {
        // 忽略焦点恢复失败
      }
    }
  }

  function renderExportModal() {
    dom.exportModal.hidden = !state.exportOpen;
    if (!state.exportOpen) return;
    const selCount = state.status?.selection?.count || 0;
    const viewTotal = state.status?.view?.total || 0;
    dom.exportScopeSelectedLabel.textContent = `选中文件（${humanCount(selCount)}）`;
    dom.exportScopeViewLabel.textContent = `当前结果（${humanCount(viewTotal)}）`;
    dom.exportModal.querySelectorAll('input[name="exportScope"]').forEach((radio) => {
      radio.checked = radio.value === state.exportScope;
      radio.disabled =
        state.exportBusy || (radio.value === 'selected' ? selCount === 0 : viewTotal === 0);
    });
    dom.exportModal.querySelectorAll('input[name="exportFormat"]').forEach((radio) => {
      radio.checked = radio.value === state.exportFormat;
      radio.disabled = state.exportBusy;
    });
    dom.exportDirInput.disabled = state.exportBusy;
    dom.exportBrowseBtn.disabled = state.exportBusy;
    dom.exportCloseBtn.disabled = state.exportBusy;
    dom.exportCancelBtn.disabled = state.exportBusy;
    dom.exportConfirmBtn.disabled =
      state.exportBusy ||
      !state.exportDir.trim() ||
      (state.exportScope === 'selected' ? selCount === 0 : viewTotal === 0);
    dom.exportConfirmBtn.textContent = state.exportBusy ? '正在导出…' : '开始导出';
    dom.exportError.textContent = state.exportError || '';
    dom.exportError.hidden = !state.exportError;
    const result = state.exportResult;
    dom.exportResult.hidden = !result;
    if (result) {
      dom.exportResultText.textContent = `已导出 ${result.count} 条（${result.bytes_text || ''}，${String(
        result.format || '',
      ).toUpperCase()}）到：\n${result.path || ''}`;
    }
  }

  async function confirmExport() {
    if (!state.exportOpen || state.exportBusy) return;
    const dir = state.exportDir.trim();
    if (!dir) {
      state.exportError = '请填写或选择导出目录';
      renderExportModal();
      return;
    }
    const selCount = state.status?.selection?.count || 0;
    const viewTotal = state.status?.view?.total || 0;
    if (state.exportScope === 'selected' && selCount === 0) {
      state.exportError = '当前没有选中的文件';
      renderExportModal();
      return;
    }
    if (state.exportScope === 'view' && viewTotal === 0) {
      state.exportError = '当前没有可导出的结果';
      renderExportModal();
      return;
    }
    state.exportBusy = true;
    state.exportError = '';
    state.exportResult = null;
    renderExportModal();
    try {
      const result = await api('/api/export', {
        method: 'POST',
        body: { format: state.exportFormat, scope: state.exportScope, dst_dir: dir },
      });
      state.exportBusy = false;
      state.exportResult = result;
      state.exportDir = result.dir || dir;
      writeStorage(LS_EXPORT_DIR, state.exportDir);
      renderExportModal();
      showToast(`已导出 ${result.count} 条到 ${state.exportDir}`);
      void refreshLogs();
    } catch (err) {
      state.exportBusy = false;
      state.exportError = (err && err.message) || '导出失败';
      renderExportModal();
    }
  }

  // ---------------------------------------------------------------- 文件属性弹窗

  function openPropsModal(row) {
    if (!row) return;
    state.propsOpen = true;
    state.propsRow = {
      name: row.name || '',
      path: row.path || '',
      size: row.size,
      size_text: row.size_text || '',
      mtime: row.mtime,
      time_text: row.time_text || '',
      elapsed_ns: row.elapsed_ns,
      elapsed_text: row.elapsed_text || '',
    };
    state.propsReturnFocus = document.activeElement;
    renderPropsModal();
    setTimeout(() => {
      if (state.propsOpen) dom.propsCloseBtn.focus();
    }, 0);
  }

  function closePropsModal() {
    if (!state.propsOpen) return;
    state.propsOpen = false;
    state.propsRow = null;
    dom.propsModal.hidden = true;
    const target = state.propsReturnFocus;
    state.propsReturnFocus = null;
    if (target && target.isConnected && typeof target.focus === 'function') {
      try {
        target.focus();
      } catch {
        // 忽略焦点恢复失败
      }
    }
  }

  function renderPropsModal() {
    dom.propsModal.hidden = !state.propsOpen;
    if (!state.propsOpen || !state.propsRow) return;
    const row = state.propsRow;
    let sizeText = row.size_text || '—';
    if (
      row.size !== null &&
      row.size !== undefined &&
      row.size > 0 &&
      row.size_text !== `${row.size} B`
    ) {
      sizeText += `（${row.size} 字节）`;
    }
    let elapsedText = row.elapsed_text || '—';
    if (
      row.elapsed_ns !== null &&
      row.elapsed_ns !== undefined &&
      row.elapsed_text !== `${row.elapsed_ns} ns`
    ) {
      elapsedText += `（${row.elapsed_ns} ns）`;
    }
    const rows = [
      ['文件名', row.name || '—'],
      ['完整路径', row.path || '—'],
      ['大小', sizeText],
      ['修改时间', row.time_text || '—'],
      ['扫描耗时', elapsedText],
    ];
    dom.propsList.innerHTML = rows
      .map(([key, value]) => `<dt>${escapeHtml(key)}</dt><dd>${escapeHtml(value)}</dd>`)
      .join('');
  }

  // ---------------------------------------------------------------- 文件预览弹窗

  function openPreviewModal(row) {
    if (state.phase !== 'connected' || !row || !row.path) return;
    state.previewOpen = true;
    state.previewLoading = true;
    state.previewData = null;
    state.previewError = '';
    state.previewRow = {
      name: row.name || '',
      path: row.path,
      size: row.size,
      size_text: row.size_text || '',
      mtime: row.mtime,
      time_text: row.time_text || '',
      elapsed_ns: row.elapsed_ns,
      elapsed_text: row.elapsed_text || '',
    };
    state.previewReturnFocus = document.activeElement;
    renderPreviewModal();
    setTimeout(() => {
      if (state.previewOpen) dom.previewCloseBtn.focus();
    }, 0);
    void loadPreview(row.path);
  }

  function closePreviewModal() {
    if (!state.previewOpen) return;
    state.previewOpen = false;
    state.previewLoading = false;
    state.previewData = null;
    state.previewError = '';
    state.previewRow = null;
    state.previewSeq += 1;
    dom.previewModal.hidden = true;
    const target = state.previewReturnFocus;
    state.previewReturnFocus = null;
    if (target && target.isConnected && typeof target.focus === 'function') {
      try {
        target.focus();
      } catch {
        // 忽略焦点恢复失败
      }
    }
  }

  async function loadPreview(path) {
    const seq = ++state.previewSeq;
    state.previewLoading = true;
    state.previewError = '';
    state.previewData = null;
    if (state.previewOpen) renderPreviewModal();
    try {
      const data = await api('/api/preview', { method: 'POST', body: { path } });
      if (seq !== state.previewSeq || !state.previewOpen) return;
      state.previewData = data;
      state.previewLoading = false;
      if (state.previewRow && data && typeof data === 'object') {
        state.previewRow.name = data.name || state.previewRow.name;
        state.previewRow.size_text = data.size_text || state.previewRow.size_text;
        state.previewRow.time_text = data.time_text || state.previewRow.time_text;
      }
      renderPreviewModal();
    } catch (err) {
      if (seq !== state.previewSeq || !state.previewOpen) return;
      state.previewLoading = false;
      state.previewError = (err && err.message) || '加载预览失败';
      renderPreviewModal();
    }
  }

  function renderPreviewModal() {
    dom.previewModal.hidden = !state.previewOpen;
    if (!state.previewOpen || !state.previewRow) return;
    const row = state.previewRow;
    const data = state.previewData;
    const metaBits = [row.path];
    if (data?.size_text || row.size_text) metaBits.push(data?.size_text || row.size_text);
    if (data?.time_text || row.time_text) metaBits.push(data?.time_text || row.time_text);
    dom.previewMeta.textContent = metaBits.join(' · ');
    dom.previewMeta.title = row.path;
    dom.previewError.textContent = state.previewError || '';
    dom.previewError.hidden = !state.previewError;
    dom.previewOpenBtn.disabled = !row.path;
    dom.previewPropsBtn.disabled = !row.path;

    let bodyKey = 'empty';
    if (state.previewLoading) bodyKey = 'loading';
    else if (data) {
      if (data.kind === 'text') {
        bodyKey = `text|${data.path || row.path}|${data.size ?? ''}|${data.truncated ? 1 : 0}|${
          data.encoding || ''
        }`;
      } else if (data.kind === 'image') {
        bodyKey = `image|${data.path || row.path}`;
      } else {
        bodyKey = `unsupported|${data.path || row.path}|${data.reason || ''}`;
      }
    }
    if (dom.previewBody.dataset.key === bodyKey) return;
    dom.previewBody.dataset.key = bodyKey;

    if (state.previewLoading) {
      dom.previewBody.innerHTML =
        '<div class="preview-loading"><div class="spinner" aria-hidden="true"></div>正在读取预览…</div>';
      return;
    }
    if (!data) {
      dom.previewBody.innerHTML = '<p class="preview-empty">暂无预览内容</p>';
      return;
    }
    if (data.kind === 'text') {
      const text = typeof data.text === 'string' ? data.text : '';
      let html = text
        ? `<pre class="preview-text" tabindex="0" aria-label="文件内容">${escapeHtml(text)}</pre>`
        : '<p class="preview-empty">文件内容为空</p>';
      if (data.truncated) {
        const limitKb = Math.max(1, Math.round((Number(data.max_bytes) || 65536) / 1024));
        html += `<p class="hint-text">文件较大，仅显示前 ${limitKb} KB 内容。</p>`;
      }
      if (data.encoding && data.encoding !== 'utf-8') {
        html += '<p class="hint-text">文件可能不是 UTF-8 编码，显示内容可能有乱码。</p>';
      }
      dom.previewBody.innerHTML = html;
      return;
    }
    if (data.kind === 'image') {
      dom.previewBody.innerHTML = `<div class="preview-image-wrap"><img class="preview-image" src="/api/thumb?path=${encodeURIComponent(
        data.path || row.path,
      )}" alt="${escapeHtml(data.name || row.name || '图片预览')}"></div>`;
      return;
    }
    const reason =
      typeof data.reason === 'string' && data.reason
        ? data.reason
        : '该文件类型暂不支持内联预览';
    dom.previewBody.innerHTML = `<div class="preview-unsupported">
      <p>${escapeHtml(reason)}</p>
      <p class="hint-text">可使用下方「用默认程序打开」或「文件属性」查看。</p>
    </div>`;
  }

  // ---------------------------------------------------------------- 复制与删除辅助

  async function copySelectedPaths() {
    if (state.phase !== 'connected') return;
    const count = state.status?.selection?.count || 0;
    if (!count) {
      showToast('没有选中的文件');
      return;
    }
    if (state.copyBusy) return;
    state.copyBusy = true;
    renderBottomBar();
    try {
      const data = await api('/api/selection/paths?limit=50000');
      const paths = Array.isArray(data.paths) ? data.paths : [];
      if (!paths.length) {
        showToast('没有选中的文件');
        return;
      }
      const ok = await writeClipboard(paths.join('\r\n'));
      if (!ok) {
        showToast('复制失败，请检查剪贴板权限');
        return;
      }
      if (data.total > paths.length) {
        showToast(`已复制前 ${paths.length} 个路径（共 ${data.total} 个，建议改用导出）`);
      } else {
        showToast(`已复制 ${paths.length} 个路径`);
      }
    } catch (err) {
      showToast((err && err.message) || '复制失败');
    } finally {
      state.copyBusy = false;
      renderBottomBar();
    }
  }

  // ---------------------------------------------------------------- 删除确认弹窗

  function updateDeleteButtons() {
    const count = state.status?.selection?.count || 0;
    const busy = Boolean(
      state.status?.delete?.running || state.status?.move?.running || state.status?.undo?.running,
    );
    dom.deleteConfirmBtn.disabled = state.deleteConfirmBusy || busy || count === 0;
    dom.deleteConfirmBtn.textContent = state.deleteConfirmBusy ? '正在启动…' : '确认删除';
    dom.deleteCancelBtn.disabled = state.deleteConfirmBusy;
    dom.deleteConfirmCloseBtn.disabled = state.deleteConfirmBusy;
  }

  function openDeleteConfirm() {
    if (state.phase !== 'connected') return;
    const st = state.status;
    const count = st?.selection?.count || 0;
    if (!count) return;
    if (st?.delete?.running || st?.move?.running || st?.undo?.running) return;
    state.deleteConfirmOpen = true;
    state.deleteConfirmBusy = false;
    state.deleteError = '';
    state.deletePreview = null;
    state.deletePreviewLoading = true;
    state.deleteReturnFocus = document.activeElement;
    renderDeleteConfirm();
    setTimeout(() => {
      if (state.deleteConfirmOpen) dom.deleteCancelBtn.focus();
    }, 0);
    void loadDeletePreview();
  }

  function closeDeleteConfirm(silent = false) {
    if (!state.deleteConfirmOpen) return;
    state.deleteConfirmOpen = false;
    state.deleteConfirmBusy = false;
    state.deleteError = '';
    state.deletePreview = null;
    state.deletePreviewLoading = false;
    state.deletePreviewSeq += 1;
    dom.deleteConfirmModal.hidden = true;
    const target = state.deleteReturnFocus;
    state.deleteReturnFocus = null;
    if (!silent && target && target.isConnected && typeof target.focus === 'function') {
      try {
        target.focus();
      } catch {
        // 忽略焦点恢复失败
      }
    }
  }

  async function loadDeletePreview() {
    const seq = ++state.deletePreviewSeq;
    state.deletePreviewLoading = true;
    if (state.deleteConfirmOpen) renderDeleteConfirm();
    try {
      const data = await api('/api/selection/preview?limit=25');
      if (seq !== state.deletePreviewSeq || !state.deleteConfirmOpen) return;
      state.deletePreview = data;
      state.deletePreviewLoading = false;
      renderDeleteConfirm();
    } catch (err) {
      if (seq !== state.deletePreviewSeq || !state.deleteConfirmOpen) return;
      state.deletePreviewLoading = false;
      state.deleteError = (err && err.message) || '加载预览失败';
      renderDeleteConfirm();
    }
  }

  function renderDeleteConfirm() {
    dom.deleteConfirmModal.hidden = !state.deleteConfirmOpen;
    if (!state.deleteConfirmOpen) return;
    const sel = state.status?.selection;
    const count = sel?.count || 0;
    const bytes = sel ? (sel.bytes_known ? sel.bytes_text : '未知') : '-';
    dom.deleteConfirmSummary.textContent = `将把 ${count} 个文件删除到回收站，合计 ${bytes}`;
    if (state.deletePreviewLoading) {
      dom.deletePreviewList.innerHTML = '<li class="preview-empty">正在加载预览…</li>';
    } else if (!state.deletePreview) {
      dom.deletePreviewList.innerHTML = '<li class="preview-empty">暂无预览</li>';
    } else {
      const paths = Array.isArray(state.deletePreview.paths) ? state.deletePreview.paths : [];
      if (!paths.length) {
        dom.deletePreviewList.innerHTML = '<li class="preview-empty">未选择文件</li>';
      } else {
        let html = paths.map((item) => `<li>${escapeHtml(item)}</li>`).join('');
        if (state.deletePreview.more > 0) {
          html += `<li class="preview-more">... 其余 ${escapeHtml(state.deletePreview.more)} 个未列出</li>`;
        }
        dom.deletePreviewList.innerHTML = html;
      }
    }
    dom.deleteConfirmError.textContent = state.deleteError || '';
    dom.deleteConfirmError.hidden = !state.deleteError;
    updateDeleteButtons();
  }

  async function confirmDelete() {
    if (!state.deleteConfirmOpen || state.deleteConfirmBusy) return;
    const count = state.status?.selection?.count || 0;
    if (!count) {
      state.deleteError = '当前没有选中的文件';
      renderDeleteConfirm();
      return;
    }
    state.deleteConfirmBusy = true;
    state.deleteError = '';
    renderDeleteConfirm();
    try {
      const status = await api('/api/delete', { method: 'POST', body: {} });
      state.deleteConfirmBusy = false;
      state.deleteConfirmOpen = false;
      state.deletePreview = null;
      state.deleteReturnFocus = null;
      dom.deleteConfirmModal.hidden = true;
      applyStatus(status);
      void refreshLogs();
    } catch (err) {
      state.deleteConfirmBusy = false;
      state.deleteError = (err && err.message) || '删除启动失败';
      try {
        const cleared = await api('/api/notice/clear', { method: 'POST', body: {} });
        if (state.status) state.status = { ...state.status, notice: cleared?.notice ?? null };
      } catch {
        // 忽略清理提示失败
      }
      renderDeleteConfirm();
    }
  }

  // ---------------------------------------------------------------- 右键菜单

  function updateContextMenuItems() {
    const context = state.contextMenu;
    const hasPath = Boolean(context.path);
    const selCount = state.status?.selection?.count || 0;
    const st = state.status;
    const busy = Boolean(
      st && (st.move?.running || st.undo?.running || st.delete?.running || st.scan?.running),
    );
    dom.ctxPreviewBtn.disabled = !context.row && !hasPath;
    dom.ctxOpenBtn.disabled = !hasPath;
    dom.ctxOpenFolderBtn.disabled = !hasPath;
    dom.ctxRevealBtn.disabled = !hasPath;
    dom.ctxCopyPathBtn.disabled = !hasPath;
    dom.ctxCopyNameBtn.disabled = !hasPath;
    dom.ctxCopySelectedBtn.disabled = selCount === 0 || state.copyBusy;
    dom.ctxCopySelectedBtn.textContent = selCount
      ? `复制选中路径列表（${selCount}）`
      : '复制选中路径列表';
    dom.ctxMoveBtn.disabled = selCount === 0 || busy;
    dom.ctxDeleteBtn.disabled = selCount === 0 || busy;
    dom.ctxPropsBtn.disabled = !context.row && !hasPath;
  }

  function openContextMenu(x, y, row) {
    state.contextMenuPointerDown = false;
    state.contextMenuPointerDownAt = 0;
    state.contextMenu = {
      open: true,
      path: (row && row.path) || '',
      name: (row && row.name) || '',
      row: row || null,
      x,
      y,
    };
    dom.contextMenu.hidden = false;
    updateContextMenuItems();
    dom.contextMenu.style.left = '0px';
    dom.contextMenu.style.top = '0px';
    const rect = dom.contextMenu.getBoundingClientRect();
    const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
    const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
    dom.contextMenu.style.left = `${left}px`;
    dom.contextMenu.style.top = `${top}px`;
    const first = dom.contextMenu.querySelector('.menu-item:not(:disabled)');
    try {
      (first || dom.contextMenu).focus();
    } catch {
      // 忽略聚焦失败
    }
  }

  function closeContextMenu() {
    if (!state.contextMenu.open) return;
    state.contextMenuPointerDown = false;
    state.contextMenuPointerDownAt = 0;
    state.contextMenu = { open: false, path: '', name: '', row: null, x: 0, y: 0 };
    dom.contextMenu.hidden = true;
  }

  function onContextMenuKeydown(event) {
    if (!state.contextMenu.open) return;
    const list = Array.from(dom.contextMenu.querySelectorAll('.menu-item:not(:disabled)'));
    if (!list.length) return;
    const idx = list.indexOf(document.activeElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      let next = idx;
      if (event.key === 'ArrowDown') next = idx < 0 ? 0 : (idx + 1) % list.length;
      else if (event.key === 'ArrowUp') next = idx <= 0 ? list.length - 1 : idx - 1;
      else if (event.key === 'Home') next = 0;
      else next = list.length - 1;
      list[next].focus();
    } else if (event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      closeContextMenu();
      dom.tableScroll.focus({ preventScroll: true });
    }
  }

  async function revealFile(path) {
    if (!path) return;
    try {
      await api('/api/reveal', { method: 'POST', body: { path } });
    } catch (err) {
      handleActionError(err);
    }
  }

  async function openFile(path) {
    if (!path) return;
    try {
      await api('/api/open-file', { method: 'POST', body: { path } });
    } catch (err) {
      handleActionError(err);
    }
  }

  async function openFolderSafe(path) {
    const target = String(path || '').trim();
    if (!target) return;
    try {
      await api('/api/open-folder', { method: 'POST', body: { path: target } });
    } catch (err) {
      handleActionError(err);
    }
  }

  // ---------------------------------------------------------------- 键盘光标导航

  function isTableSurfaceActive() {
    const active = document.activeElement;
    if (!active || active === document.body) return true;
    if (active === dom.tableScroll || dom.tableScroll.contains(active)) return true;
    if (dom.rowsLayer.contains(active)) return true;
    return false;
  }

  function scrollRowIntoView(index) {
    if (!Number.isFinite(index) || index < 0) return;
    const rowH = currentRowH();
    const headerH = dom.tableHeader.offsetHeight || 32;
    const viewTop = dom.tableScroll.scrollTop;
    const viewH = Math.max(0, dom.tableScroll.clientHeight - headerH);
    const rowTop = index * rowH;
    const rowBottom = rowTop + rowH;
    let next = viewTop;
    if (rowTop < viewTop) next = rowTop;
    else if (rowBottom > viewTop + viewH) next = rowBottom - viewH;
    if (next !== viewTop) dom.tableScroll.scrollTop = Math.max(0, next);
    if (state.phase === 'connected') syncRows();
  }

  function selectStep(delta, extend) {
    if (state.phase !== 'connected') return;
    runMutation(async () => {
      const status = await api('/api/selection/step', { method: 'POST', body: { delta, extend } });
      applyStatus(status);
      const index = status?.view?.cursor_index;
      if (typeof index === 'number') scrollRowIntoView(index);
    });
  }

  function cursorRow() {
    const cursorId = state.status?.view?.cursor_id;
    if (typeof cursorId === 'number') {
      const hit = state.rows.find((row) => row.id === cursorId);
      if (hit) return hit;
    }
    const selected = state.rows.filter((row) => row.selected);
    return selected.length === 1 ? selected[0] : null;
  }

  // ---------------------------------------------------------------- 选择与排序操作

  function selectAllVisible() {
    if (state.phase !== 'connected') return;
    runMutation(async () => {
      const status = await api('/api/selection/select-all', { method: 'POST', body: {} });
      applyStatus(status);
    });
  }

  function queueOption(buildFields, keys, delayMs) {
    for (const key of keys) state.pendingOptionKeys.add(key);
    const timerKey = keys.join('|');
    const existing = state.optionTimers.get(timerKey);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      state.optionTimers.delete(timerKey);
      runMutation(async () => {
        try {
          const fields = buildFields();
          const status = await api('/api/options', { method: 'POST', body: fields });
          for (const key of keys) state.pendingOptionKeys.delete(key);
          applyStatus(status);
        } catch (err) {
          for (const key of keys) state.pendingOptionKeys.delete(key);
          throw err;
        }
      });
    }, delayMs);
    state.optionTimers.set(timerKey, timer);
  }

  // ---------------------------------------------------------------- 轮询与状态刷新

  function schedulePoll() {
    if (state.pollTimer) {
      clearTimeout(state.pollTimer);
      state.pollTimer = null;
    }
    if (state.phase !== 'connected' || !isBusy()) return;
    state.pollTimer = setTimeout(() => {
      state.pollTimer = null;
      void pollTick();
    }, POLL_MS);
  }

  async function pollTick() {
    if (state.pollInFlight) {
      schedulePoll();
      return;
    }
    if (state.actionInFlight > 0) {
      schedulePoll();
      return;
    }
    state.pollInFlight = true;
    const wasBusy = isBusy();
    try {
      const payload = await api('/api/status');
      applyEnginePayload(payload);
      if (state.phase === 'connected' && (state.logExpanded || wasBusy)) {
        await refreshLogs();
      }
    } catch {
      // 保留当前界面，下一轮轮询重试
    } finally {
      state.pollInFlight = false;
      schedulePoll();
    }
  }

  async function refreshStatusFromServer() {
    if (state.statusFetchInFlight) return;
    state.statusFetchInFlight = true;
    try {
      const payload = await api('/api/status');
      applyEnginePayload(payload);
    } catch (err) {
      if (state.phase !== 'connected') {
        applyEnginePayload({
          engine: {
            connected: false,
            error: (err && err.message) || '无法连接本地服务',
            candidates: [],
            defaultInstallPath: '',
            defaultInstallDir: '',
            platform: '',
            arch: '',
            configuredPath: null,
          },
          status: null,
        });
      }
    } finally {
      state.statusFetchInFlight = false;
      schedulePoll();
    }
  }

  // ---------------------------------------------------------------- 键盘与焦点

  function anyModalOpen() {
    return (
      !dom.noticeModal.hidden ||
      state.pickerOpen ||
      state.deleteConfirmOpen ||
      state.moveConfirmOpen ||
      state.undoConfirmOpen ||
      state.exportOpen ||
      state.previewOpen ||
      state.propsOpen ||
      state.engineModalOpen ||
      !dom.moveProgressModal.hidden
    );
  }

  function topModalContainer() {
    if (!dom.noticeModal.hidden) return dom.noticeModal.querySelector('.modal');
    if (state.pickerOpen) return dom.pickerModal.querySelector('.modal');
    if (state.deleteConfirmOpen) return dom.deleteConfirmModal.querySelector('.modal');
    if (state.moveConfirmOpen) return dom.moveConfirmModal.querySelector('.modal');
    if (state.undoConfirmOpen) return dom.undoConfirmModal.querySelector('.modal');
    if (state.exportOpen) return dom.exportModal.querySelector('.modal');
    if (state.previewOpen) return dom.previewModal.querySelector('.modal');
    if (state.propsOpen) return dom.propsModal.querySelector('.modal');
    if (state.engineModalOpen) return dom.engineModal.querySelector('.modal');
    if (!dom.moveProgressModal.hidden) return dom.moveProgressModal.querySelector('.modal');
    return null;
  }

  function trapFocus(event, container) {
    const focusable = Array.from(
      container.querySelectorAll(
        'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"]), a[href]',
      ),
    ).filter((node) => node.offsetParent !== null || node === document.activeElement);
    if (!focusable.length) {
      event.preventDefault();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (!container.contains(active)) {
      event.preventDefault();
      first.focus();
      return;
    }
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function isEditableTarget(target) {
    return Boolean(
      target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable),
    );
  }

  function onDocumentKeydown(event) {
    if (event.key === 'Escape') {
      if (!dom.noticeModal.hidden) {
        event.preventDefault();
        dismissNotice();
        return;
      }
      if (state.contextMenu.open) {
        event.preventDefault();
        closeContextMenu();
        try {
          dom.tableScroll.focus({ preventScroll: true });
        } catch {
          // 忽略聚焦失败
        }
        return;
      }
      if (!dom.themeMenu.hidden) {
        event.preventDefault();
        closeThemeMenu(true);
        return;
      }
      if (state.pickerOpen) {
        event.preventDefault();
        closePicker();
        return;
      }
      if (state.propsOpen) {
        event.preventDefault();
        closePropsModal();
        return;
      }
      if (state.previewOpen) {
        event.preventDefault();
        closePreviewModal();
        return;
      }
      if (state.exportOpen) {
        event.preventDefault();
        closeExportModal();
        return;
      }
      if (state.undoConfirmOpen) {
        event.preventDefault();
        closeUndoConfirm();
        return;
      }
      if (state.deleteConfirmOpen) {
        event.preventDefault();
        closeDeleteConfirm();
        return;
      }
      if (state.moveConfirmOpen) {
        event.preventDefault();
        closeMoveConfirm();
        return;
      }
      if (state.engineModalOpen) {
        event.preventDefault();
        closeEngineModal();
      }
      return;
    }
    if (event.key === 'Tab') {
      const container = topModalContainer();
      if (container) trapFocus(event, container);
      return;
    }
    if (state.contextMenu.open) return;
    if (!dom.themeMenu.hidden) return;
    if (anyModalOpen()) return;
    const target = event.target;
    if (isEditableTarget(target)) return;
    if (state.phase !== 'connected' || !state.status) return;

    const ctrl = event.ctrlKey || event.metaKey;
    const key = event.key;

    if (ctrl && !event.altKey && (key === 'a' || key === 'A')) {
      event.preventDefault();
      selectAllVisible();
      return;
    }
    if (ctrl && !event.altKey && (key === 'c' || key === 'C')) {
      const count = state.status?.selection?.count || 0;
      if (count > 0) {
        event.preventDefault();
        void copySelectedPaths();
      }
      return;
    }
    if (
      key === 'ArrowDown' ||
      key === 'ArrowUp' ||
      key === 'PageDown' ||
      key === 'PageUp' ||
      key === 'Home' ||
      key === 'End'
    ) {
      if (!isTableSurfaceActive() || event.altKey) return;
      let delta = 0;
      if (key === 'ArrowDown') delta = 1;
      else if (key === 'ArrowUp') delta = -1;
      else if (key === 'PageDown') delta = 15;
      else if (key === 'PageUp') delta = -15;
      else if (key === 'Home') delta = -1000000000;
      else delta = 1000000000;
      event.preventDefault();
      selectStep(delta, event.shiftKey);
      return;
    }
    if (key === ' ' || event.code === 'Space') {
      if (!isTableSurfaceActive()) return;
      if (target && target.closest && target.closest('button, a, input, textarea, select')) return;
      event.preventDefault();
      const cursorId = state.status?.view?.cursor_id;
      let id = typeof cursorId === 'number' ? cursorId : null;
      if (id === null) {
        const first = state.rows && state.rows[0];
        if (first) id = first.id;
      }
      if (typeof id !== 'number') return;
      runMutation(async () => {
        const status = await api('/api/rows/toggle', { method: 'POST', body: { id } });
        applyStatus(status);
      });
      return;
    }
    if (key === 'Enter' && !ctrl && !event.altKey && !event.shiftKey) {
      if (!isTableSurfaceActive()) return;
      if (target && target.closest && target.closest('button, a, input, textarea, select')) return;
      const row = cursorRow();
      if (!row) return;
      event.preventDefault();
      void openFile(row.path);
      return;
    }
    if (key === 'Delete' && !ctrl && !event.altKey) {
      if (!isTableSurfaceActive()) return;
      const count = state.status?.selection?.count || 0;
      if (!count) return;
      event.preventDefault();
      openDeleteConfirm();
    }
  }

  // ---------------------------------------------------------------- 事件绑定

  function bindEvents() {
    document.addEventListener('keydown', onDocumentKeydown);
    document.addEventListener('pointerdown', (event) => {
      if (state.contextMenu.open && !dom.contextMenu.contains(event.target)) closeContextMenu();
      if (!dom.themeMenu.hidden && !dom.themePicker.contains(event.target)) closeThemeMenu(false);
    });
    window.addEventListener('blur', () => {
      // 在菜单内按下鼠标期间（pointerdown → pointerup），窗口短暂失焦不应打断菜单项点击；
      // 若 pointerup 丢失导致按下状态残留，超过短时间窗口后仍会正常关闭菜单
      if (state.contextMenuPointerDown && Date.now() - state.contextMenuPointerDownAt < 400) {
        state.contextMenuPointerDown = false;
        state.contextMenuPointerDownAt = 0;
        return;
      }
      closeContextMenu();
    });
    window.addEventListener('resize', () => {
      closeContextMenu();
      closeThemeMenu(false);
      if (state.phase === 'connected') syncRows();
    });
    themeMedia.addEventListener('change', () => {
      if (!savedTheme()) applyTheme();
    });

    dom.themeToggle.addEventListener('click', () => {
      if (dom.themeMenu.hidden) openThemeMenu();
      else closeThemeMenu(false);
    });
    dom.themeMenu.addEventListener('click', (event) => {
      const button = event.target.closest('[data-theme-id]');
      if (!button) return;
      selectTheme(button.dataset.themeId);
    });
    dom.themeMenu.addEventListener('keydown', onThemeMenuKeydown);
    dom.engineSettingsBtn.addEventListener('click', openEngineModal);

    dom.scanForm.addEventListener('submit', (event) => {
      event.preventDefault();
      if (state.phase !== 'connected' || state.status?.scan?.running) return;
      const payload = {
        pattern: dom.patternInput.value,
        keyword: dom.keywordInput.value,
        exclude: dom.excludeInput.value,
        include_hidden: dom.includeHiddenChk.checked,
        fetch_size: dom.fetchSizeChk.checked,
        max_depth: dom.maxDepthInput.value,
        max_results: dom.maxResultsInput.value,
        ...collectAdvancedOptions(),
        drives: [...state.driveSel],
      };
      const keys = [
        'pattern',
        'keyword',
        'exclude',
        'include_hidden',
        'fetch_size',
        'max_depth',
        'max_results',
        ...ADVANCED_FILTER_FIELDS.map(([key]) => key),
        'drives',
      ];
      for (const key of keys) state.pendingOptionKeys.add(key);
      runMutation(async () => {
        try {
          const status = await api('/api/scan/start', { method: 'POST', body: payload });
          for (const key of keys) state.pendingOptionKeys.delete(key);
          resetLogState();
          applyStatus(status);
          void refreshLogs();
          void loadSearchState(true);
        } catch (err) {
          for (const key of keys) state.pendingOptionKeys.delete(key);
          throw err;
        }
      });
    });

    dom.stopScanBtn.addEventListener('click', () => {
      if (state.phase !== 'connected') return;
      runMutation(async () => {
        const status = await api('/api/scan/stop', { method: 'POST', body: {} });
        applyStatus(status);
      });
    });

    dom.patternInput.addEventListener('input', () => {
      queueOption(() => ({ pattern: dom.patternInput.value }), ['pattern'], 300);
    });
    dom.keywordInput.addEventListener('input', () => {
      queueOption(() => ({ keyword: dom.keywordInput.value }), ['keyword'], 180);
    });
    dom.excludeInput.addEventListener('input', () => {
      queueOption(() => ({ exclude: dom.excludeInput.value }), ['exclude'], 350);
    });
    dom.maxDepthInput.addEventListener('input', () => {
      queueOption(() => ({ max_depth: dom.maxDepthInput.value }), ['max_depth'], 350);
    });
    dom.maxResultsInput.addEventListener('input', () => {
      queueOption(() => ({ max_results: dom.maxResultsInput.value }), ['max_results'], 350);
    });
    dom.includeHiddenChk.addEventListener('change', () => {
      queueOption(() => ({ include_hidden: dom.includeHiddenChk.checked }), ['include_hidden'], 0);
    });
    dom.fetchSizeChk.addEventListener('change', () => {
      queueOption(() => ({ fetch_size: dom.fetchSizeChk.checked }), ['fetch_size'], 0);
    });
    dom.imagePreviewChk.addEventListener('change', () => {
      state.showImagePreview = dom.imagePreviewChk.checked;
      writeStorage(LS_SHOW_IMAGE, state.showImagePreview ? '1' : '0');
      renderTableHeader();
      renderOptions();
      renderTableLayout();
      renderRows();
      if (state.phase === 'connected') syncRows();
    });

    for (const [key, input] of ADVANCED_FILTER_FIELDS) {
      input.addEventListener('input', () => {
        queueOption(() => ({ [key]: input.value }), [key], 300);
      });
      input.addEventListener('change', () => {
        queueOption(() => ({ [key]: input.value }), [key], 0);
      });
    }
    dom.clearAdvancedFilterBtn.addEventListener('click', () => {
      if (state.phase !== 'connected') return;
      const keys = ADVANCED_FILTER_FIELDS.map(([key]) => key);
      // 输入框失焦可能刚排队一次延迟提交，先取消该区域的待发送计时器，避免旧值被写回
      for (const key of keys) {
        const timer = state.optionTimers.get(key);
        if (timer) {
          clearTimeout(timer);
          state.optionTimers.delete(key);
        }
      }
      for (const [, input] of ADVANCED_FILTER_FIELDS) input.value = '';
      const emptyFields = Object.fromEntries(keys.map((key) => [key, '']));
      for (const key of keys) state.pendingOptionKeys.add(key);
      runMutation(async () => {
        try {
          // 发送固定空值快照，不读取执行时可能已被其他响应回填的输入框
          const status = await api('/api/options', {
            method: 'POST',
            body: emptyFields,
          });
          for (const key of keys) state.pendingOptionKeys.delete(key);
          applyStatus(status);
          showToast('已清空高级筛选');
        } catch (err) {
          for (const key of keys) state.pendingOptionKeys.delete(key);
          throw err;
        }
      });
    });

    dom.selectAllDrivesBtn.addEventListener('click', () => {
      if (state.phase !== 'connected') return;
      state.driveSel = new Set(state.drives.map((drive) => String(drive.letter)));
      renderDrives();
      queueOption(() => ({ drives: [...state.driveSel] }), ['drives'], 0);
    });
    dom.selectNoDrivesBtn.addEventListener('click', () => {
      if (state.phase !== 'connected') return;
      state.driveSel = new Set();
      renderDrives();
      queueOption(() => ({ drives: [...state.driveSel] }), ['drives'], 0);
    });
    dom.driveList.addEventListener('change', (event) => {
      const checkbox = event.target.closest('input[data-drive]');
      if (!checkbox) return;
      const letter = checkbox.dataset.drive;
      if (checkbox.checked) state.driveSel.add(letter);
      else state.driveSel.delete(letter);
      dom.driveSelectedCount.textContent = `已选 ${state.driveSel.size}`;
      queueOption(() => ({ drives: [...state.driveSel] }), ['drives'], 0);
    });
    dom.refreshDrivesBtn.addEventListener('click', () => {
      if (state.phase !== 'connected') return;
      runMutation(async () => {
        const status = await api('/api/engine/refresh-drives', { method: 'POST', body: {} });
        applyStatus(status);
      });
    });

    dom.showLogChk.addEventListener('change', () => {
      state.logExpanded = dom.showLogChk.checked;
      renderLogControls();
      if (state.logExpanded) {
        dom.logPre.scrollTop = dom.logPre.scrollHeight;
        void refreshLogs();
      }
    });
    dom.clearLogBtn.addEventListener('click', () => {
      if (state.phase !== 'connected') return;
      runMutation(async () => {
        const status = await api('/api/logs/clear', { method: 'POST', body: {} });
        resetLogState();
        applyStatus(status);
      });
    });

    dom.tableHeader.addEventListener('click', (event) => {
      const button = event.target.closest('.th-btn');
      if (!button || state.phase !== 'connected') return;
      const key = button.dataset.sort;
      runMutation(async () => {
        const status = await api('/api/sort', { method: 'POST', body: { key } });
        applyStatus(status);
      });
    });

    let scrollRaf = 0;
    dom.tableScroll.addEventListener(
      'scroll',
      () => {
        if (scrollRaf) return;
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0;
          if (state.contextMenu.open) closeContextMenu();
          if (state.phase === 'connected') syncRows();
        });
      },
      { passive: true },
    );

    dom.rowsLayer.addEventListener('click', (event) => {
      const thumbBox = event.target.closest('.thumb-box');
      if (thumbBox) {
        const thumbRowEl = thumbBox.closest('.table-row');
        if (!thumbRowEl) return;
        const thumbId = Number(thumbRowEl.dataset.id);
        const thumbRow = state.rows.find((item) => item.id === thumbId) || {
          id: thumbId,
          name: '',
          path: thumbRowEl.dataset.path || '',
        };
        openPreviewModal(thumbRow);
        return;
      }
      const rowEl = event.target.closest('.table-row');
      if (!rowEl) return;
      if (event.target.closest('input[type="checkbox"]')) return;
      const id = Number(rowEl.dataset.id);
      const ctrl = event.ctrlKey || event.metaKey;
      const shift = event.shiftKey;
      runMutation(async () => {
        const status = await api('/api/rows/click', { method: 'POST', body: { id, ctrl, shift } });
        applyStatus(status);
      });
    });

    dom.rowsLayer.addEventListener('change', (event) => {
      const checkbox = event.target.closest('input[data-row-check]');
      if (!checkbox) return;
      const rowEl = checkbox.closest('.table-row');
      if (!rowEl) return;
      const id = Number(rowEl.dataset.id);
      runMutation(async () => {
        const status = await api('/api/rows/toggle', { method: 'POST', body: { id } });
        applyStatus(status);
      });
    });

    dom.rowsLayer.addEventListener('dblclick', (event) => {
      const rowEl = event.target.closest('.table-row');
      if (!rowEl) return;
      if (event.target.closest('input[type="checkbox"]')) return;
      if (event.target.closest('.thumb-box')) return;
      void revealFile(rowEl.dataset.path);
    });

    dom.rowsLayer.addEventListener('contextmenu', (event) => {
      const rowEl = event.target.closest('.table-row');
      if (!rowEl) return;
      event.preventDefault();
      const id = Number(rowEl.dataset.id);
      const row =
        state.rows.find((item) => item.id === id) || {
          id,
          name: '',
          path: rowEl.dataset.path || '',
          size_text: '',
          time_text: '',
          elapsed_ns: 0,
          elapsed_text: '',
          selected: false,
        };
      if (!row.selected) {
        runMutation(async () => {
          const status = await api('/api/rows/click', {
            method: 'POST',
            body: { id, ctrl: false, shift: false },
          });
          applyStatus(status);
          openContextMenu(event.clientX, event.clientY, row);
        });
      } else {
        openContextMenu(event.clientX, event.clientY, row);
      }
    });

    dom.rowsLayer.addEventListener('mouseover', (event) => {
      const rowEl = event.target.closest('.table-row');
      if (!rowEl) return;
      const path = rowEl.dataset.path || '';
      if (path !== state.hoverPath) setHoverPath(path);
    });
    dom.rowsLayer.addEventListener('mouseleave', () => setHoverPath(''));
    dom.rowsLayer.addEventListener(
      'error',
      (event) => {
        const target = event.target;
        if (target && target.classList && target.classList.contains('thumb-img')) {
          const box = target.parentElement;
          if (box) box.innerHTML = THUMB_FALLBACK_SVG;
        }
      },
      true,
    );

    dom.contextMenu.addEventListener('keydown', onContextMenuKeydown);
    dom.contextMenu.addEventListener('pointerdown', () => {
      state.contextMenuPointerDown = true;
      state.contextMenuPointerDownAt = Date.now();
      const release = () => {
        state.contextMenuPointerDown = false;
        state.contextMenuPointerDownAt = 0;
        window.removeEventListener('pointerup', release, true);
        window.removeEventListener('pointercancel', release, true);
      };
      window.addEventListener('pointerup', release, true);
      window.addEventListener('pointercancel', release, true);
    });
    dom.ctxPreviewBtn.addEventListener('click', () => {
      const row = state.contextMenu.row || {
        name: state.contextMenu.name,
        path: state.contextMenu.path,
      };
      closeContextMenu();
      openPreviewModal(row);
    });
    dom.ctxOpenBtn.addEventListener('click', () => {
      const path = state.contextMenu.path;
      closeContextMenu();
      void openFile(path);
    });
    dom.ctxOpenFolderBtn.addEventListener('click', () => {
      const path = state.contextMenu.path;
      closeContextMenu();
      void openFolderSafe(parentDirOf(path));
    });
    dom.ctxRevealBtn.addEventListener('click', () => {
      const path = state.contextMenu.path;
      closeContextMenu();
      void revealFile(path);
    });
    dom.ctxCopyPathBtn.addEventListener('click', () => {
      const path = state.contextMenu.path;
      closeContextMenu();
      void copyText(path, '已复制完整路径');
    });
    dom.ctxCopyNameBtn.addEventListener('click', () => {
      const name = state.contextMenu.name || state.contextMenu.path.split(/[\\/]/).pop() || '';
      closeContextMenu();
      void copyText(name, '已复制文件名');
    });
    dom.ctxCopySelectedBtn.addEventListener('click', () => {
      closeContextMenu();
      void copySelectedPaths();
    });
    dom.ctxMoveBtn.addEventListener('click', () => {
      closeContextMenu();
      openMoveConfirm();
    });
    dom.ctxDeleteBtn.addEventListener('click', () => {
      closeContextMenu();
      openDeleteConfirm();
    });
    dom.ctxPropsBtn.addEventListener('click', () => {
      const row = state.contextMenu.row || {
        name: state.contextMenu.name,
        path: state.contextMenu.path,
      };
      closeContextMenu();
      openPropsModal(row);
    });

    dom.saveProfileToggleBtn.addEventListener('click', () => setProfileFormOpen(!state.profileFormOpen));
    dom.saveProfileCancelBtn.addEventListener('click', () => setProfileFormOpen(false));
    dom.saveProfileForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void submitSaveProfile();
    });
    dom.profileList.addEventListener('click', (event) => {
      const applyBtn = event.target.closest('button[data-profile-apply]');
      if (applyBtn) {
        const profile = state.searchState.profiles.find(
          (item) => item.id === applyBtn.dataset.profileApply,
        );
        if (profile) applyOptionsToForm(profile.options, `方案「${profile.name}」`);
        return;
      }
      const delBtn = event.target.closest('button[data-profile-delete]');
      if (delBtn) void deleteSavedProfile(delBtn.dataset.profileDelete);
    });
    dom.historyList.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-history-apply]');
      if (!btn) return;
      const item = state.searchState.recent[Number(btn.dataset.historyApply)];
      if (item) applyOptionsToForm(item.options, '历史搜索');
    });
    dom.clearHistoryBtn.addEventListener('click', () => {
      void clearRecentHistory();
    });
    dom.clearOpsHistoryBtn.addEventListener('click', () => {
      if (state.phase !== 'connected') return;
      runMutation(async () => {
        const status = await api('/api/history/clear', { method: 'POST', body: {} });
        applyStatus(status);
        showToast('已清空操作历史');
      });
    });

    dom.copyPathsBtn.addEventListener('click', () => {
      void copySelectedPaths();
    });
    dom.exportBtn.addEventListener('click', openExportModal);
    dom.undoBtn.addEventListener('click', openUndoConfirm);

    dom.selectAllBtn.addEventListener('click', selectAllVisible);
    dom.moveBtn.addEventListener('click', openMoveConfirm);
    dom.invertBtn.addEventListener('click', () => {
      if (state.phase !== 'connected') return;
      runMutation(async () => {
        const status = await api('/api/selection/invert', { method: 'POST', body: {} });
        applyStatus(status);
      });
    });
    dom.clearSelBtn.addEventListener('click', () => {
      if (state.phase !== 'connected') return;
      runMutation(async () => {
        const status = await api('/api/selection/clear', { method: 'POST', body: {} });
        applyStatus(status);
      });
    });
    dom.deleteBtn.addEventListener('click', openDeleteConfirm);

    dom.noticeOkBtn.addEventListener('click', dismissNotice);

    dom.deleteConfirmCloseBtn.addEventListener('click', () => closeDeleteConfirm());
    dom.deleteCancelBtn.addEventListener('click', () => closeDeleteConfirm());
    dom.deleteConfirmBtn.addEventListener('click', () => {
      void confirmDelete();
    });

    dom.moveConfirmCloseBtn.addEventListener('click', closeMoveConfirm);
    dom.moveCancelBtn.addEventListener('click', closeMoveConfirm);
    dom.moveConfirmBtn.addEventListener('click', () => {
      void confirmMove();
    });
    dom.moveTargetInput.addEventListener('input', () => {
      state.targetDir = dom.moveTargetInput.value;
      writeStorage(LS_TARGET_DIR, state.targetDir);
      if (state.moveError) {
        state.moveError = '';
        dom.moveConfirmError.hidden = true;
        dom.moveConfirmError.textContent = '';
      }
      updateMoveConfirmButtons();
    });
    dom.moveBrowseBtn.addEventListener('click', () => {
      openPicker(state.targetDir.trim(), 'move');
    });
    dom.moveOpenFolderBtn.addEventListener('click', () => {
      void openFolder(state.targetDir);
    });
    dom.moveConfirmModal.querySelectorAll('input[name="movePolicy"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        state.policy = normalizePolicy(radio.value);
        writeStorage(LS_POLICY, state.policy);
        renderMovePolicyHint();
      });
    });

    dom.undoConfirmCloseBtn.addEventListener('click', () => closeUndoConfirm());
    dom.undoCancelBtn.addEventListener('click', () => closeUndoConfirm());
    dom.undoConfirmBtn.addEventListener('click', () => {
      void confirmUndo();
    });
    dom.undoConfirmModal.querySelectorAll('input[name="undoPolicy"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        state.undoPolicy = normalizeUndoPolicy(radio.value);
        writeStorage(LS_UNDO_POLICY, state.undoPolicy);
        renderUndoPolicyHint();
      });
    });

    dom.exportCloseBtn.addEventListener('click', closeExportModal);
    dom.exportCancelBtn.addEventListener('click', closeExportModal);
    dom.exportConfirmBtn.addEventListener('click', () => {
      void confirmExport();
    });
    dom.exportBrowseBtn.addEventListener('click', () => {
      openPicker(state.exportDir.trim(), 'export');
    });
    dom.exportDirInput.addEventListener('input', () => {
      state.exportDir = dom.exportDirInput.value;
      writeStorage(LS_EXPORT_DIR, state.exportDir);
      state.exportError = '';
      state.exportResult = null;
      renderExportModal();
    });
    dom.exportModal.querySelectorAll('input[name="exportScope"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        state.exportScope = radio.value === 'view' ? 'view' : 'selected';
        state.exportResult = null;
        renderExportModal();
      });
    });
    dom.exportModal.querySelectorAll('input[name="exportFormat"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        state.exportFormat = normalizeExportFormat(radio.value);
        writeStorage(LS_EXPORT_FORMAT, state.exportFormat);
        renderExportModal();
      });
    });
    dom.exportOpenFolderBtn.addEventListener('click', () => {
      const result = state.exportResult;
      const dir = result?.dir || parentDirOf(result?.path || '') || state.exportDir;
      void openFolderSafe(dir);
    });

    dom.previewCloseBtn.addEventListener('click', closePreviewModal);
    dom.previewCloseIconBtn.addEventListener('click', closePreviewModal);
    dom.previewOpenBtn.addEventListener('click', () => {
      const path = state.previewRow?.path || '';
      if (!path) return;
      closePreviewModal();
      void openFile(path);
    });
    dom.previewPropsBtn.addEventListener('click', () => {
      const row = state.previewRow;
      if (!row) return;
      closePreviewModal();
      openPropsModal(row);
    });
    dom.previewBody.addEventListener(
      'error',
      (event) => {
        const target = event.target;
        if (target && target.classList && target.classList.contains('preview-image')) {
          const wrap = target.parentElement;
          if (wrap) wrap.innerHTML = '<p class="preview-empty">图片加载失败，可能已被移动或删除。</p>';
        }
      },
      true,
    );

    dom.propsCloseBtn.addEventListener('click', closePropsModal);
    dom.propsCopyPathBtn.addEventListener('click', () => {
      const path = state.propsRow?.path || '';
      void copyText(path, '已复制完整路径');
    });
    dom.propsRevealBtn.addEventListener('click', () => {
      const path = state.propsRow?.path || '';
      closePropsModal();
      void revealFile(path);
    });

    dom.pickerCloseBtn.addEventListener('click', closePicker);
    dom.pickerCancelBtn.addEventListener('click', closePicker);
    dom.pickerChooseBtn.addEventListener('click', choosePickerDirectory);
    dom.pickerUpBtn.addEventListener('click', () => {
      const parent = dom.pickerUpBtn.dataset.parent;
      if (parent) void loadPicker(parent);
    });
    dom.pickerRoots.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-root]');
      if (!button) return;
      void loadPicker(button.dataset.root || '');
    });
    dom.pickerList.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-dir]');
      if (!button) return;
      void loadPicker(button.dataset.dir || '');
    });
    dom.pickerGoForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void loadPicker(dom.pickerPathInput.value.trim());
    });

    dom.engineModalCloseBtn.addEventListener('click', () => closeEngineModal());
    dom.modalEngineForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void connectEngine(dom.modalEnginePathInput.value);
    });
    dom.modalEngineRedetectBtn.addEventListener('click', () => {
      void redetectEngine();
    });
    dom.modalEngineCandidates.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-candidate-index]');
      if (!button) return;
      const candidate = state.engineCandidates[Number(button.dataset.candidateIndex)];
      if (!candidate) return;
      dom.modalEnginePathInput.value = candidate.path;
      void connectEngine(candidate.path);
    });

    dom.setupForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void connectEngine(dom.setupPathInput.value);
    });
    dom.setupRedetectBtn.addEventListener('click', () => {
      void redetectEngine();
    });
    dom.setupPathInput.addEventListener('input', () => {
      state.setupPathDirty = true;
    });
    dom.setupCandidates.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-candidate-index]');
      if (!button) return;
      const candidate = state.engineCandidates[Number(button.dataset.candidateIndex)];
      if (!candidate) return;
      dom.setupPathInput.value = candidate.path;
      state.setupPathDirty = true;
      void connectEngine(candidate.path);
    });

    dom.moveStopBtn.addEventListener('click', () => {
      if (state.phase !== 'connected') return;
      const isUndo = Boolean(state.status?.undo?.running);
      const url = isUndo ? '/api/undo/cancel' : '/api/move/cancel';
      runMutation(async () => {
        const status = await api(url, { method: 'POST', body: {} });
        applyStatus(status);
      });
    });
  }

  // ---------------------------------------------------------------- 启动

  async function init() {
    applyTheme();
    bindEvents();
    renderAll();
    void loadSearchState(false);
    await refreshStatusFromServer();
  }

  void init();
})();
