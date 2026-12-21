// Desktop pet page: a three-tab inline panel and a compact desktop companion.
import { STATUS_ANIM, createActivitySource, createSessionAgentAdapter, isPermissionError, normalizeSession } from './activity.mjs';
import { DEFAULT_PREFERENCES, MAX_NOTICE_TIMEOUT_SECONDS, loadPreferences, preferenceRequest } from './preferences.mjs';
import { restoreWindowPosition, fitWindowToScreen } from './window-position.mjs';
import { aggregateText, notificationItems, noticeKey, noticeRemaining, notificationText, visibleNotices, createAnimationGate } from './pet-presentation.mjs';
import { createReminderStore } from './activity-reminders.mjs';
import { createCompactPetView, taskStatus } from './compact-pet-view.mjs';
import {
  activeUnreadCompletion, buildBellTasks, buildTaskPreviewState, deriveSessionProjects, expandedNoticeColumns, hostConfirmsCompletion, hostSupersedesCompletion, mergeCompactTaskLists,
} from './compact-task-state.mjs';
import { createPetQuota } from './pet-quota.mjs';
import { createLiveProgress } from './live-progress.mjs';
import { createNotificationPreviews } from './notification-previews.mjs';
import { createAskObserver } from './ask-observer.mjs';
import { createPanelNavigation } from './panel-navigation.mjs';
import { getLanguage, localeFor, onLanguageChange, resolveLanguage, setLanguage, t } from './i18n.mjs';
import { markdownToPlainText, renderMarkdown } from './markdown.mjs';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const STATUS_KEYS = { idle: 'status.idle', running: 'status.running', error: 'status.error', aborted: 'status.aborted', completed: 'status.completed' };
const STATUS_TEXT_KEYS = { idle: '', running: 'status.runningText', error: 'status.errorText', aborted: 'status.abortedText', completed: 'status.completedText' };
const statusLabel = (status) => (STATUS_KEYS[status] ? t(STATUS_KEYS[status]) : String(status ?? ''));
const statusText = (status) => (STATUS_TEXT_KEYS[status] ? t(STATUS_TEXT_KEYS[status]) : '');
const DEMO_ORDER = ['idle', 'running', 'completed', 'error', 'aborted'];
const LANGUAGE_OPTIONS = [
  { value: 'auto', key: 'settings.languageAuto' },
  { value: 'zh-Hans', key: 'settings.languageZh' },
  { value: 'en', key: 'settings.languageEn' },
];
const SCALES = [
  { value: 0.5, key: 'desk.scaleSmall' },
  { value: 0.75, key: 'desk.scaleMedium' },
  { value: 1, key: 'desk.scaleLarge' },
];
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const IMPORT_BODY_LIMIT = 12 * 1024 * 1024;
const THUMB_SCALE = 0.375;
const DRAG_THRESHOLD = 4;
const DIRECTION_HYSTERESIS = 12;
const LOOK_DEAD_ZONE = 1;
const LOOK_MARGIN = 100;
const HOLD_DELAY = 320;
const WINDOWS_DESKTOP = /^win/i.test(navigator.userAgentData?.platform ?? navigator.platform ?? '');
let desktopDragWarm;
let desktopDragReady = false;
let deskPointerFrame = null;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const $ = (id) => document.getElementById(id);
const root = document.documentElement;

function errCode(error) {
  if (error && typeof error === 'object') return error.code || error.message || 'unknown_error';
  return String(error ?? 'unknown_error');
}
function logError(tag) {
  return (error) => console.error(`[pet] ${tag}:`, errCode(error), error);
}
function setMsg(el, text, kind = 'info') {
  el.textContent = text || '';
  el.dataset.kind = kind;
}
function pointInRect(rect, x, y) {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}
function clamp(v, min, max) {
  return Math.min(Math.max(v, min), max);
}
function basename(path) {
  return String(path).split(/[\\/]/).pop();
}
function callBridge(fn) {
  // Bridge calls must start synchronously inside the gesture handler; this only normalizes throws.
  try {
    return Promise.resolve(fn());
  } catch (error) {
    return Promise.reject(error);
  }
}

// ---------------------------------------------------------------------------
// Public Mini App bridge: `window.miniapp` (3.1.20+) with the 3.1.6 `window.mcode.miniapp` fallback.
const params = new URLSearchParams(location.search);
const modernHost = window.miniapp ?? null;
const host = window.mcode?.miniapp ?? null;
const win = modernHost?.window ?? host?.window ?? null;
const agent = createSessionAgentAdapter();
// Both expose append(text): the 3.1.20 composer and the 3.1.6 message bridge.
const hostMessage = modernHost?.host?.composer ?? host?.message ?? null;
const hostNavigation = modernHost?.host?.navigation ?? host?.host?.navigation ?? null;
const hostUi = modernHost?.host?.ui ?? host?.host?.ui ?? null;
const canOpenSession = typeof hostNavigation?.open === 'function';
const explicitDemo = params.get('demo') === '1';
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
// pet.css hides the task detail card behind the list at this width until the detail is opened.
const narrowPanel = matchMedia('(max-width: 640px)');

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const prefs = { ...DEFAULT_PREFERENCES };
let preferenceWrites = Promise.resolve();
let preferenceWriteVersion = 0;
let activitySource = null;
let disposed = false;
let panelNavigation = null;
let panelDetailId = null;

const app = {
  mode: 'standalone', // 'standalone' | 'inline' | 'window'
  modeSwitching: false,
  scaleChanging: false,
  pets: [],
  spriteUrls: new Map(),
  pet: null, // LoadedPet from the player module
  petSummary: null,
  loadError: null,
  selectToken: 0,
  source: explicitDemo ? 'demo' : 'real',
  availability: explicitDemo ? 'ready' : 'connecting',
  aggregate: null,
  hovered: false,
  workbenchOpen: false,
  workbenchView: 'tasks',
  workbenchRevision: 0,
  sessionsError: null,
  sessions: [],
  rawSessions: [],
  originSession: null,
  selectedSessionId: null,
  detail: null,
  detailLoading: false,
  detailRejected: false,
  detailError: null,
  detailErrorSessionId: null,
  restoringPosition: false,
  awaitingPointer: false,
  positionRestoreToken: 0,
  positionTimer: null,
  demoStatus: 'idle',
  autoTimer: null,
  // window mode
  winPos: null,
  winBounds: null,
  compacting: false,
  clickThrough: null, // last value we believe the Host has; null = unknown
  ctRetryAt: 0,
  // Forwarded-mousemove watchdog: 'unknown' | 'verified' | 'broken'. Until a forwarded move is seen
  // with click-through applied, never stay click-through long enough to strand an unclickable pet.
  ctForwarding: 'unknown',
  ctAppliedAt: 0,
  ctWatchdog: null,
  ctSafeHold: false,
  ctRevertedAt: 0,
  ctRevertPointer: null,
  ctFailures: 0,
  pointer: null,
  drag: null,
  dragging: false,
  menuOpen: false,
  menuView: 'root',
  menuAnchor: { x: 0, y: 0 },
  menuCloseTimer: null,
  transient: null,
  transientTimer: null,
  looking: false,
  workbenchNodded: false,
};

const importState = {
  petJson: null,
  file: null,
  blobUrl: null,
  loaded: null,
  player: null,
  cycleTimer: null,
  errors: [],
  busy: false,
  generation: 0,
};

let scaleIntent = 0;
let scaleUpdates = Promise.resolve();

const disposers = [];
const menuItemByButton = new WeakMap();
function listen(target, type, listener, options) {
  target.addEventListener(type, listener, options);
  disposers.push(() => target.removeEventListener(type, listener, options));
}

const els = {
  panel: $('panel'),
  petName: $('pet-name'),
  petDesc: $('pet-desc'),
  versionBadge: $('version-badge'),
  sourceBadge: $('source-badge'),
  popoutBtn: $('popout-btn'),
  popoutMsg: $('popout-msg'),
  hostNote: $('host-note'),
  loadError: $('load-error'),
  panelStage: $('panel-stage'),
  sprite: $('pet-sprite'),
  panelStatus: $('panel-status'),
  activityNote: $('activity-note'),
  taskConnection: $('task-connection'),
  aggregateCounts: $('aggregate-counts'),
  clearCompleted: $('clear-completed'),
  reminderList: $('reminder-list'),
  reminderNote: $('reminder-note'),
  mutedReminders: $('muted-reminders'),
  mutedList: $('muted-list'),
  workbench: $('workbench'),
  activityCard: $('activity-card'),
  detailCard: $('detail-card'),
  demoControls: $('demo-controls'),
  demoStatus: $('demo-status'),
  sessionList: $('session-list'),
  sessionMsg: $('session-msg'),
  detailTitle: $('detail-title'),
  detailStatus: $('detail-status'),
  detailTime: $('detail-time'),
  detailActions: $('detail-actions'),
  detailOpen: $('detail-open'),
  detailOpenMsg: $('detail-open-msg'),
  detailError: $('detail-error'),
  detailReply: $('detail-reply'),
  detailNote: $('detail-note'),
  activityRetry: $('activity-retry'),
  preferenceMsg: $('preference-msg'),
  quotaToggle: $('subscription-quota-enabled'),
  accessMsg: $('access-msg'),
  noticeInput: $('notice-timeout'),
  noticeMsg: $('notice-msg'),
  languageGroup: $('language-group'),
  languageMsg: $('language-msg'),
  scaleGroup: $('scale-group'),
  gallery: $('gallery'),
  galleryMsg: $('gallery-msg'),
  dropzone: $('dropzone'),
  importPick: $('import-pick'),
  importBack: $('import-back'),
  importInput: $('import-input'),
  importPreview: $('import-preview'),
  importSprite: $('import-sprite'),
  importName: $('import-name'),
  importMeta: $('import-meta'),
  importStateText: $('import-state'),
  importErrors: $('import-errors'),
  importCancel: $('import-cancel'),
  importConfirm: $('import-confirm'),
  importMsg: $('import-msg'),
  desk: $('desk'),
  deskPetSlot: $('desk-pet-slot'),
  bubble: $('bubble'),
  bubbleTitle: $('bubble-title'),
  bubbleText: $('bubble-text'),
  notificationStack: $('notification-stack'),
  noticeList: $('pet-notice-list'),
  quickbar: $('quickbar'),
  quickChat: $('quick-chat'),
  quickQuota: $('quick-quota'),
  quotaRing: $('quick-quota-ring'),
  quickBell: $('quick-bell'),
  menu: $('menu'),
};
let animationGate = null;
let workbenchView = null;
let bellView = '';
let petNod;
let shortcutHideTimer;
let shortcutSize = { width: 84, height: 42 };
let completionSequence = 0;
let petQuota = null;
let liveProgress = null;
let notificationTask = null;
const reminders = createReminderStore();
// Reserve the gaze area around the 192px sprite at full size.
const DESK_WIDTH = 192 + 2 * LOOK_MARGIN + 8;
const deskHeight = (scale) => Math.ceil(208 * scale) + 422;
// Keep the same center and bottom anchor for positions saved with the original window size.
const LEGACY_DESK_WIDTH = 280;
const LEGACY_DESK_HEIGHT = 340;
const savedTopLeft = (position, height) => ({
  x: position.x + (LEGACY_DESK_WIDTH - DESK_WIDTH) / 2,
  y: position.y + LEGACY_DESK_HEIGHT - height,
});
let notificationPreviews = null;
let askObserver = null;
let detailOpenToken = 0;
let detailOpenSessionId = null;
// Notification cards hide on a timer; the reminder itself stays until dismissed.
const noticeShownAt = new Map();
let noticeTimer = null;
let noticePaused = false;
let noticePauseAt = 0;

// Player module is loaded dynamically so a missing/broken module surfaces in the UI instead of a blank page.
let STATES = [];
let SpritePlayer = null;
let loadPet = null;
let loadPetFromParts = null;
let player = null;

// ---------------------------------------------------------------------------
// Activity (REAL sessions bridge or DEMO)
// ---------------------------------------------------------------------------

function activity() {
  if (app.source === 'real') {
    if (app.availability !== 'ready') return { status: null, session: null, key: `unavailable:${app.availability}` };
    // Use live sessions for work. Dismissing a reminder does not end its turn.
    const active = app.sessions.find((row) => row.needsAnswer)
      ?? app.sessions.find((row) => row.status === 'running' && row.outputTurn)
      ?? app.sessions.find((row) => row.status === 'running');
    if (active) return { status: 'running', session: active, key: active.needsAnswer ? 'waiting-for-answer' : 'working' };
    const notice = reminders.getState();
    return { status: notice.primary?.displayStatus ?? 'idle', session: notice.primary, key: notice.animationKey };
  }
  return { status: app.demoStatus, session: null, key: `demo:${app.demoStatus}` };
}

function activityAnim(current = activity()) {
  if (current.session?.needsAnswer) return 'waiting';
  if (current.status === 'running') return current.session?.outputTurn || app.source === 'demo' ? 'typing' : 'thinking';
  return STATUS_ANIM[current.status] ?? 'idle';
}

function availabilityText() {
  if (app.availability === 'not_permitted') return t('availability.notPermitted');
  if (app.availability === 'connecting') return t('availability.connecting');
  // The brackets belong to the copy: Chinese uses full-width, English ASCII.
  return t('availability.unavailable', { reason: app.sessionsError ? t('availability.reason', { code: app.sessionsError }) : '' });
}

function applyActivity() {
  renderVisibleActivity();
  if (!app.pet || app.dragging || app.drag?.held || petNod) return;
  if (app.workbenchOpen && !app.workbenchNodded && player.supportsLook &&
      (player.pose === 'idle' || player.pose === 'look') && !reducedMotion.matches && !document.hidden) {
    player.look(180);
    app.looking = app.workbenchNodded = true;
    petNod = els.sprite.animate([{ transform: 'none' }, { transform: 'translateY(2px) scaleY(.985)', offset: .55 },
      { transform: 'none' }], { duration: 175, easing: 'ease-out' });
    petNod.onfinish = () => {
      petNod = undefined;
      applyActivity();
    };
    return;
  }
  const current = activity();
  const state = activityAnim(current);
  const outputTurn = app.source === 'demo' ? { sessionId: 'demo', turnId: current.key } : current.session?.outputTurn;
  animationGate?.apply(state, current.key, { loop: state === 'thinking' || state === 'typing' || app.source === 'demo', outputTurn });
  updateHoverJump();
  followPointer();
}

function renderVisibleActivity() {
  if (document.hidden) return;
  if (app.mode === 'window') {
    renderDeskShortcuts();
    renderSpriteActivityLabel();
    syncNotificationPreviews();
    renderBubble();
    renderMenuIfOpen();
    if (app.workbenchOpen) renderCompactView();
  } else {
    renderActivityUI();
  }
}

async function initActivitySource() {
  if (explicitDemo) return;
  askObserver = createAskObserver({ agent, maxSubscriptions: 3, onChange: () => {
    if (disposed) return;
    syncObservedSessionState();
    applyActivity();
  }, onProgress: (event) => { liveProgress?.receive(event); } });
  disposers.push(() => askObserver.dispose());
  activitySource = createActivitySource({
    agent,
    extraSessionIds: () => liveProgress?.unviewedSessionIds ?? [],
    openSessionId: () => notificationTask?.sessionId ?? null,
    onSettled: (event) => recordSettledTurn(event),
    onSessionMissing: forgetMissingSession,
    pollingEnabled: !document.hidden,
    onChange(snapshot) {
      Object.assign(app, {
        availability: snapshot.availability, sessionsError: snapshot.error,
        rawSessions: snapshot.sessions, originSession: snapshot.originSession, aggregate: snapshot.aggregate,
        selectedSessionId: snapshot.selectedSessionId, detail: snapshot.detail,
        detailLoading: snapshot.detailLoading, detailRejected: Boolean(snapshot.detailRejected),
        detailError: snapshot.detailError, detailErrorSessionId: snapshot.detailErrorSessionId,
      });
      if (snapshot.availability !== 'ready') {
        if (snapshot.availability === 'not_permitted') notificationTask = null;
        liveProgress?.clear();
      }
      syncAskWatches();
      syncObservedSessionState();
      if (app.mode !== 'window' && !document.hidden) renderHeader();
      applyActivity();
    },
  });
  disposers.push(() => activitySource.dispose());
  listen(document, 'visibilitychange', () => {
    activitySource.setPollingEnabled(!document.hidden);
    petQuota?.setActive(app.mode === 'window' && !document.hidden);
    if (document.hidden) stopNoticeTimer();
    else {
      void liveProgress?.refresh();
      if (app.mode !== 'window') renderHeader();
      applyActivity();
    }
  });
  void activitySource.start();
}

function syncObservedSessionState() {
  const observed = askObserver?.getState();
  const needsAnswer = new Set(observed?.needsAnswerIds);
  const output = new Map(observed?.outputTurns.map((turn) => [turn.sessionId, turn]));
  app.sessions = app.rawSessions.map((row) => ({ ...row, needsAnswer: row.status === 'running' && needsAnswer.has(row.sessionId),
      outputTurn: row.status === 'running' ? output.get(row.sessionId) : undefined }));
  reminders.update(app.sessions);
}

function syncAskWatches() {
  askObserver?.update({ availability: app.availability, sessions: app.rawSessions, trackSelected: app.mode === 'window',
    selectedSessionId: app.selectedSessionId || app.rawSessions.find((row) => row.status === 'running')?.sessionId });
}

function setDemoStatus(status) {
  if (!Object.hasOwn(STATUS_ANIM, status)) return;
  app.demoStatus = status;
  applyActivity();
}

async function initPreferences() {
  try {
    let storage = null;
    try { storage = localStorage; } catch { /* The stable API still works without browser storage. */ }
    const result = await loadPreferences(fetch, storage);
    Object.assign(prefs, result.preferences);
    setMsg(els.preferenceMsg, result.persisted ? t('settings.remembered') : t('settings.adjustHint'));
  } catch (error) {
    console.warn('[pet] preferences_load_failed:', errCode(error), error);
    setMsg(els.preferenceMsg, t('settings.loadFailed', { code: errCode(error) }), 'error');
  } finally {
    preferencesReady = true;
  }
}

function savePreferences(patch, message = els.preferenceMsg) {
  const version = ++preferenceWriteVersion;
  setMsg(message, t('settings.saving'));
  preferenceWrites = preferenceWrites.catch(() => {}).then(() => preferenceRequest(fetch, patch)).then((result) => {
    if (!result.persisted) throw new Error('preferences_not_persisted');
    if (version === preferenceWriteVersion && !disposed) setMsg(message, t('settings.remembered'), 'ok');
    return result;
  }).catch((error) => {
    console.warn('[pet] preferences_save_failed:', errCode(error), error);
    if (disposed) return;
    const text = t('settings.saveFailed', { code: errCode(error) });
    setMsg(message, text, 'error');
    if (app.mode === 'window') showTransient(text, 'error');
  });
  return preferenceWrites;
}

function renderDataAccess() {
  els.quotaToggle.checked = prefs.quotaEnabled;
  petQuota?.setEnabled(prefs.quotaEnabled);
}

function updateDataAccess(key, enabled) {
  prefs[key] = enabled;
  renderDataAccess();
}

async function setDataAccess(key, input) {
  const enabled = input.checked;
  const before = prefs[key];
  if (enabled === before || input.disabled) return;
  input.disabled = true;
  if (!enabled) updateDataAccess(key, false);
  const saved = await savePreferences({ [key]: enabled }, els.accessMsg);
  if (disposed) return;
  input.disabled = false;
  if (prefs[key] !== (saved ? enabled : before)) updateDataAccess(key, saved ? enabled : before);
  else renderDataAccess();
}

function selectSession(sessionId, report = (text, kind) => setMsg(els.sessionMsg, text, kind)) {
  if (app.mode === 'window') { openTaskPreview(sessionId); return; }
  if (!activitySource || app.availability !== 'ready') return;
  panelNavigation?.showTaskDetail();
  callBridge(() => activitySource.selectSession(sessionId)).then(() => {
    if (app.availability !== 'ready') report(t('tasks.unavailable'), 'error');
    else report(t('tasks.selectDone'), 'ok');
  }, (error) => report(t('tasks.selectFailed', { code: errCode(error) }), 'error'));
}

// Host navigation and display preferences
// ---------------------------------------------------------------------------

function describeOpenError(code) {
  // 3.1.20+ Hosts report upper-case codes (PERMISSION_DENIED); 3.1.6 uses lower-case ones.
  switch (String(code).toLowerCase()) {
    case 'target_unavailable':
      return t('tasks.openTargetUnavailable');
    case 'unsupported_source':
      return t('tasks.openUnsupportedSource');
    case 'not_permitted':
    case 'permission_denied':
      return t('tasks.openNotPermitted');
    case 'host_unavailable':
      return t('tasks.openHostUnavailable');
    case 'result_unknown':
      return t('tasks.openUnknown');
    default:
      return t('tasks.openFailed', { code });
  }
}

/** Must be called synchronously from a click or key handler: the Host checks user activation. */
function openSessionInHost(sessionId) {
  return openInHost({ id: 'session', sessionId, source: 'local' });
}

function openInHost(target) {
  if (!canOpenSession) return Promise.resolve({ kind: 'error', text: t('tasks.openNoApi') });
  return callBridge(() => hostNavigation.open(target)).then(
    (result) => {
      if (result?.status === 'opened') return { kind: 'ok', text: target.id === 'session' ? t('tasks.openOpened') : '' };
      if (result?.reason === 'user_cancelled') return { kind: 'info', text: t('tasks.openCancelled') };
      return { kind: 'info', text: t('tasks.openSuperseded') };
    },
    (error) => {
      const code = errCode(error);
      console.warn('[pet] open_host_target_failed:', code, error);
      return { kind: 'error', text: describeOpenError(code) };
    },
  );
}

function appendDraftToHost(text) {
  if (app.availability !== 'ready' || !app.selectedSessionId || app.selectedSessionId !== app.originSession?.sessionId) {
    return { kind: 'error', text: t('tasks.openTargetUnavailable') };
  }
  return callBridge(() => hostMessage.append(text)).then(
    () => ({ kind: 'ok', text: t('chat.draftAdded') }),
    (error) => {
      const code = errCode(error);
      if (String(code).toLowerCase() === 'user_cancelled') return { kind: 'info', text: t('common.cancelled') };
      if (String(code).toLowerCase() === 'result_unknown') return { kind: 'error', text: t('chat.draftUnknown') };
      return { kind: 'error', text: t('chat.actionError', { code }) };
    },
  );
}

function openSelectedSession() {
  const sessionId = app.selectedSessionId;
  if (!sessionId) return;
  const token = ++detailOpenToken;
  els.detailOpen.disabled = true;
  setMsg(els.detailOpenMsg, t('tasks.opening'));
  void openSessionInHost(sessionId).then((result) => {
    if (disposed || token !== detailOpenToken) return;
    els.detailOpen.disabled = false;
    setMsg(els.detailOpenMsg, result.text, result.kind);
  });
}

// The Host reports the resolved theme and interface language (MiniMax Code 3.1.11+).
// Language changes only after a client restart, so one subscription is enough.
// The stored preference decides the language, so the first paint waits for it; a Host
// state that arrives before then is only recorded.
let preferencesReady = false;

function applyLanguage(tag) {
  const next = setLanguage(tag ?? hostTag() ?? navigator.language, prefs.language);
  root.lang = next;
  applyStaticText();
  document.title = t('app.title');
  petQuota?.translate();
  liveProgress?.translate();
  renderAll();
  renderNoticeTimeout();
  return next;
}

/** Rewrites the static copy in index.html; the HTML keeps the Chinese source text. */
function applyStaticText() {
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll('[data-i18n-attr]')) {
    for (const pair of node.dataset.i18nAttr.split(',')) {
      const [attr, key] = pair.split(':').map((part) => part.trim());
      if (attr && key) node.setAttribute(attr, t(key));
    }
  }
  refreshSegmentedLabels();
}

/** The tag MiniMax Code reported, or null before its first state. */
function hostTag() {
  return root.dataset.hostLanguage ?? null;
}

function rememberHostLanguage(tag) {
  if (typeof tag !== 'string' || !tag || tag === hostTag()) return false;
  root.dataset.hostLanguage = tag;
  return true;
}

function initHostUi() {
  if (typeof hostUi?.subscribe !== 'function') return;
  try {
    const subscription = hostUi.subscribe(({ theme, language }) => {
      if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
      if (rememberHostLanguage(language) && preferencesReady && prefs.language === 'auto') applyLanguage();
    }, { onError: (error) => console.warn('[pet] host_ui_unavailable:', errCode(error), error) });
    disposers.push(() => subscription?.dispose?.());
  } catch (error) {
    console.warn('[pet] host_ui_unavailable:', errCode(error), error);
  }
}

function setLanguagePreference(value) {
  if (!['auto', 'zh-Hans', 'en'].includes(value) || value === prefs.language) return;
  prefs.language = value;
  savePreferences({ language: value });
  applyLanguage();
  setMsg(els.languageMsg, value === 'auto'
    ? t('settings.languageFollows', { language: hostTag() ?? navigator.language })
    : t('settings.languageSet', { language: value }), 'ok');
}

// ---------------------------------------------------------------------------
// Window mode switching
// ---------------------------------------------------------------------------

function describeModeError(code, target) {
  const where = target === 'window' ? t('mode.whereWindow') : t('mode.wherePanel');
  switch (code) {
    case 'not_permitted':
      return t('mode.notPermitted');
    case 'busy':
      return t('mode.busy');
    case 'result_unknown':
      return t('mode.unknown', { where });
    default:
      return t('mode.failed', { code });
  }
}

async function initMode() {
  if (!modernHost && !host) {
    applyMode('standalone');
    return;
  }
  if (!win) {
    applyMode('inline');
    return;
  }
  try {
    const sub = win.onDidChangeState(onWindowState);
    disposers.push(() => sub?.dispose?.());
    onWindowState(await win.getState());
  } catch (error) {
    const code = errCode(error);
    console.error('[pet] window_state_unavailable:', code, error);
    applyMode('inline');
    setMsg(els.popoutMsg, t('mode.windowStateUnavailable', { code }), 'error');
  }
}

function onWindowState(state) {
  if (!state || (state.mode !== 'inline' && state.mode !== 'window')) {
    console.warn('[pet] unexpected_window_state:', state);
    return;
  }
  if (state.mode === 'window' && state.window) {
    const entering = app.mode !== 'window';
    app.winPos = { x: state.window.x, y: state.window.y };
    app.winBounds = state.window;
    if (app.mode !== 'window') app.clickThrough = state.window.clickThrough ?? null;
    if (entering) {
      const saved = prefs.windowPosition && savedTopLeft(prefs.windowPosition, deskHeight(prefs.scale));
      const token = ++app.positionRestoreToken;
      app.restoringPosition = true;
      app.awaitingPointer = true;
      applyMode('window');
      const isCurrent = () => !disposed && token === app.positionRestoreToken && app.mode === 'window';
      void restoreWindowPosition(win, saved, { isCurrent }).then(async (result) => {
        if (disposed || token !== app.positionRestoreToken || app.mode !== 'window') return;
        let restoredState = result.state;
        const size = { width: DESK_WIDTH, height: deskHeight(prefs.scale) };
        if (result.interactive && restoredState?.window) {
          // Restore first: the saved position may be on a different display. Check the work
          // area only after the Host settles there, including when the saved move was refused.
          const fitted = await fitWindowToScreen(win, {
            isCurrent, size, keepPetVisible: true,
            screenRect: () => ({ x: screen.availLeft, y: screen.availTop, width: screen.availWidth, height: screen.availHeight }),
          });
          if (!isCurrent()) return;
          if (fitted.cancelled) { applyMode('inline'); return; }
          if (fitted.state) restoredState = fitted.state;
          if (fitted.error) result.error = fitted.error;
          else if (result.error === 'not_permitted') result.error = null;
          // Older clients can lack usable work-area data. Preserve their existing size repair.
          if (fitted.error === 'screen_unavailable' && (restoredState.window.width !== size.width || restoredState.window.height !== size.height)) {
            try { restoredState = await win.update(size); }
            catch (error) { if (!isCurrent()) return; result.error = errCode(error); }
            if (!isCurrent()) return;
          }
        }
        if (restoredState) onWindowState(restoredState);
        if (!isCurrent()) return;
        app.clickThrough = result.interactive ? false : null;
        app.restoringPosition = false;
        if (result.error) showTransient(result.interactive
          ? t('mode.positionFailed', { code: result.error })
          : t('mode.interactionUnknown', { code: result.error }), 'error');
        else rememberPosition();
      });
      return;
    }
    if (!app.restoringPosition && !app.dragging) rememberPosition();
  }
  if (state.mode !== app.mode) applyMode(state.mode);
}

function rememberPosition() {
  if (!app.winPos || disposed || app.compacting || app.mode !== 'window') return;
  // Store the position in the original window coordinates, preserving the center and bottom edge.
  const bounds = app.winBounds;
  const position = bounds
    ? { x: Math.round(bounds.x + (bounds.width - LEGACY_DESK_WIDTH) / 2), y: Math.round(bounds.y + bounds.height - LEGACY_DESK_HEIGHT) }
    : { x: Math.round(app.winPos.x + (DESK_WIDTH - LEGACY_DESK_WIDTH) / 2), y: Math.round(app.winPos.y) };
  if (prefs.windowPosition?.x === position.x && prefs.windowPosition?.y === position.y) return;
  prefs.windowPosition = position;
  clearTimeout(app.positionTimer);
  app.positionTimer = setTimeout(() => { app.positionTimer = null; void savePreferences({ windowPosition: prefs.windowPosition }); }, 250);
}

function applyMode(mode) {
  const leavingWindow = app.mode === 'window' && mode !== 'window';
  if (leavingWindow) { app.hovered = false; animationGate?.invalidate(); }
  app.mode = mode;
  bellView = '';
  notificationTask = null;
  activitySource?.closeCard();
  syncAskWatches();
  app.workbenchOpen = false;
  app.workbenchNodded = false;
  app.compacting = false;
  app.workbenchRevision++;
  workbenchView?.close({ animate: false });
  root.classList.remove('workbench-open');
  if (mode !== 'window') { app.positionRestoreToken++; app.restoringPosition = false; app.awaitingPointer = false; }
  root.classList.toggle('mode-window', mode === 'window');
  root.classList.toggle('mode-inline', mode !== 'window');
  root.dataset.mode = mode;
  els.panel.hidden = mode === 'window';
  els.desk.hidden = mode !== 'window';

  closeMenu();
  cancelDrag();
  stopLook();
  renderDeskShortcuts();
  app.pointer = null;
  clearForwardingWatchdog();
  app.ctSafeHold = false;
  if (leavingWindow) app.clickThrough = null;

  if (mode === 'window') {
    warmDesktopDrag();
    els.deskPetSlot.append(els.sprite);
    els.sprite.tabIndex = 0;
    els.sprite.setAttribute('role', 'button');
    player?.setScale(prefs.scale);
    // The manifest opens the window click-through. Until forwarded moves are proven to reach this
    // page, start interactive so the pet can never come up unclickable and undraggable.
    if (!app.restoringPosition && app.ctForwarding !== 'verified') setClickThrough(false);
  } else {
    els.panelStage.append(els.sprite);
    els.sprite.removeAttribute('tabindex');
    els.sprite.setAttribute('role', 'img');
    player?.setScale(1);
  }
  renderAll();
}

function popOut() {
  if (!win) return;
  els.popoutBtn.disabled = true;
  setMsg(els.popoutMsg, t('app.popOutBusy'));
  app.modeSwitching = true;
  // Synchronous inside the click handler: mode changes need a user gesture.
  callBridge(() => win.update({ mode: 'window', width: DESK_WIDTH, height: deskHeight(prefs.scale) }))
    .then(
      (state) => {
        setMsg(els.popoutMsg, '');
        onWindowState(state);
      },
      (error) => {
        const code = errCode(error);
        console.warn('[pet] pop_out_failed:', code, error);
        setMsg(els.popoutMsg, describeModeError(code, 'window'), 'error');
      },
    )
    .finally(() => {
      app.modeSwitching = false;
      els.popoutBtn.disabled = false;
    });
}

function returnToPanel() {
  if (!win) return Promise.resolve(false);
  app.modeSwitching = true;
  return callBridge(() => win.update({ mode: 'inline' }))
    .then((state) => { onWindowState(state); return state?.mode === 'inline'; }, (error) => {
      const code = errCode(error);
      console.warn('[pet] return_to_panel_failed:', code, error);
      showTransient(describeModeError(code, 'inline'), 'error');
      return false;
    })
    .finally(() => {
      app.modeSwitching = false;
      refreshInteractivity();
    });
}

// ---------------------------------------------------------------------------
// Click-through + pointer tracking (window mode)
// ---------------------------------------------------------------------------

let opaqueFallbackLogged = false;
function isOverPet(x, y) {
  if (!app.pet) return false;
  try {
    return player.isOpaqueAt(x, y);
  } catch (error) {
    if (!opaqueFallbackLogged) {
      opaqueFallbackLogged = true;
      console.warn('[pet] is_opaque_failed (falling back to bounding box):', errCode(error), error);
    }
    return pointInRect(els.sprite.getBoundingClientRect(), x, y);
  }
}

function isOverOverlay(x, y) {
  return [els.bubble, els.notificationStack, els.quickbar, els.menu, els.workbench].some(
    (el) => !el.hidden && !el.inert && pointInRect(el.getBoundingClientRect(), x, y),
  );
}

function refreshInteractivity() {
  if (app.mode !== 'window' || !win || app.modeSwitching || app.restoringPosition || app.awaitingPointer) return;
  const p = app.pointer;
  // An open card owns only the pixels it covers, not the whole expanded window:
  // the transparent margin around it must keep forwarding clicks to what is below.
  // With no pointer sample (opened from the keyboard) the card must stay clickable.
  const interactive =
    app.dragging ||
    app.drag?.held ||
    app.menuOpen ||
    (p ? isOverPet(p.x, p.y) || isOverOverlay(p.x, p.y) : app.workbenchOpen || Boolean(bellView));
  setClickThrough(!interactive);
}

function setClickThrough(value) {
  if (value && (app.ctForwarding === 'broken' || app.ctSafeHold)) value = false;
  if (value === app.clickThrough) return;
  if (app.clickThrough === null && Date.now() < app.ctRetryAt) return;
  app.clickThrough = value;
  clearForwardingWatchdog();
  app.ctAppliedAt = 0;
  callBridge(() => win.update({ clickThrough: value })).then(
    () => {
      if (!value || app.clickThrough !== true || app.mode !== 'window') return;
      app.ctAppliedAt = performance.now();
      if (app.ctForwarding === 'unknown') armForwardingWatchdog();
    },
    (error) => {
      const code = errCode(error);
      console.warn('[pet] click_through_update_failed:', code, error);
      if (app.mode === 'window') {
        app.clickThrough = null;
        app.ctRetryAt = Date.now() + 1000;
      }
    },
  );
}

function armForwardingWatchdog() {
  const armPointer = app.pointer;
  app.ctWatchdog = setTimeout(() => {
    app.ctWatchdog = null;
    if (app.mode !== 'window' || app.clickThrough !== true) return;
    console.warn('[pet] click_through_unverified_reverted');
    app.ctSafeHold = true;
    app.ctRevertedAt = performance.now();
    app.ctRevertPointer = armPointer;
    setClickThrough(false);
  }, 1500);
}

function clearForwardingWatchdog() {
  if (app.ctWatchdog) clearTimeout(app.ctWatchdog);
  app.ctWatchdog = null;
}

/** Called for every document mousemove in window mode, before interactivity is recomputed. */
function noteForwardedMove(e) {
  if (
    app.ctForwarding === 'unknown' &&
    app.clickThrough === true &&
    app.ctAppliedAt > 0 &&
    e.timeStamp > app.ctAppliedAt
  ) {
    app.ctForwarding = 'verified';
    clearForwardingWatchdog();
    console.info('[pet] click_through_forwarding_verified');
  }
  if (!app.ctSafeHold) return;
  // First move after a watchdog revert. A quick move far from where the pointer was when
  // click-through turned on means the user kept moving and we saw none of it: forwarding failed.
  const p = app.ctRevertPointer;
  const quick = performance.now() - app.ctRevertedAt < 150;
  const far = p ? Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8 : true;
  app.ctSafeHold = false;
  if (!(quick && far)) return;
  app.ctFailures += 1;
  if (app.ctFailures >= 3) {
    app.ctForwarding = 'broken';
    console.warn('[pet] click_through_forwarding_unavailable');
    showTransient(t('desk.transientTimeout'), 'error');
  }
}

function insideDesk(x, y) {
  return pointInRect(els.desk.getBoundingClientRect(), x, y);
}

function onDocumentMouseMove(e) {
  if (app.mode !== 'window') return;
  if (app.restoringPosition) return;
  app.awaitingPointer = false;
  noteForwardedMove(e);
  if (app.dragging) {
    app.pointer = { x: e.clientX, y: e.clientY };
    return;
  }
  app.pointer = { x: e.clientX, y: e.clientY };
  if (deskPointerFrame !== null) return;
  deskPointerFrame = requestAnimationFrame(() => {
    deskPointerFrame = null;
    const point = app.pointer;
    if (disposed || app.mode !== 'window' || app.dragging || !point) return;
    if (!insideDesk(point.x, point.y)) {
      onPointerLeave();
      return;
    }
    syncQuickbar();
    refreshInteractivity();
    trackMenuHover(point.x, point.y);
    updateHoverJump();
    followPointer();
  });
}

function onPointerLeave() {
  if (app.mode !== 'window') return;
  if (deskPointerFrame !== null) cancelAnimationFrame(deskPointerFrame);
  deskPointerFrame = null;
  app.pointer = null;
  app.hovered = false;
  resetHoverJump();
  syncQuickbar();
  followPointer();
  refreshInteractivity(); // stays interactive while menu/drag force it
  if (app.menuOpen) armMenuClose();
}

// ---------------------------------------------------------------------------
// Look direction (v2) + idle liveliness
// ---------------------------------------------------------------------------

function resetHoverJump() {
  player?.stopHoverJump();
}

function updateHoverJump() {
  const point = app.pointer;
  // A question waiting for an answer keeps its pose, as it does against the pointer gaze.
  if (disposed || app.mode !== 'window' || !app.pet || !point || app.drag || app.menuOpen || document.hidden ||
      player.state === 'waiting' ||
      reducedMotion.matches || !pointInRect(els.sprite.getBoundingClientRect(), point.x, point.y)) {
    resetHoverJump();
    return;
  }
  if (player.pose === 'jumping' || !isOverPet(point.x, point.y)) return;
  stopLook();
  if (!player.wakeFromSleep()) player.playHoverJump();
}

function followPointer() {
  if (petNod || !app.pet || !player.supportsLook) return;
  const point = app.pointer;
  if (
    !point ||
    app.mode !== 'window' ||
    player.state === 'thinking' || player.state === 'typing' || player.state === 'waiting' ||
    (player.pose !== 'idle' && player.pose !== 'look') ||
    app.dragging ||
    app.drag?.held ||
    app.menuOpen ||
    reducedMotion.matches ||
    document.hidden
  ) {
    stopLook();
    return;
  }
  const r = els.sprite.getBoundingClientRect();
  const dx = point.x - (r.left + r.width / 2);
  const dy = point.y - (r.top + r.height / 2);
  if (Math.abs(dx) > r.width / 2 + LOOK_MARGIN || Math.abs(dy) > r.height / 2 + LOOK_MARGIN ||
      Math.hypot(dx, dy) <= LOOK_DEAD_ZONE) {
    stopLook();
    return;
  }
  let angle = (Math.atan2(dx, -dy) * 180) / Math.PI; // 0° = up, clockwise
  if (angle < 0) angle += 360;
  player.look(angle);
  app.looking = true;
}

function stopLook() {
  petNod?.cancel();
  petNod = undefined;
  if (!app.looking) return;
  app.looking = false;
  player?.look(null);
}

function noteInteraction() {
  // Deliberate interactions own transient animations; no random idle interruptions.
}

// ---------------------------------------------------------------------------
// Dragging
// ---------------------------------------------------------------------------

async function requestDesktopDrag(action, offset = {}) {
  try {
    const response = await fetch('/api/desktop-drag', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...offset }),
      keepalive: action === 'stop',
    });
    return response.ok && (await response.json()).ok === true;
  } catch {
    return false;
  }
}

function warmDesktopDrag() {
  if (!WINDOWS_DESKTOP || desktopDragReady || desktopDragWarm) return;
  desktopDragWarm = requestDesktopDrag('warm').then((ready) => { desktopDragReady = ready; })
    .finally(() => { desktopDragWarm = null; });
}

function onSpritePointerDown(e) {
  if (app.mode !== 'window' || app.restoringPosition || app.scaleChanging || e.button !== 0 || !app.pet) return;
  noteInteraction();
  if (app.menuOpen) closeMenu();
  e.preventDefault();
  try {
    els.sprite.setPointerCapture(e.pointerId);
  } catch (error) {
    console.warn('[pet] pointer_capture_failed:', errCode(error), error);
  }
  const startX = e.screenX;
  player.stopHoverJump();
  const drag = app.drag = {
    pointerId: e.pointerId,
    grabX: e.clientX,
    grabY: e.clientY,
    startX,
    active: false,
    held: false,
    dir: null,
    extreme: startX,
  };
  drag.holdTimer = setTimeout(() => {
    if (app.drag !== drag || drag.active || disposed) return;
    drag.held = true;
    stopLook();
    els.sprite.classList.add('is-held');
    void player.playDrag('held').catch(logError('play_held'));
    refreshInteractivity();
  }, HOLD_DELAY);
}

// Moves the window through the Host by a window-relative pointer offset, one confirmed step at a time.
function moveHostWindow(dx, dy, absoluteTarget = null) {
  if (!app.winPos || typeof win?.update !== 'function' || app.dragMove) return false;
  const origin = app.winPos;
  const x = absoluteTarget ? Math.round(absoluteTarget.x) : Math.round(origin.x + dx);
  const y = absoluteTarget ? Math.round(absoluteTarget.y) : Math.round(origin.y + dy);
  if (x === origin.x && y === origin.y) return false;
  // Wait for the Host's new bounds before using another window-relative pointer sample.
  const modeToken = app.positionRestoreToken;
  app.dragMove = callBridge(() => win.update({ x, y, width: DESK_WIDTH, height: deskHeight(prefs.scale) }))
    .then((state) => {
      if (!disposed && app.mode === 'window' && modeToken === app.positionRestoreToken) onWindowState(state);
    }).catch((error) => {
      if (errCode(error) !== 'not_permitted') console.warn('[pet] drag_move_failed:', errCode(error));
    }).finally(() => {
      app.dragMove = null;
      const release = app.pendingReleasePos;
      app.pendingReleasePos = null;
      if (release && !app.drag && !disposed && app.mode === 'window' && modeToken === app.positionRestoreToken) {
        moveHostWindow(0, 0, release);
      }
    });
  return true;
}

function onSpritePointerMove(e) {
  const d = app.drag;
  // Windows drags natively; a gesture whose helper could not start is moved by the Host instead.
  const hostDrag = !WINDOWS_DESKTOP || d?.hostDrag === true;
  if (!d || e.pointerId !== d.pointerId || app.scaleChanging || (hostDrag && app.dragMove)) return;
  const dx = e.clientX - d.grabX;
  const dy = e.clientY - d.grabY;
  d.lastDx = dx;
  d.lastDy = dy;
  if (!d.active) {
    if (Math.hypot(dx, dy) <= DRAG_THRESHOLD) return;
    clearTimeout(d.holdTimer);
    d.active = true;
    app.dragging = true;
    player.skipStretch();
    stopLook();
    renderDeskShortcuts();
    els.sprite.classList.add('is-dragging');
    refreshInteractivity();
    if (!hostDrag) {
      const limit = (offset) => Math.max(-512, Math.min(512, Math.round(offset)));
      void requestDesktopDrag('drag', { dx: limit(dx), dy: limit(dy) }).then((started) => {
        // A helper that answers after release only ignored a finished flick; the next drag tries again.
        if (started || app.drag !== d || disposed || app.mode !== 'window') return;
        if (typeof win?.update === 'function' && app.winPos) {
          d.hostDrag = true;
          moveHostWindow(d.lastDx, d.lastDy);
        } else showTransient(t('mode.positionFailed', { code: 'desktop_drag_unavailable' }), 'error');
      });
    }
  }
  if (!d.held) updateDragDirection(d, e.screenX);
  if (hostDrag) moveHostWindow(dx, dy);
}

function updateDragDirection(d, sx) {
  const before = d.dir;
  if (d.dir === 'right') {
    if (sx > d.extreme) d.extreme = sx;
    else if (d.extreme - sx > DIRECTION_HYSTERESIS) {
      d.dir = 'left';
      d.extreme = sx;
    }
  } else if (d.dir === 'left') {
    if (sx < d.extreme) d.extreme = sx;
    else if (sx - d.extreme > DIRECTION_HYSTERESIS) {
      d.dir = 'right';
      d.extreme = sx;
    }
  } else if (Math.abs(sx - d.startX) > DIRECTION_HYSTERESIS / 2) {
    d.dir = sx > d.startX ? 'right' : 'left';
    d.extreme = sx;
  }
  if (d.dir !== before) {
    player.playDrag(d.dir === 'right' ? 'running-right' : 'running-left').catch(logError('play_drag'));
  }
}

function finishDrag(e, cancelled) {
  const d = app.drag;
  if (!d || e.pointerId !== d.pointerId) return;
  clearTimeout(d.holdTimer);
  if (cancelled && d.active && WINDOWS_DESKTOP && !d.hostDrag) void requestDesktopDrag('stop');
  if (!cancelled && d.active) {
    if ((!WINDOWS_DESKTOP || d.hostDrag) && app.dragMove && app.winPos) {
      app.pendingReleasePos = { x: Math.round(app.winPos.x + (e.clientX - d.grabX)), y: Math.round(app.winPos.y + (e.clientY - d.grabY)) };
    } else onSpritePointerMove(e);
  }
  app.drag = null;
  try {
    if (els.sprite.hasPointerCapture(e.pointerId)) els.sprite.releasePointerCapture(e.pointerId);
  } catch (error) {
    console.warn('[pet] pointer_release_failed:', errCode(error), error);
  }
  els.sprite.classList.remove('is-dragging', 'is-held');
  if (d.active || d.held) player.resumeAfterDrag();
  if (d.active) {
    app.dragging = false;
    applyActivity();
    if (!app.dragMove) callBridge(() => win.getState()).then(onWindowState, logError('get_state_after_drag'));
  } else if (d.held) {
    applyActivity();
  } else if (!cancelled) {
    player.skipStretch();
    void openWorkbench('chat');
  }
  refreshInteractivity();
}

function cancelDrag() {
  app.pendingReleasePos = null;
  if (!app.drag && !app.dragging) return undefined;
  clearTimeout(app.drag?.holdTimer);
  const stopped = app.drag?.active && WINDOWS_DESKTOP && !app.drag.hostDrag ? requestDesktopDrag('stop') : app.dragMove;
  if (app.dragging || app.drag?.held) player?.resumeAfterDrag();
  app.drag = null;
  app.dragging = false;
  els.sprite.classList.remove('is-dragging', 'is-held');
  return stopped;
}

// ---------------------------------------------------------------------------
// Bubble / quick bar (window mode)
// ---------------------------------------------------------------------------

function showTransient(text, kind = 'info', sticky = false) {
  clearTimeout(app.transientTimer);
  app.transient = text ? { text, kind } : null;
  if (text && !sticky) {
    app.transientTimer = setTimeout(() => {
      app.transient = null;
      renderBubble();
    }, 4000);
  }
  renderBubble();
}

function renderBubble() {
  renderNotificationStack();
  if (app.workbenchOpen) {
    els.bubble.hidden = true;
    refreshInteractivity();
    return;
  }
  let title = '';
  let text = '';
  let kind = 'info';
  if (app.transient) {
    ({ text, kind } = app.transient);
  } else if (!app.pet && app.loadError) {
    text = app.loadError;
    kind = 'error';
  } else if (app.source === 'real' && app.availability !== 'ready') {
    text = availabilityText();
    kind = app.availability === 'connecting' ? 'info' : 'error';
  }
  if (app.source === 'demo') {
    title = t('tasks.demoTitle');
    text = statusText(app.demoStatus) ? t('tasks.demoStatus', { status: statusText(app.demoStatus) }) : '';
  }
  els.bubbleTitle.textContent = title;
  els.bubbleTitle.hidden = !title;
  els.bubbleText.textContent = text;
  els.bubble.dataset.kind = kind;
  els.bubble.tabIndex = text ? 0 : -1;
  els.bubble.setAttribute('aria-label', text
    ? (title ? t('desk.bubbleAriaTitle', { title, text }) : t('desk.bubbleAria', { text }))
    : t('desk.bubbleIdle'));
  els.bubble.hidden = !text || (!app.transient && !els.notificationStack.hidden);
  refreshInteractivity();
}

function stopNoticeTimer() {
  clearTimeout(noticeTimer);
  noticeTimer = null;
}

function armNoticeTimer(shown, options) {
  stopNoticeTimer();
  let next = Infinity;
  for (const item of shown) {
    if (noticePaused && item.displayStatus !== 'completed') continue;
    const remaining = noticeRemaining(item, options);
    if (remaining !== null) next = Math.min(next, remaining);
  }
  if (!Number.isFinite(next)) return;
  noticeTimer = setTimeout(() => {
    noticeTimer = null;
    renderBubble();
  }, Math.max(16, next));
}

function pauseNotices(paused) {
  if (paused === noticePaused) return;
  const now = Date.now();
  noticePaused = paused;
  if (paused) noticePauseAt = now;
  else {
    for (const item of notificationItems(reminders.getState().items)) {
      const key = noticeKey(item);
      const since = noticeShownAt.get(key);
      if (item.displayStatus !== 'completed' && Number.isFinite(since)) {
        noticeShownAt.set(key, since + Math.max(0, now - Math.max(noticePauseAt, since)));
      }
    }
    noticePauseAt = 0;
  }
  renderBubble();
}

function bellTasks() {
  const previews = notificationPreviews?.getState().previews ?? {};
  return buildBellTasks({ sessions: app.sessions, unread: liveProgress?.unread ?? [], reminderItems: reminders.getState().items,
    getProgress: (id) => liveProgress?.progress(id), getNotificationText: (row) => notificationText(row, previews),
    labels: { needsAnswer: t('status.needsAnswer'), running: t('status.runningText'), completed: t('desk.noticeCompleted') } });
}

function closeBellStack() {
  if (!bellView) return false;
  bellView = '';
  syncQuickbar();
  renderBubble();
  return true;
}

function openNoticeInHost(id, toStop = false) {
  if (app.availability !== 'ready') return;
  if (toStop && !app.sessions.some((row) => row.sessionId === id && row.status === 'running')) return;
  const completion = !toStop && liveProgress?.unread.find((row) => row.sessionId === id);
  void openSessionInHost(id).then((result) => {
    if (disposed) return;
    if (result.kind === 'error') {
      showTransient(result.text, 'error');
      return;
    }
    if (result.kind !== 'ok') return;
    // A newer turn of this chat may have started while the Host opened it; its reply is still unseen.
    const native = app.sessions.find((row) => row.sessionId === id);
    const active = activeUnreadCompletion(completion, native);
    if (!active) return;
    if (native?.liveCompleted) reminders.dismiss(id);
    liveProgress?.viewed(id, active.turnId);
    applyActivity();
  });
}

function createNoticeCard(id) {
  const node = document.createElement('div');
  node.className = 'pet-notice';
  node.dataset.sessionId = id;
  node.setAttribute('role', 'listitem');
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'pet-notice-open';
  const title = document.createElement('strong');
  const preview = document.createElement('span');
  preview.className = 'pet-notice-preview';
  open.append(title, preview);
  open.addEventListener('click', () => {
    if (node.dataset.expand === 'true') {
      bellView = 'expanded';
      syncQuickbar();
      renderBubble();
      els.noticeList.querySelector('.pet-notice-open')?.focus({ preventScroll: true });
    } else openTaskPreview(id);
  });
  const actions = document.createElement('span');
  actions.className = 'pet-notice-actions';
  const button = (className, text, action) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = className;
    element.textContent = text;
    element.addEventListener('click', action);
    actions.append(element);
  };
  button('pet-notice-action pet-notice-jump', '↵', () => openNoticeInHost(id));
  button('pet-notice-action pet-notice-stop', '■', () => openNoticeInHost(id, true));
  button('pet-notice-dismiss', '×', () => { reminders.dismiss(id); applyActivity(); });
  const count = document.createElement('span');
  count.className = 'pet-stack-count';
  count.setAttribute('aria-hidden', 'true');
  actions.append(count);
  node.append(open, actions);
  return node;
}

function animateNotice(node, leaving) {
  const resting = { opacity: 1, transform: 'translateY(0) scale(1)' };
  const tucked = { opacity: 0, transform: 'translateY(9px) scale(.94)' };
  return node.animate(leaving ? [resting, tucked] : [tucked, resting],
    { duration: leaving ? 155 : 190, easing: leaving ? 'ease-in' : 'ease-out', fill: leaving ? 'forwards' : 'none' });
}

function syncNoticeCards(nodes, animate) {
  const list = els.noticeList;
  const wanted = new Set(nodes);
  for (const node of [...list.children]) {
    if (wanted.has(node)) continue;
    if (!animate || node.dataset.automatic !== 'true') { node.remove(); continue; }
    if (node.dataset.leaving === 'true') continue;
    node.dataset.leaving = 'true';
    node.inert = true;
    node.getAnimations().forEach((animation) => animation.cancel());
    animateNotice(node, true).onfinish = () => {
      node.remove();
      if (!disposed) renderBubble();
    };
  }
  nodes.forEach((node, index) => {
    const entering = node.parentElement !== list;
    if (node.dataset.leaving === 'true') {
      node.getAnimations().forEach((animation) => animation.cancel());
      delete node.dataset.leaving;
    }
    if (list.children[index] !== node) list.insertBefore(node, list.children[index] || null);
    if (animate && entering) animateNotice(node, false);
  });
}

function layoutExpandedNotices(count) {
  const expanded = count > 0;
  els.desk.classList.toggle('show-all-notices', expanded);
  if (!expanded) return;
  const lower = app.workbenchOpen ? Math.max(100, Math.min(els.workbench.offsetHeight, 220)) : 48;
  const available = Math.max(40, els.desk.clientHeight - els.sprite.offsetHeight - lower - 24);
  const columns = expandedNoticeColumns({ count, availableHeight: available, availableWidth: els.notificationStack.clientWidth || undefined });
  els.desk.style.setProperty('--notice-lower-reserve', `${lower}px`);
  els.noticeList.style.setProperty('--notice-max-height', `${available}px`);
  els.noticeList.style.setProperty('--notice-columns', String(columns));
}

function renderNotificationStack() {
  const container = els.notificationStack;
  const list = els.noticeList;
  const all = notificationItems(reminders.getState().items);
  const now = Date.now();
  const ready = app.mode === 'window' && app.availability === 'ready' && !app.transient;
  const tasks = bellView ? bellTasks() : [];
  if (!tasks.length) bellView = '';
  const manual = Boolean(bellView);
  const keys = new Set(all.map(noticeKey));
  for (const key of noticeShownAt.keys()) if (!keys.has(key)) noticeShownAt.delete(key);
  if (ready) for (const key of keys) if (!noticeShownAt.has(key)) noticeShownAt.set(key, now);
  const timing = { shownAt: noticeShownAt, now, timeoutSeconds: prefs.noticeTimeout, pausedAt: noticePauseAt };
  const items = !ready ? [] : manual ? tasks : visibleNotices(all, timing);
  const expanded = manual && bellView === 'expanded';
  const stacked = !expanded && items.length > 1;
  const animate = ready && !manual && !reducedMotion.matches;
  container.classList.toggle('is-manual', manual);
  container.classList.toggle('is-expanded', expanded);
  if (ready && !manual) armNoticeTimer(items, timing); else stopNoticeTimer();
  const previews = notificationPreviews?.getState().previews ?? {};
  const existing = new Map([...list.children].map((node) => [node.dataset.noticeKey, node]));
  const nodes = (stacked ? items.slice(0, 3) : items).map((item, index) => {
    const key = manual ? item.sessionId : noticeKey(item);
    const node = existing.get(key) || createNoticeCard(item.sessionId);
    const [open, actions] = node.children;
    const [jump, stop, dismiss, count] = actions.children;
    const title = item.title || t('chat.untitled');
    const expand = stacked && index === 0;
    node.dataset.noticeKey = key;
    node.dataset.automatic = String(!manual);
    node.dataset.layer = String(stacked ? index : 0);
    node.dataset.expand = String(expand);
    node.inert = stacked && index > 0;
    node.dataset.status = item.displayStatus;
    open.children[0].textContent = title;
    open.children[1].textContent = markdownToPlainText(manual ? item.preview : notificationText(item, previews));
    open.setAttribute('aria-label', expand ? t('live.expandTasks', { count: items.length }) : t('desk.noticeView', { title }));
    count.hidden = !expand;
    count.textContent = expand ? String(items.length) : '';
    jump.hidden = stacked || !canOpenSession;
    jump.title = t('live.jumpTask', { title });
    jump.setAttribute('aria-label', jump.title);
    stop.hidden = stacked || !canOpenSession || item.displayStatus !== 'running';
    stop.title = t('live.stopInHost', { title });
    stop.setAttribute('aria-label', stop.title);
    dismiss.hidden = stacked || manual;
    dismiss.setAttribute('aria-label', t('desk.noticeClose', { title }));
    return node;
  });
  syncNoticeCards(nodes, animate);
  container.classList.toggle('is-stacked', stacked || (!expanded && list.children.length > 1));
  const visible = ready && list.children.length > 0;
  container.hidden = !visible;
  if (!visible && noticePaused) queueMicrotask(() => { if (!disposed && container.hidden) pauseNotices(false); });
  els.quickBell.setAttribute('aria-expanded', String(visible && manual));
  layoutExpandedNotices(visible && expanded ? items.length : 0);
}

function renderDeskShortcuts() {
  const desktop = app.mode === 'window';
  const available = desktop && !app.dragging && !app.menuOpen;
  const expanded = app.workbenchOpen && !els.workbench.hidden;
  const bellParent = expanded ? workbenchView?.progressSlot : els.quickbar;
  if (bellParent && els.quickBell.parentElement !== bellParent) {
    if (expanded) bellParent.insertBefore(els.quickBell, bellParent.lastElementChild);
    else bellParent.append(els.quickBell);
  }
  petQuota?.setActive(desktop && !document.hidden);
  liveProgress?.update(app.sessions.some((row) => row.status === 'running') ||
    reminders.getState().items.some((row) => row.displayStatus === 'error'), available);
  syncQuickbar();
}

function syncQuickbar(hideNow = false) {
  const available = app.mode === 'window' && !app.workbenchOpen && !app.dragging && !app.menuOpen;
  if (!available) {
    clearTimeout(shortcutHideTimer); shortcutHideTimer = undefined;
    els.quickbar.hidden = true;
    return;
  }
  const pointer = app.pointer;
  const focus = document.activeElement;
  const buttonFocused = focus?.matches(':focus-visible') && (els.quickbar.contains(focus) || focus === els.sprite);
  const overPet = pointer && isOverPet(pointer.x, pointer.y);
  let overShortcuts = false;
  if (pointer && !els.quickbar.hidden) {
    const rect = els.quickbar.getBoundingClientRect();
    const sprite = els.sprite.getBoundingClientRect();
    overShortcuts = pointer.x >= rect.left - 4 && pointer.x <= rect.right + 4 &&
      pointer.y >= sprite.bottom - 22 && pointer.y <= rect.bottom + 3;
  }
  if (bellView || app.hovered || overPet || overShortcuts || buttonFocused) {
    clearTimeout(shortcutHideTimer); shortcutHideTimer = undefined;
    els.quickbar.hidden = false;
    return;
  }
  if (hideNow) {
    clearTimeout(shortcutHideTimer); shortcutHideTimer = undefined;
    els.quickbar.hidden = true;
  } else if (!els.quickbar.hidden && shortcutHideTimer === undefined) {
    shortcutHideTimer = setTimeout(() => { shortcutHideTimer = undefined; syncQuickbar(true); refreshInteractivity(); }, 210);
  }
}

// ---------------------------------------------------------------------------
// Context menu (window mode)
// ---------------------------------------------------------------------------

const MENU_TITLES = {
  root: 'desk.menu',
  demo: 'desk.menuDemoTitle',
  sessions: 'desk.menuAllTasks',
  pets: 'desk.menuPets',
  scale: 'desk.menuScale',
};

function menuModel(view) {
  if (view === 'demo') {
    return [
      ...DEMO_ORDER.map((s) => ({
        label: statusLabel(s),
        role: 'menuitemradio',
        checked: app.demoStatus === s,
        run: () => setDemoStatus(s),
      })),
    ];
  }
  if (view === 'sessions') {
    if (!app.sessions.length) return [{ label: t('desk.menuEmptySessions'), disabled: true }];
    return app.sessions.map((s) => ({
      label: s.title,
      detail: statusLabel(s.status),
      disabled: false,
      run: () => selectSession(s.sessionId, showTransient),
    }));
  }
  if (view === 'pets') {
    if (!app.pets.length) return [{ label: t('desk.menuEmptyPets'), disabled: true }];
    return app.pets.map((p) => ({
      label: p.displayName,
      detail: `v${p.version}`,
      role: 'menuitemradio',
      checked: app.pet?.id === p.id,
      run: () => selectPet(p.id),
    }));
  }
  if (view === 'scale') {
    return SCALES.map((s) => ({
      label: t(s.key),
      role: 'menuitemradio',
      checked: prefs.scale === s.value,
      run: () => setScale(s.value),
    }));
  }
  return [
    app.source === 'demo' && { label: t('desk.menuDemo'), submenu: 'demo' },
    app.source === 'real' && app.availability === 'ready' && { label: t('desk.menuAllTasks'), run: () => { void openWorkbench('tasks'); } },
    app.source === 'real' && app.availability !== 'ready' && { label: t('desk.menuReconnect'), run: () => { void activitySource?.refresh(); } },
    { label: t('desk.menuPets'), submenu: 'pets' },
    { label: t('desk.menuScale'), submenu: 'scale' },
    win && { label: t('desk.menuCollapse'), run: returnToPanel },
  ].filter(Boolean);
}

function menuButton(item) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'menu-item';
  b.tabIndex = -1;
  b.setAttribute('role', item.role ?? 'menuitem');
  if (item.role === 'menuitemradio' || item.role === 'menuitemcheckbox') {
    b.setAttribute('aria-checked', String(Boolean(item.checked)));
  }
  if (item.submenu) b.setAttribute('aria-haspopup', 'menu');
  if (item.disabled) b.setAttribute('aria-disabled', 'true');

  const mark = document.createElement('span');
  mark.className = 'mi-mark';
  mark.setAttribute('aria-hidden', 'true');
  mark.textContent = item.back ? '‹' : item.checked ? '✓' : '';
  const label = document.createElement('span');
  label.className = 'mi-label';
  label.textContent = item.label;
  b.append(mark, label);
  if (item.detail) {
    const detail = document.createElement('span');
    detail.className = 'mi-detail';
    detail.textContent = item.detail;
    b.append(detail);
  }
  if (item.submenu) {
    const arrow = document.createElement('span');
    arrow.className = 'mi-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '›';
    b.append(arrow);
  }
  b.addEventListener('click', () => activateMenuItem(item));
  menuItemByButton.set(b, item);
  return b;
}

function activateMenuItem(item) {
  if (item.disabled) return;
  if (item.back) {
    goMenu('root');
    return;
  }
  if (item.submenu) {
    goMenu(item.submenu);
    return;
  }
  // Runs synchronously inside the click/keydown, so gesture-gated bridge calls stay valid.
  // Run before closing: returnToPanel sets modeSwitching first, so closing does not queue a
  // clickThrough patch that would race the mode switch (inline_mode).
  item.run();
  closeMenu();
}

function goMenu(view) {
  app.menuView = view;
  renderMenu(0);
}

function renderMenu(focusIndex = 0) {
  const nodes = [];
  if (app.menuView !== 'root') nodes.push(menuButton({ label: t('desk.menuBack'), back: true }));
  for (const item of menuModel(app.menuView)) nodes.push(menuButton(item));
  els.menu.replaceChildren(...nodes);
  els.menu.setAttribute('aria-label', t(MENU_TITLES[app.menuView] ?? 'desk.menu'));
  els.menu.hidden = false;
  positionMenu();
  const buttons = menuButtons();
  buttons[clamp(focusIndex, 0, buttons.length - 1)]?.focus({ preventScroll: true });
  refreshInteractivity();
}

function renderMenuIfOpen() {
  if (!app.menuOpen) return;
  const buttons = menuButtons();
  const index = Math.max(0, buttons.indexOf(document.activeElement));
  if (app.menuView === 'demo' && app.source !== 'demo') app.menuView = 'root';
  if (app.menuView === 'sessions' && app.source !== 'real') app.menuView = 'root';
  renderMenu(index);
}

function menuButtons() {
  return [...els.menu.querySelectorAll('.menu-item')];
}

function positionMenu() {
  const desk = els.desk.getBoundingClientRect();
  els.menu.style.left = '0px';
  els.menu.style.top = '0px';
  const m = els.menu.getBoundingClientRect();
  const left = clamp(app.menuAnchor.x - desk.left - 8, 4, Math.max(4, desk.width - m.width - 4));
  const top = clamp(app.menuAnchor.y - desk.top - 8, 4, Math.max(4, desk.height - m.height - 4));
  els.menu.style.left = `${Math.round(left)}px`;
  els.menu.style.top = `${Math.round(top)}px`;
}

function openMenu(x, y) {
  if (app.mode !== 'window') return;
  noteInteraction();
  stopLook();
  disarmMenuClose();
  app.menuOpen = true;
  renderDeskShortcuts();
  app.menuView = 'root';
  app.menuAnchor = { x, y };
  renderMenu(0);
}

function closeMenu({ restoreFocus = false } = {}) {
  if (!app.menuOpen) return;
  app.menuOpen = false;
  renderDeskShortcuts();
  disarmMenuClose();
  els.menu.hidden = true;
  els.menu.replaceChildren();
  if (restoreFocus) els.sprite.focus({ preventScroll: true });
  refreshInteractivity();
}

function trackMenuHover(x, y) {
  if (!app.menuOpen) return;
  if (pointInRect(els.menu.getBoundingClientRect(), x, y)) disarmMenuClose();
  else armMenuClose();
}
function armMenuClose() {
  if (!app.menuCloseTimer) app.menuCloseTimer = setTimeout(() => closeMenu(), 1500);
}
function disarmMenuClose() {
  clearTimeout(app.menuCloseTimer);
  app.menuCloseTimer = null;
}

function onMenuKeyDown(e) {
  const buttons = menuButtons();
  const i = buttons.indexOf(document.activeElement);
  const focusAt = (n) => buttons[(n + buttons.length) % buttons.length]?.focus({ preventScroll: false });
  const item = menuItemByButton.get(document.activeElement);
  switch (e.key) {
    case 'ArrowDown':
      focusAt(i + 1);
      break;
    case 'ArrowUp':
      focusAt(i < 0 ? -1 : i - 1);
      break;
    case 'Home':
      focusAt(0);
      break;
    case 'End':
      focusAt(-1);
      break;
    case 'ArrowRight':
      if (item?.submenu) goMenu(item.submenu);
      break;
    case 'ArrowLeft':
    case 'Backspace':
      if (app.menuView !== 'root') goMenu('root');
      break;
    case 'Escape':
    case 'Tab':
      closeMenu({ restoreFocus: true });
      break;
    default:
      return;
  }
  e.preventDefault();
  e.stopPropagation();
}

// ---------------------------------------------------------------------------
// Pets: list, select, delete
// ---------------------------------------------------------------------------

async function readErrorBody(res) {
  try {
    const body = await res.json();
    return { code: body?.error || `http_${res.status}`, message: body?.message || '' };
  } catch (error) {
    console.warn('[pet] error_body_not_json:', res.status, error);
    return { code: `http_${res.status}`, message: '' };
  }
}

async function refreshPets() {
  let res;
  try {
    res = await fetch('/api/pets', { cache: 'no-store' });
  } catch (error) {
    throw Object.assign(new Error(t('appearance.readListFailed')), { code: 'pets_list_unreachable', cause: error });
  }
  if (!res.ok) {
    const { code, message } = await readErrorBody(res);
    throw Object.assign(new Error(message || t('appearance.readListFailed')), { code });
  }
  const body = await res.json();
  app.pets = Array.isArray(body?.pets) ? body.pets : [];
  app.spriteUrls.clear();
  renderGallery();
  renderMenuIfOpen();
  resolveThumbs();
}

async function resolveThumbs() {
  const results = await Promise.allSettled(
    app.pets.map(async (pet) => {
      const jsonUrl = new URL(pet.petJsonUrl, location.href);
      const res = await fetch(jsonUrl, { cache: 'no-store' });
      if (!res.ok) throw Object.assign(new Error(`pet.json HTTP ${res.status}`), { code: 'thumb_pet_json_unreadable' });
      const json = await res.json();
      app.spriteUrls.set(pet.id, new URL(json.spritesheetPath, jsonUrl).href);
    }),
  );
  results.forEach((r, i) => {
    if (r.status === 'rejected') console.warn('[pet] thumb_failed:', app.pets[i]?.id, errCode(r.reason), r.reason);
  });
  renderGallery();
}

async function selectPet(id) {
  const summary = app.pets.find((p) => p.id === id);
  if (!summary) {
    showLoadError({ code: 'pet_not_found', message: t('appearance.missingId', { id }) });
    return 'failed';
  }
  const token = ++app.selectToken;
  let result = 'selected';
  setMsg(els.galleryMsg, t('appearance.loadingPet', { name: summary.displayName }));
  try {
    const loaded = await loadPet(new URL(summary.petJsonUrl, location.href).href);
    if (token !== app.selectToken) return 'superseded';
    stopLook();
    app.pet = loaded;
    app.petSummary = summary;
    player.setPet(loaded);
    animationGate?.invalidate(); applyActivity();
    prefs.petId = id;
    savePreferences({ petId: id });
    showLoadError(null);
    setMsg(els.galleryMsg, '');
  } catch (error) {
    if (token !== app.selectToken) return 'superseded';
    showLoadError(error, summary.displayName);
    setMsg(els.galleryMsg, '');
    result = 'failed';
  }
  renderAll();
  return result;
}

function showLoadError(error, name) {
  if (!error) {
    app.loadError = null;
    els.loadError.hidden = true;
    els.loadError.textContent = '';
    renderBubble();
    return;
  }
  const code = errCode(error);
  const detail = error.message && error.message !== code ? `：${error.message}` : '';
  const text = t('appearance.loadFailedDetail', { name: name ? `「${name}」` : '', code, detail });
  console.error('[pet] load_failed:', code, error);
  app.loadError = text;
  els.loadError.textContent = text;
  els.loadError.hidden = false;
  if (app.mode === 'window' && app.pet) showTransient(text, 'error');
  renderBubble();
}

async function deletePet(pet) {
  if (!window.confirm(t('appearance.confirmDelete', { name: pet.displayName }))) {
    setMsg(els.galleryMsg, t('appearance.deleteCancelled'));
    return;
  }
  setMsg(els.galleryMsg, t('appearance.deleting', { name: pet.displayName }));
  try {
    const res = await fetch(`/api/pets/${encodeURIComponent(pet.id)}`, { method: 'DELETE' });
    if (!res.ok) {
      const { code, message } = await readErrorBody(res);
      setMsg(els.galleryMsg, t('appearance.deleteFailed', { code, detail: message ? `：${message}` : '' }), 'error');
      return;
    }
    await refreshPets();
    setMsg(els.galleryMsg, t('appearance.deleted', { name: pet.displayName }), 'ok');
    if (app.pet?.id === pet.id || prefs.petId === pet.id) {
      const next = app.pets[0];
      if (next) await selectPet(next.id);
    }
  } catch (error) {
    const code = errCode(error);
    console.error('[pet] delete_failed:', code, error);
    setMsg(els.galleryMsg, t('appearance.deleteFailed', { code, detail: '' }), 'error');
  }
}

function setScale(value) {
  const intent = ++scaleIntent;
  // Geometry stays with the size setting until its bounds and preference agree.
  app.scaleChanging = true;
  const stopped = cancelDrag();
  const current = () => !disposed && intent === scaleIntent;
  scaleUpdates = scaleUpdates.then(async () => {
    if (stopped) await stopped;
    if (!current()) return;
    if (app.workbenchOpen) await closeWorkbench();
    if (!current()) return;
    if (app.mode === 'window') {
      // Keep the pet centered above the same bottom edge as the window changes size.
      const previousBounds = app.winBounds
        ? { x: app.winBounds.x, y: app.winBounds.y, width: app.winBounds.width, height: app.winBounds.height }
        : null;
      const height = deskHeight(value);
      const patch = { width: DESK_WIDTH, height };
      if (previousBounds) {
        patch.x = Math.round(previousBounds.x + (previousBounds.width - DESK_WIDTH) / 2);
        patch.y = Math.round(previousBounds.y + previousBounds.height - height);
      }
      let state = null;
      try { state = await win.update(patch); }
      catch (error) {
        if (!current()) return;
        renderScale();
        showTransient(t('mode.resizeFailed', { code: errCode(error) }), 'error');
        return;
      }
      if (!current()) return;
      if (state) onWindowState(state);
      // The Host only requires the transparent window to overlap a display.
      // Fit its whole content area before shrinking so opaque pet pixels remain reachable.
      const result = await fitWindowToScreen(win, {
        screenRect: () => ({ x: screen.availLeft, y: screen.availTop, width: screen.availWidth, height: screen.availHeight }),
        isCurrent: () => current() && app.mode === 'window',
      });
      if (!current() || result.cancelled) return;
      if (result.error) {
        if (previousBounds && [previousBounds.x, previousBounds.y, previousBounds.width, previousBounds.height].every(Number.isFinite)) {
          try {
            const restored = await win.update(previousBounds);
            if (current() && restored) onWindowState(restored);
          } catch { /* Preserve the original fit error report below. */ }
        }
        if (!current()) return;
        renderScale();
        showTransient(t('mode.resizeFailed', { code: result.error }), 'error');
        return;
      }
      if (result.state) onWindowState(result.state);
      player.setScale(value);
      if (app.menuOpen) positionMenu();
      refreshInteractivity();
    }
    prefs.scale = value;
    savePreferences({ scale: value });
    renderScale();
  }).catch(logError('scale_update')).finally(() => {
    if (intent === scaleIntent) app.scaleChanging = false;
  });
  return scaleUpdates;
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

function resetImport() {
  importState.generation++;
  clearInterval(importState.cycleTimer);
  importState.player?.destroy();
  if (importState.blobUrl) URL.revokeObjectURL(importState.blobUrl);
  Object.assign(importState, {
    petJson: null,
    file: null,
    blobUrl: null,
    loaded: null,
    player: null,
    cycleTimer: null,
    errors: [],
    busy: false,
  });
  els.importSprite.removeAttribute('style');
  els.importPreview.hidden = true;
  els.importErrors.replaceChildren();
  els.importStateText.textContent = '';
}

function renderImportErrors() {
  els.importErrors.replaceChildren(
    ...importState.errors.map(({ code, message }) => {
      const li = document.createElement('li');
      const c = document.createElement('code');
      c.textContent = code;
      li.append(c, ` ${message}`);
      return li;
    }),
  );
  els.importConfirm.disabled = importState.busy || importState.errors.length > 0 || !importState.loaded;
  els.importPick.disabled = importState.busy;
  els.importInput.disabled = importState.busy;
  els.importCancel.disabled = importState.busy;
  if (els.importBack) els.importBack.disabled = importState.busy;
}

function precheckImport(petJson, file) {
  const errs = [];
  if (typeof petJson.id !== 'string' || !ID_RE.test(petJson.id)) {
    errs.push({ code: 'invalid_id', message: t('import.invalidId') });
  } else if (app.pets.some((p) => p.id === petJson.id && p.source === 'bundled')) {
    errs.push({ code: 'bundled_conflict', message: t('import.bundledConflict') });
  }
  if (typeof petJson.displayName !== 'string' || petJson.displayName.length < 1 || petJson.displayName.length > 80) {
    errs.push({ code: 'invalid_pet_json', message: t('import.displayNameRange') });
  }
  if (petJson.description != null && (typeof petJson.description !== 'string' || petJson.description.length > 300)) {
    errs.push({ code: 'invalid_pet_json', message: t('import.descriptionRange') });
  }
  if (!/^[^/\\]+\.(webp|png)$/.test(petJson.spritesheetPath)) {
    errs.push({ code: 'invalid_sprite_name', message: t('import.spriteNameRule') });
  }
  if (Math.ceil(file.size / 3) * 4 + 4096 > IMPORT_BODY_LIMIT) {
    errs.push({ code: 'payload_too_large', message: t('import.tooLarge') });
  }
  return errs;
}

async function handleImportFiles(fileList) {
  if (importState.busy) return;
  resetImport();
  const generation = importState.generation;
  const current = () => !disposed && generation === importState.generation;
  setMsg(els.importMsg, '');
  const files = [...fileList];
  const jsons = files.filter((f) => /\.json$/i.test(f.name));
  if (jsons.length !== 1) {
    setMsg(
      els.importMsg,
      jsons.length === 0
        ? t('import.noJson')
        : t('import.tooManyJson'),
      'error',
    );
    return;
  }
  let petJson;
  try {
    petJson = JSON.parse(await jsons[0].text());
  } catch (error) {
    if (!current()) return;
    console.warn('[pet] import_pet_json_unreadable:', error);
    setMsg(els.importMsg, t('import.unreadableJson'), 'error');
    return;
  }
  if (!current()) return;
  if (!petJson || typeof petJson !== 'object' || Array.isArray(petJson) || typeof petJson.spritesheetPath !== 'string') {
    setMsg(els.importMsg, t('import.noSpritesheetPath'), 'error');
    return;
  }
  const spriteName = basename(petJson.spritesheetPath);
  const file = files.find((f) => f.name === spriteName);
  if (!file) {
    setMsg(els.importMsg, t('import.noSprite', { name: spriteName }), 'error');
    return;
  }

  importState.petJson = petJson;
  importState.file = file;
  importState.blobUrl = URL.createObjectURL(file);
  importState.errors = precheckImport(petJson, file);
  els.importName.textContent = petJson.displayName || petJson.id || t('import.unnamed');
  els.importMeta.textContent = t('import.meta', { id: petJson.id ?? '—', file: file.name, kb: Math.round(file.size / 1024) });
  els.importPreview.hidden = false;
  els.importStateText.textContent = t('import.checking');
  renderImportErrors();

  const blobUrl = importState.blobUrl;
  try {
    const loaded = await loadPetFromParts(petJson, blobUrl);
    if (!current() || importState.blobUrl !== blobUrl) return;
    importState.loaded = loaded;
    els.importMeta.textContent += t('import.metaVersion', { version: loaded.version, looks: loaded.version === 2 ? t('appearance.looks') : '' });
    startImportPreview(loaded);
  } catch (error) {
    if (!current() || importState.blobUrl !== blobUrl) return;
    const code = errCode(error);
    console.warn('[pet] import_preview_failed:', code, error);
    importState.errors.push({ code, message: error?.message && error.message !== code ? error.message : t('import.previewFailed') });
    els.importStateText.textContent = '';
  }
  renderImportErrors();
}

function startImportPreview(loaded) {
  const preview = new SpritePlayer(els.importSprite, { scale: 0.75 });
  preview.setReducedMotion(reducedMotion.matches);
  preview.setPet(loaded);
  importState.player = preview;
  let i = 0;
  const step = () => {
    const state = STATES[i % STATES.length];
    i++;
    preview.play(state, { loop: true }).catch(logError('import_preview_play'));
    els.importStateText.textContent = t('import.previewState', { state, index: ((i - 1) % STATES.length) + 1, total: STATES.length });
  };
  step();
  importState.cycleTimer = setInterval(step, 1200);
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result);
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () => reject(Object.assign(new Error(t('import.spriteUnreadable')), { code: 'sprite_unreadable', cause: reader.error }));
    reader.readAsDataURL(file);
  });
}

async function postPet(body) {
  const res = await fetch('/api/pets', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  let data = null;
  try {
    data = await res.json();
  } catch (error) {
    console.warn('[pet] import_response_not_json:', res.status, error);
  }
  return { res, data };
}

async function confirmImport() {
  const { petJson, file } = importState;
  if (!petJson || !file || !importState.loaded || importState.errors.length || importState.busy) return;
  let generation = importState.generation;
  let saved = false;
  const current = () => !disposed && generation === importState.generation;
  importState.busy = true;
  renderImportErrors();
  setMsg(els.importMsg, t('import.sessionBusy'));
  try {
    const base64 = await fileToBase64(file);
    if (!current()) return;
    const payload = { petJson, spritesheet: { fileName: file.name, base64 } };
    let { res, data } = await postPet(payload);
    if (!current()) return;
    if (res.status === 409 && data?.error === 'pet_exists') {
      if (!window.confirm(t('import.alreadyExists', { id: petJson.id }))) {
        setMsg(els.importMsg, t('import.cancelledKept'));
        return;
      }
      ({ res, data } = await postPet({ ...payload, replace: true }));
      if (!current()) return;
    }
    if (!res.ok) {
      const code = data?.error || `http_${res.status}`;
      setMsg(els.importMsg, t('import.failed', { code, detail: data?.message ? `：${data.message}` : '' }), 'error');
      return;
    }
    const newId = data?.pet?.id ?? petJson.id;
    saved = true;
    resetImport();
    generation = importState.generation;
    importState.busy = true;
    renderImportErrors();
    await refreshPets();
    if (!current()) return;
    const selection = await selectPet(newId);
    if (!current()) return;
    if (selection === 'failed') {
      const message = t('import.loadFailedAfterImport');
      setMsg(els.importMsg, message, 'error');
      setMsg(els.galleryMsg, message, 'error');
      return;
    }
    if (selection !== 'selected' || app.pet?.id !== newId) {
      setMsg(els.importMsg, t('import.keptSelection'), 'ok');
      return;
    }
    panelNavigation?.completeImport();
    const message = t('import.success', { name: data?.pet?.displayName ?? newId });
    setMsg(els.importMsg, message, 'ok');
    setMsg(els.galleryMsg, message, 'ok');
  } catch (error) {
    if (!current()) return;
    const code = errCode(error);
    console.error('[pet] import_failed:', code, error);
    setMsg(els.importMsg, saved
      ? t('import.listFailedAfterImport', { code })
      : t('import.failedCode', { code }), 'error');
  } finally {
    if (current()) { importState.busy = false; renderImportErrors(); }
  }
}

// ---------------------------------------------------------------------------
// Rendering (inline panel)
// ---------------------------------------------------------------------------

function renderAll() {
  renderDataAccess();
  renderHeader();
  renderVisibleActivity();
  renderScale();
  renderNoticeTimeout();
  renderLanguage();
  renderGallery();
}

function renderHeader() {
  const pet = app.pet;
  els.petName.textContent = pet?.displayName ?? (app.loadError ? t('appearance.loadFailed') : t('appearance.loading'));
  els.petDesc.textContent = pet?.description ?? '';
  els.versionBadge.hidden = !pet;
  els.versionBadge.textContent = pet?.version === 2 ? t('appearance.v2') : 'v1';
  const sourceLabel = app.source === 'demo' ? t('availability.demo') : app.availability === 'ready' ? t('availability.real') : app.availability === 'connecting' ? t('availability.connectingShort') : app.availability === 'not_permitted' ? t('availability.notPermittedShort') : t('availability.unavailableShort');
  els.sourceBadge.textContent = sourceLabel;
  els.sourceBadge.dataset.source = app.source;
  els.popoutBtn.hidden = !win || app.mode === 'window';

  let note = '';
  if (app.mode === 'standalone') {
    note = t('app.hostNote.browser');
  } else if (!win) {
    note = t('app.hostNote.noWindow');
  }
  els.hostNote.textContent = note;
  els.hostNote.hidden = !note;
}

function renderActivityUI() {
  const a = activity();
  const real = app.source === 'real';
  els.demoControls.hidden = real;
  const available = real && app.availability === 'ready';
  panelNavigation?.update({ reminderCount: reminders.getState().items.length, availability: app.availability });
  els.taskConnection.hidden = available || !real;
  if (!available && real) setMsg(els.taskConnection, t('availability.reconnectHint', { text: availabilityText() }), app.availability === 'connecting' ? 'info' : 'error');
  els.sessionList.hidden = !available;
  els.activityRetry.hidden = !real || available;
  if (available) {
    const coverage = askObserver?.getState();
    els.activityNote.textContent = t('tasks.coverage', { watching: coverage?.watchingIds.length ?? 0, running: coverage?.runningCount ?? 0 });
    renderSessionList(a.session);
  } else if (real) {
    els.activityNote.textContent = availabilityText();
    els.sessionList.replaceChildren();
  } else {
    els.activityNote.textContent = t('tasks.demoHint');
    syncSegmented(els.demoStatus, app.demoStatus);
  }
  els.aggregateCounts.textContent = available ? aggregateText(app.aggregate?.counts, localeFor()) : '';
  els.clearCompleted.hidden = !available || !app.aggregate?.counts.completed;
  renderReminders();
  const text = real && !available ? availabilityText() : a.session?.needsAnswer ? t('status.needsAnswer') : a.session || !real ? statusText(a.status) || t('status.idleNow') : t('tasks.noCurrent');
  els.panelStatus.textContent = a.session?.needsAnswer ? t('status.needsAnswerFor', { title: a.session.title }) : a.session && statusText(a.status) ? `「${a.session.title}」${text}` : text;
  renderDetail();
  renderSpriteActivityLabel(a);
}

function renderSpriteActivityLabel(a = activity()) {
  const name = app.pet?.displayName ?? t('desk.pet');
  const stateLabel = a.session?.needsAnswer ? t('status.needsAnswer') : statusLabel(a.status) || sourceLabelForActivity();
  els.sprite.setAttribute('aria-label', app.mode === 'window'
    ? t('desk.petAriaWindow', { name, state: stateLabel }) : t('desk.petAria', { name, state: stateLabel }));

}

function sourceLabelForActivity() { return app.availability === 'connecting' ? t('availability.connectingShort') : app.availability === 'not_permitted' ? t('availability.readNotPermitted') : t('availability.sessionUnavailable'); }

function renderSessionList(current) {
  const focusedId = els.sessionList.contains(document.activeElement) ? document.activeElement?.dataset?.sessionId : null;
  const scrollTop = els.sessionList.scrollTop;
  const items = app.sessions.map((s) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'session-row';
    btn.dataset.sessionId = s.sessionId;
    btn.disabled = false;
    const title = document.createElement('span');
    title.className = 'session-title';
    title.textContent = s.title;
    title.title = s.title;
    const pill = document.createElement('span');
    pill.className = 'pill';
    const displayStatus = taskStatus(s);
    pill.dataset.status = displayStatus === 'needs_answer' ? 'needs_input' : displayStatus;
    pill.textContent = s.needsAnswer ? t('status.needsAnswer') : statusLabel(displayStatus);
    btn.append(title);
    if (current?.sessionId === s.sessionId) {
      const tag = document.createElement('span');
      tag.className = 'session-current';
      tag.textContent = t('status.currentHint');
      btn.append(tag);
    }
    btn.append(pill);
    if (app.selectedSessionId === s.sessionId) btn.setAttribute('aria-current', 'true');
    btn.setAttribute('aria-label', t('tasks.sessionRow', { title: s.title, status: pill.textContent }));
    btn.addEventListener('click', () => selectSession(s.sessionId, (t, k) => setMsg(els.sessionMsg, t, k)));
    li.append(btn);
    return li;
  });
  if (!items.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = t('tasks.noSessions');
    items.push(li);
  }
  els.sessionList.replaceChildren(...items);
  els.sessionList.scrollTop = scrollTop;
  if (focusedId) els.sessionList.querySelector(`[data-session-id="${CSS.escape(focusedId)}"]`)?.focus();
}

function renderDetail() {
  const detail = app.detail;
  const session = app.sessions.find((row) => row.sessionId === app.selectedSessionId);
  const needsAnswer = session?.needsAnswer;
  els.detailTitle.textContent = detail?.title || t('tasks.summary');
  const status = taskStatus(session) || taskStatus(detail);
  els.detailStatus.textContent = needsAnswer ? t('status.needsAnswer') : detail ? statusLabel(status) : '—';
  els.detailTime.textContent = detail ? new Date(detail.updatedAtMs).toLocaleString(localeFor()) : '—';
  els.detailError.textContent = detail?.error || app.detailError || '';
  els.detailError.hidden = !els.detailError.textContent;
  const reply = needsAnswer ? t('status.needsAnswer') : detail?.lastAssistantText || '';
  // The reply is markdown; renderMarkdown keeps the DOM when the text is unchanged,
  // so a background refresh cannot disturb the reading position.
  // Deliverable cards open the conversation, like the detail's own open button.
  renderMarkdown(els.detailReply, reply, { sessionId: canOpenSession && app.availability === 'ready' ? app.selectedSessionId : undefined,
    onOpenSession: canOpenSession ? openSelectedSession : undefined });
  if (panelDetailId !== app.selectedSessionId) { els.detailReply.scrollTop = 0; panelDetailId = app.selectedSessionId; }
  renderDetailOpen(needsAnswer);
  if (session && detail?.sessionId === session.sessionId) markPanelDetailRead(session, detail);
  els.detailNote.textContent = app.source === 'demo' ? t('tasks.demoNote')
    : app.availability !== 'ready' ? availabilityText()
      : session?.provisional && detail?.lastAssistantText ? t('tasks.recentUnconfirmed')
      : app.detailLoading ? (detail ? t('tasks.replyUpdating') : t('tasks.replyLoading')) : !detail ? t('tasks.selectHint')
        : needsAnswer ? (canOpenSession ? t('tasks.answerNextOpen') : t('tasks.answerNextChat'))
          : detail.lastAssistantText ? t('tasks.replyNote', { next: canOpenSession ? t('tasks.replyNextOpen') : t('tasks.replyNextChat') })
            : status === 'aborted' ? t('status.abortedText')
              : status === 'error' ? (detail.error || t('status.errorText')) : t('tasks.replyEmpty');
}

function renderDetailOpen(needsAnswer) {
  // Only a different task resets a pending open; a brief disconnect just hides the button.
  if (detailOpenSessionId !== app.selectedSessionId) {
    detailOpenSessionId = app.selectedSessionId;
    detailOpenToken++;
    els.detailOpen.disabled = false;
    setMsg(els.detailOpenMsg, '');
  }
  els.detailActions.hidden = !canOpenSession || !app.selectedSessionId || app.source !== 'real' || app.availability !== 'ready';
  els.detailOpen.textContent = needsAnswer ? t('tasks.goAnswer') : t('tasks.open');
}

function markPanelDetailRead(session, detail) {
  const nav = panelNavigation?.getState();
  // Only a detail on screen is read: the tasks tab, and on a narrow panel its opened detail page.
  if (app.mode === 'window' || document.hidden || app.availability !== 'ready' || nav?.tab !== 'tasks' ||
      narrowPanel.matches && !nav.taskDetail || app.detailLoading || app.detailRejected || app.detailError) return;
  const detailTs = detail?.hostUpdatedAtMs ?? detail?.updatedAtMs;
  const minDetailTs = Math.max(session?.minHostUpdatedAtMs ?? 0, session?.hostUpdatedAtMs ?? 0, detail?.minHostUpdatedAtMs ?? 0);
  const earlierDetail = typeof session?.activityRevision === 'number' && typeof detail?.activityRevision === 'number'
    && detail.activityRevision < session.activityRevision;
  const mismatchedTurn = Boolean(session?.observedTurnId && detail?.observedTurnId && detail.observedTurnId !== session.observedTurnId);
  if (earlierDetail || mismatchedTurn || !Number.isFinite(detailTs) || detailTs < minDetailTs) return;
  const rawUnread = liveProgress?.unread.find((row) => row.sessionId === session.sessionId);
  const panelSettled = liveProgress?.settled?.(session.sessionId);
  const unconfirmedPanelSettled = panelSettled?.confirmedEmptyHost ? null : panelSettled;
  const authoritativeUnread = rawUnread && unconfirmedPanelSettled?.turnId === rawUnread.turnId ? unconfirmedPanelSettled : rawUnread;
  const unreadRow = activeUnreadCompletion(authoritativeUnread, session, detail);
  const target = hostConfirmsCompletion(unreadRow, detail) ? unreadRow
    : !unconfirmedPanelSettled && hostSupersedesCompletion(rawUnread, session, detail) ? rawUnread : null;
  if (!target) return;
  reminders.dismiss(session.sessionId);
  liveProgress?.confirmSettled?.(session.sessionId, target.turnId, { hostHasText: Boolean(detail?.lastAssistantText) });
  liveProgress?.viewed(session.sessionId, target.turnId);
}

function initWorkbench() {
  petQuota = createPetQuota({ document, ring: els.quotaRing, button: els.quickQuota });
  // Persisted completions outside the latest 50 chats stay visible while the Host grants the read;
  // a newer turn of the same chat, a muted chat or any unverified connection hides them like the bell list.
  liveProgress = createLiveProgress({ button: els.quickBell,
    isPinnedSession: (id) => id === app.selectedSessionId || id === notificationTask?.sessionId,
    onRestored: () => { if (app.availability === 'ready') void activitySource?.refresh(); },
    isVisibleSession: (id, row) => app.availability === 'ready' && !reminders.getState().mutedIds.includes(id) && (id.startsWith('pet:') || !activitySource || activitySource.isVerifiedSession(id)) && Boolean(activeUnreadCompletion(row ?? { sessionId: id }, app.sessions.find((s) => s.sessionId === id) ?? activitySource?.verifiedSession(id))),
    onChange: () => {
      syncQuickbar();
      if (app.mode === 'window' && !document.hidden) {
        renderBubble();
        if (app.workbenchOpen) renderCompactView();
      }
    },
  });
  workbenchView = createCompactPetView({ container: els.workbench,
    getAnchor: () => shortcutSize,
    onClose: () => { void closeWorkbench(); },
    onChangeView: openWorkbench,
    onSelectTask: openTaskPreview,
    onOpenSession: canOpenSession ? openSessionInHost : null,
    onSelectChat: (sessionId) => activitySource?.selectSession(sessionId),
    onOpenProject: canOpenSession ? openProjectInHost : null,
    onAppendDraft: typeof hostMessage?.append === 'function' ? appendDraftToHost : null,
    quota: petQuota,
  });
  const resizeWorkbench = new ResizeObserver(() => {
    if (app.workbenchOpen && !app.restoringPosition) keepDeskPartVisible(els.workbench);
  });
  resizeWorkbench.observe(els.workbench);
  notificationPreviews = createNotificationPreviews({ agent, onChange: () => {
    if (document.hidden || app.mode !== 'window') return;
    renderBubble();
    if (app.workbenchOpen) renderCompactView();
  } });
  disposers.push(() => { resizeWorkbench.disconnect(); notificationPreviews.dispose(); workbenchView.dispose(); petQuota.dispose(); liveProgress.dispose(); });
}

function syncNotificationPreviews() {
  notificationPreviews?.update({ availability: app.availability, items: notificationItems(reminders.getState().items) });
}

function renderCompactView() {
  const notice = reminders.getState();
  const previews = notificationPreviews?.getState().previews ?? {};
  const selected = app.sessions.find((row) => row.sessionId === app.selectedSessionId);
  const unread = liveProgress?.unread ?? [];
  const { recent, allSessions } = mergeCompactTaskLists({ sessions: app.sessions, unread, reminderItems: notice.items, previews });
  const task = workbenchView?.view === 'detail' ? notificationTask : null;
  const rawTaskUnread = task ? unread.find((row) => row.sessionId === task.sessionId) : null;
  const taskSettled = task ? liveProgress?.settled?.(task.sessionId) : null;
  const taskCompletion = rawTaskUnread && taskSettled?.turnId === rawTaskUnread.turnId
    ? taskSettled
    : (!rawTaskUnread && taskSettled?.confirmedEmptyHost ? taskSettled : rawTaskUnread);
  const detailState = task ? taskPreviewState(task, taskCompletion) : null;
  const ready = app.availability === 'ready';
  const catalog = deriveSessionProjects(ready ? app.sessions : [], { fallbackDefault: ready });
  const chatSessions = app.sessions.map((row) => ({ ...row, projectId: catalog.bySession.get(row.sessionId) }));
  // Compact Chat bridges only the untruncated current-epoch `settled` completion (independent of
  // bell muting or 6000-char persistence); pre-restart `/api/completions` records never enter `settled`.
  if (selected && selected.status !== 'idle') liveProgress?.retireSettled?.(selected.sessionId);
  const liveSettled = app.selectedSessionId ? liveProgress?.settled?.(app.selectedSessionId) : null;
  const selectedReadError = app.detailErrorSessionId === app.selectedSessionId ? app.detailError : null;
  const selectedCompletion = liveSettled && !(liveSettled.confirmedEmptyHost && selectedReadError) && (selected?.observedTurnId
    ? liveSettled.turnId === selected.observedTurnId
    : Boolean(selected?.liveCompleted)) ? liveSettled : null;
  const selectedState = app.selectedSessionId
    ? taskPreviewState({ sessionId: app.selectedSessionId, row: selected }, selectedCompletion, { useCardFallback: false })
    : { availability: app.availability, selectedSessionId: null, session: null, detail: null, detailLoading: app.detailLoading, detailError: app.detailError };
  workbenchView?.update({ reminders: { ...notice, items: recent }, allSessions,
    chatSessions, projects: catalog.projects,
    originId: app.originSession?.sessionId,
    notificationSelection: detailState,
    taskSelection: selectedState });
  if (detailState?.readable && workbenchView.viewing(task.sessionId)) {
    // Only the completion of the turn on screen (or an older pre-restart completion superseded by it) is read.
    const card = activitySource?.card(task.sessionId);
    const hostDetail = app.detail?.sessionId === task.sessionId ? app.detail : card?.detail ?? null;
    const authoritative = app.sessions.find((row) => row.sessionId === task.sessionId) ?? activitySource?.verifiedSession(task.sessionId);
    const unconfirmedTaskCompletion = taskCompletion?.confirmedEmptyHost ? null : taskCompletion;
    const saved = activeUnreadCompletion(unconfirmedTaskCompletion, authoritative, hostDetail)
      ?? (!taskSettled && hostSupersedesCompletion(rawTaskUnread, authoritative, hostDetail) ? rawTaskUnread : null);
    const turn = saved?.turnId || detailState.session?.observedTurnId || detailState.session?.updatedAtMs;
    if (task.readTurn !== turn) {
      task.readTurn = turn;
      if (detailState.reminderCompleted) reminders.dismiss(task.sessionId);
      if (saved) {
        liveProgress?.confirmSettled?.(task.sessionId, saved.turnId, { hostHasText: Boolean(hostDetail?.lastAssistantText) });
        liveProgress?.viewed(task.sessionId, saved.turnId);
      }
    }
  } else if (!task && selected && app.detail?.sessionId === selected.sessionId && !app.detailLoading && !app.detailRejected && !app.detailError &&
      !(typeof selected.activityRevision === 'number' && typeof app.detail.activityRevision === 'number' && app.detail.activityRevision < selected.activityRevision) &&
      (!selected.observedTurnId || !app.detail.observedTurnId || app.detail.observedTurnId === selected.observedTurnId) &&
      (app.detail.hostUpdatedAtMs ?? app.detail.updatedAtMs) >= Math.max(selected.minHostUpdatedAtMs ?? 0, selected.hostUpdatedAtMs ?? selected.updatedAtMs, app.detail.minHostUpdatedAtMs ?? 0) &&
      (!selectedCompletion || selectedState.readable) && workbenchView?.viewing(selected.sessionId)) {
    if (selected.liveCompleted) reminders.dismiss(selected.sessionId);
    // When a matching current-epoch `settledRow` exists (holding up to 200k untruncated text), require
    // confirmation against it so a 6000-char inbox prefix match on an earlier turn cannot retire it.
    const rawUnread = unread.find((row) => row.sessionId === selected.sessionId);
    const unreadRow = activeUnreadCompletion(rawUnread, selected, app.detail);
    const unconfirmedSettled = selectedCompletion?.confirmedEmptyHost ? null : activeUnreadCompletion(selectedCompletion, selected, app.detail);
    const ackTarget = unconfirmedSettled
      ? (hostConfirmsCompletion(unconfirmedSettled, app.detail) ? unconfirmedSettled : null)
      : hostConfirmsCompletion(unreadRow, app.detail) ? unreadRow
        : hostSupersedesCompletion(rawUnread, selected, app.detail) ? rawUnread : null;
    if (ackTarget) {
      liveProgress?.confirmSettled?.(selected.sessionId, ackTarget.turnId, { hostHasText: Boolean(app.detail?.lastAssistantText) });
      liveProgress?.viewed(selected.sessionId, ackTarget.turnId);
    }
  }
}

function taskPreviewState(task, completion, { useCardFallback = true } = {}) {
  if (useCardFallback && completion) activitySource?.noteCardFallback(task.sessionId, completion);
  const card = useCardFallback ? activitySource?.card(task.sessionId) : null;
  const isSelected = app.selectedSessionId === task.sessionId;
  const rejected = Boolean(card?.rejected || isSelected && app.detailRejected);
  const reading = Boolean(card?.reading || isSelected && app.detailLoading);
  // The source forgets a deleted session at its next snapshot; the open card keeps that answer.
  const error = card?.error || (app.detailErrorSessionId === task.sessionId ? app.detailError : task.error) || null;
  let effectiveCompletion = completion ?? (error ? null : card?.fallback) ?? null;
  if (effectiveCompletion?.confirmedEmptyHost && error) effectiveCompletion = null;
  const verifiedOffList = !app.sessions.some((row) => row.sessionId === task.sessionId)
    ? activitySource?.verifiedSession(task.sessionId) : null;
  const hostDetail = app.detail?.sessionId === task.sessionId ? app.detail : card?.detail ?? null;
  const authoritative = app.sessions.find((row) => row.sessionId === task.sessionId) ?? verifiedOffList;
  const detailTs = hostDetail?.hostUpdatedAtMs ?? hostDetail?.updatedAtMs;
  const minDetailTs = Math.max(authoritative?.minHostUpdatedAtMs ?? 0, authoritative?.hostUpdatedAtMs ?? 0, hostDetail?.minHostUpdatedAtMs ?? 0);
  const earlierDetail = typeof authoritative?.activityRevision === 'number' && typeof hostDetail?.activityRevision === 'number'
    && hostDetail.activityRevision < authoritative.activityRevision;
  const turnMatchesDetail = !authoritative?.observedTurnId || !hostDetail?.observedTurnId || hostDetail.observedTurnId === authoritative.observedTurnId;
  const freshClearDetail = Boolean(hostDetail) && !reading && !rejected && !error && !earlierDetail && turnMatchesDetail
    && Number.isFinite(detailTs) && detailTs >= minDetailTs ? hostDetail : null;
  if (useCardFallback && card?.fallback && freshClearDetail && (hostSupersedesCompletion(card.fallback, authoritative, freshClearDetail) ||
      (hostConfirmsCompletion(card.fallback, freshClearDetail) && Boolean(freshClearDetail?.lastAssistantText)))) {
    activitySource?.clearCardFallback?.(task.sessionId);
    // Keep `completion` on this render only if still unread so `renderCompactView` can mark it viewed once.
    if (!completion) effectiveCompletion = null;
  }
  const sessions = verifiedOffList && (!card?.detail || card.detail.status === verifiedOffList.status)
    ? [...app.sessions, verifiedOffList] : app.sessions;
  const descriptor = { sessionId: task.sessionId, row: task.row, waiting: Boolean(task.waiting || card?.loading),
    reading: Boolean(card?.reading), rejected,
    error: error === 'session_not_found' ? 'session_not_found' : (card?.error ?? task.error ?? null),
    detail: card?.detail ?? null };
  return buildTaskPreviewState({ task: descriptor, completion: effectiveCompletion, sessions, availability: app.availability, sessionsError: app.sessionsError,
    selectedSessionId: app.selectedSessionId,
    appDetail: app.detail, detailLoading: app.detailLoading, detailRejected: app.detailRejected,
    detailError: error, detailErrorSessionId: error ? task.sessionId : app.detailErrorSessionId,
    observedProgress: liveProgress?.progress(task.sessionId) });
}

function openTaskPreview(sessionId) {
  const rawUnread = liveProgress?.unread.find((row) => row.sessionId === sessionId);
  const openSettled = liveProgress?.settled?.(sessionId);
  const completion = rawUnread && openSettled?.turnId === rawUnread.turnId ? openSettled : rawUnread;
  const row = app.sessions.find((item) => item.sessionId === sessionId);
  if (!row && !completion) return;
  bellView = '';
  // Reminders are dismissed by renderCompactView once the reply is actually readable.
  const task = { sessionId, row, waiting: false };
  notificationTask = task;
  const cached = activeUnreadCompletion(completion, row ?? activitySource?.verifiedSession(sessionId))?.text;
  if (!sessionId.startsWith('pet:') && app.availability === 'ready' && activitySource) {
    task.waiting = Boolean(row && !cached);
    void callBridge(() => activitySource.openCard(sessionId, { showLoading: !cached, fallback: completion }))
      .catch((error) => { task.error = failureOf(error); })
      .finally(() => { task.waiting = false; if (notificationTask === task && app.workbenchOpen) renderCompactView(); });
  }
  void openWorkbench('detail');
}

// 3.1.20+ Hosts report upper-case codes; the activity source and the card compare lower case.
const failureOf = (error) => String(errCode(error)).toLowerCase();

// A session the Host no longer has leaves the bell: its unread completion is read and its reminder dismissed.
function forgetMissingSession(sessionId) {
  reminders.dismiss(sessionId);
  liveProgress?.retireSettled?.(sessionId);
  liveProgress?.viewed(sessionId);
  if (notificationTask?.sessionId === sessionId && app.workbenchOpen) renderCompactView();
}

// The compact chat's project handoff target: opens the selected workspace's latest visible session (or Host
// home for the default workspace, since `host.navigation.open` accepts `home` or a known `sessionId`).
function openProjectInHost(projectId) {
  const catalog = deriveSessionProjects(app.sessions, { fallbackDefault: app.availability === 'ready' });
  const project = catalog.projects.find((item) => item.id === projectId);
  if (!project) return { kind: 'error', text: t('chat.project.unavailable') };
  if (!project.path) return openInHost({ id: 'home' });
  const sessionId = catalog.firstSession.get(projectId);
  return sessionId ? openSessionInHost(sessionId) : openInHost({ id: 'home' });
}

function recordSettledTurn(event) {
  liveProgress?.receive(event);
  if (event.status !== 'finished') {
    liveProgress?.retireSettled?.(event.sessionId, event.turnId);
    return;
  }
  const row = app.sessions.find((item) => item.sessionId === event.sessionId);
  const nowMs = Date.now();
  const hasTurnId = typeof event.turnId === 'string' && event.turnId.length > 0;
  liveProgress?.complete({ sessionId: event.sessionId, turnId: hasTurnId ? event.turnId : `observed-${nowMs.toString(36)}-${++completionSequence}`,
    syntheticTurnId: !hasTurnId,
    title: event.title || row?.title, text: typeof event.text === 'string' ? event.text : '', updatedAtMs: nowMs,
    // Only a Host record newer than the one seen before this turn started can be its reply; a poll
    // may already have seen the finished turn before this event arrived.
    afterHostUpdatedAtMs: activitySource?.preTurnHostUpdatedAtMs(event.sessionId) ?? null,
    exactPrefix: typeof event.text === 'string' && event.text.length > 0 });
}

function clearCompletedTasks() {
  activitySource?.clearCompleted();
  // Mark every unviewed completion read — including muted or off-list completed sessions — so unmuting later
  // never resurrects tasks whose completion notices were explicitly cleared.
  for (const row of [...(liveProgress?.unviewedRows ?? liveProgress?.unread ?? [])]) {
    liveProgress?.viewed(row.sessionId, row.turnId);
  }
}

function focusFullPanel(view) {
  if (view === 'detail') panelNavigation?.showTaskDetail();
  else { panelNavigation?.showTab('tasks'); panelNavigation?.showTaskList(); }
}

function keepDeskPartVisible(element) {
  const bounds = app.winBounds;
  const top = screen.availTop, height = screen.availHeight;
  if (app.mode !== 'window' || app.dragging || element.hidden || !bounds || !Number.isFinite(top) || !(height > 0)) return;
  const rect = element.getBoundingClientRect();
  const minY = Math.ceil(top - rect.top + 4);
  const maxY = Math.floor(top + height - rect.bottom - 4);
  if (minY > maxY) return;
  const y = clamp(bounds.y, minY, maxY);
  if (y !== bounds.y) void callBridge(() => win.update({ y })).then(onWindowState, logError('show_card_in_work_area'));
}

async function openWorkbench(view = 'tasks') {
  if (disposed) return;
  if (view !== 'detail') {
    notificationTask = null;
    activitySource?.closeCard();
    if ((view === 'tasks' || view === 'allTasks') && (!app.workbenchOpen || workbenchView?.view !== view)) {
      activitySource?.revalidateOffList?.();
    }
  }
  app.workbenchView = view;
  if (app.mode !== 'window') {
    focusFullPanel(view);
    return;
  }
  const token = ++app.workbenchRevision;
  app.compacting = false;
  const entering = !app.workbenchOpen;
  if (entering && !els.quickbar.hidden) {
    const { width, height } = els.quickbar.getBoundingClientRect();
    shortcutSize = { width, height };
  }
  app.workbenchOpen = true;
  closeMenu();
  if (entering) stopLook();
  setClickThrough(false);
  const waitingAt = Date.now();
  while (app.restoringPosition && token === app.workbenchRevision && !disposed && Date.now() - waitingAt < 3000) await new Promise((resolve) => setTimeout(resolve, 20));
  if (disposed || token !== app.workbenchRevision || app.mode !== 'window' || !app.workbenchOpen) return;
  workbenchView.open(view);
  root.classList.add('workbench-open');
  applyActivity();
  keepDeskPartVisible(els.workbench);
}

async function closeWorkbench({ restoreFocus = true } = {}) {
  const token = ++app.workbenchRevision;
  app.compacting = true;
  app.workbenchOpen = false;
  app.workbenchNodded = false;
  notificationTask = null;
  activitySource?.closeCard();
  if (restoreFocus && els.workbench.contains(document.activeElement)) els.sprite.focus({ preventScroll: true });
  workbenchView.close();
  root.classList.remove('workbench-open');
  stopLook();
  applyActivity();
  app.compacting = false;
  if (!disposed && token === app.workbenchRevision && app.mode === 'window' && !app.workbenchOpen) refreshInteractivity();
}

function renderReminders() {
  const state = reminders.getState();
  els.reminderNote.textContent = state.items.length ? t('tasks.reminderNote.active') : t('tasks.reminderNote.idle');
  const existing = new Map([...els.reminderList.children].map((node) => [node.dataset.sessionId, node]));
  const nodes = state.items.slice(0, 10).map((item) => {
    let li = existing.get(item.sessionId);
    if (!li) {
      li = document.createElement('li'); li.className = 'reminder-item'; li.dataset.sessionId = item.sessionId;
      const title = document.createElement('button'); title.type = 'button'; title.className = 'reminder-title';
      title.addEventListener('click', () => { selectSession(item.sessionId); });
      const status = document.createElement('span'); status.className = 'pill';
      const actions = document.createElement('div'); actions.className = 'row';
      const mute = document.createElement('button'); mute.type = 'button'; mute.className = 'btn small'; mute.textContent = t('tasks.mute');
      mute.addEventListener('click', () => { reminders.mute(item.sessionId); applyActivity(); });
      actions.append(mute); li.append(title, status, actions);
    }
    li.children[0].textContent = item.title;
    li.children[0].setAttribute('aria-label', t('tasks.viewReminder', { title: item.title }));
    li.children[1].textContent = item.needsAnswer ? t('status.needsAnswer') : statusLabel(item.displayStatus); li.children[1].dataset.status = item.needsAnswer ? 'needs_input' : item.displayStatus;
    li.children[2].children[0].setAttribute('aria-label', t('tasks.muteTitle', { title: item.title }));
    return li;
  });
  if (!nodes.length) { const empty = document.createElement('li'); empty.className = 'muted'; empty.textContent = t('tasks.noReminder'); nodes.push(empty); }
  const focused = document.activeElement;
  if (nodes.length !== els.reminderList.children.length || nodes.some((node, i) => node !== els.reminderList.children[i])) els.reminderList.replaceChildren(...nodes);
  if (focused?.isConnected && els.reminderList.contains(focused)) focused.focus({ preventScroll: true });
  els.mutedReminders.hidden = !state.mutedIds.length;
  const mutedButtons = new Map([...els.mutedList.children].map((button) => [button.dataset.sessionId, button]));
  const mutedFocus = document.activeElement;
  const mutedNodes = state.mutedIds.map((id) => {
    let button = mutedButtons.get(id);
    if (!button) {
      button = document.createElement('button'); button.type = 'button'; button.className = 'btn small'; button.dataset.sessionId = id;
      button.addEventListener('click', () => { reminders.unmute(id); applyActivity(); });
    }
    button.textContent = t('settings.restoreReminder', { title: app.sessions.find((row) => row.sessionId === id)?.title || t('settings.restoreFallback') });
    return button;
  });
  if (mutedNodes.length !== els.mutedList.children.length || mutedNodes.some((node, i) => node !== els.mutedList.children[i])) els.mutedList.replaceChildren(...mutedNodes);
  if (mutedFocus?.isConnected && els.mutedList.contains(mutedFocus)) mutedFocus.focus({ preventScroll: true });
}

function renderLanguage() {
  syncSegmented(els.languageGroup, prefs.language);
}

function renderNoticeTimeout() {
  if (document.activeElement !== els.noticeInput) els.noticeInput.value = String(prefs.noticeTimeout);
  els.noticeInput.setAttribute('aria-describedby', 'notice-msg');
}

function setNoticeTimeout(raw) {
  const parsed = Number(raw);
  const value = Number.isFinite(parsed) ? Math.round(parsed) : prefs.noticeTimeout;
  const next = Math.min(Math.max(value, 0), MAX_NOTICE_TIMEOUT_SECONDS);
  els.noticeInput.value = String(next);
  if (next === prefs.noticeTimeout) { setMsg(els.noticeMsg, ''); return; }
  prefs.noticeTimeout = next;
  const at = Date.now();
  for (const item of notificationItems(reminders.getState().items)) {
    const key = noticeKey(item);
    if (item.displayStatus === 'error' && noticeShownAt.has(key)) noticeShownAt.set(key, at);
  }
  noticePauseAt = noticePaused ? at : 0;
  setMsg(els.noticeMsg, next === 0 ? t('settings.noticeNever') : t('settings.noticeSaved', { seconds: next }), 'ok');
  savePreferences({ noticeTimeout: next });
  renderBubble();
}

function renderScale() {
  root.style.setProperty('--minimax-pet-height', `${208 * prefs.scale}px`);
  syncSegmented(els.scaleGroup, prefs.scale);
}

function renderGallery() {
  const focusedPetId = document.activeElement?.dataset?.petId;
  const items = app.pets.map((pet) => {
    const selected = app.pet?.id === pet.id;
    const li = document.createElement('li');
    li.className = 'pet-card';
    li.dataset.selected = String(selected);

    const pick = document.createElement('button');
    pick.type = 'button';
    pick.className = 'pet-pick';
    pick.dataset.petId = pet.id;
    pick.setAttribute('aria-pressed', String(selected));
    pick.setAttribute('aria-label', t('appearance.use', { name: pet.displayName }));
    const thumb = document.createElement('span');
    thumb.className = 'thumb';
    thumb.setAttribute('aria-hidden', 'true');
    const url = app.spriteUrls.get(pet.id);
    if (url) {
      thumb.style.backgroundImage = `url(${JSON.stringify(url)})`;
      thumb.style.backgroundSize = `${1536 * THUMB_SCALE}px auto`;
    }
    const info = document.createElement('span');
    info.className = 'pet-info';
    const name = document.createElement('span');
    name.className = 'pet-card-name';
    name.textContent = pet.displayName;
    name.title = pet.description || pet.displayName;
    const meta = document.createElement('span');
    meta.className = 'pet-card-meta';
    const ver = document.createElement('span');
    ver.className = 'badge';
    ver.textContent = `v${pet.version}`;
    const src = document.createElement('span');
    src.className = 'badge';
    src.textContent = pet.source === 'imported' ? t('appearance.imported') : t('appearance.bundled');
    meta.append(ver, src);
    if (selected) {
      const on = document.createElement('span');
      on.className = 'badge is-selected';
      on.textContent = t('appearance.inUse');
      meta.append(on);
    }
    info.append(name, meta);
    pick.append(thumb, info);
    pick.addEventListener('click', () => selectPet(pet.id));
    li.append(pick);

    if (pet.source === 'imported') {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn small danger';
      del.textContent = t('appearance.delete');
      del.setAttribute('aria-label', t('appearance.deletePet', { name: pet.displayName }));
      del.addEventListener('click', () => deletePet(pet));
      li.append(del);
    }
    return li;
  });
  if (!items.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = t('appearance.noPets');
    items.push(li);
  }
  els.gallery.replaceChildren(...items);
  if (focusedPetId) els.gallery.querySelector(`[data-pet-id="${CSS.escape(focusedPetId)}"]`)?.focus();
}

function buildSegmented(fieldset, name, options, onChange) {
  for (const opt of options) {
    const label = document.createElement('label');
    label.className = 'seg-option';
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = name;
    input.value = String(opt.value);
    input.addEventListener('change', () => {
      if (input.checked) onChange(opt.value);
    });
    const span = document.createElement('span');
    // Options name a key when their label follows the interface language.
    if (opt.key) span.dataset.labelKey = opt.key;
    span.textContent = opt.label ?? t(opt.key);
    label.append(input, span);
    fieldset.append(label);
  }
}

function syncSegmented(fieldset, value) {
  for (const input of fieldset.querySelectorAll('input')) input.checked = input.value === String(value);
}

/** Rewrites option labels after a language change; the radios and their state stay put. */
function refreshSegmentedLabels() {
  for (const span of document.querySelectorAll('.seg-option [data-label-key]')) {
    span.textContent = t(span.dataset.labelKey);
  }
}

// ---------------------------------------------------------------------------
// Event wiring
// ---------------------------------------------------------------------------

function bindPanel() {
  buildSegmented(
    els.demoStatus,
    'demo-status',
    DEMO_ORDER.map((s) => ({ value: s, label: statusLabel(s) })),
    setDemoStatus,
  );
  buildSegmented(els.scaleGroup, 'scale', SCALES, setScale);
  buildSegmented(els.languageGroup, 'language', LANGUAGE_OPTIONS, setLanguagePreference);
  listen(els.activityRetry, 'click', () => { void activitySource?.refresh(); });
  listen(els.clearCompleted, 'click', clearCompletedTasks);
  listen(els.popoutBtn, 'click', popOut);
  listen(els.detailOpen, 'click', openSelectedSession);
  listen(els.noticeInput, 'change', () => setNoticeTimeout(els.noticeInput.value));
  listen(els.noticeInput, 'blur', () => setNoticeTimeout(els.noticeInput.value));
  listen(els.quotaToggle, 'change', () => { void setDataAccess('quotaEnabled', els.quotaToggle); });
  listen(window, 'languagechange', () => { if (prefs.language === 'auto' && !hostTag()) applyLanguage(); });

  listen(els.importPick, 'click', () => els.importInput.click());
  listen(els.importInput, 'change', () => {
    const files = els.importInput.files;
    if (files?.length) handleImportFiles(files).catch(logError('import_files'));
    els.importInput.value = '';
  });
  listen(els.dropzone, 'dragover', (e) => {
    e.preventDefault();
    els.dropzone.classList.add('is-over');
  });
  listen(els.dropzone, 'dragleave', (e) => {
    if (!els.dropzone.contains(e.relatedTarget)) els.dropzone.classList.remove('is-over');
  });
  listen(els.dropzone, 'drop', (e) => {
    e.preventDefault();
    els.dropzone.classList.remove('is-over');
    const files = e.dataTransfer?.files;
    if (files?.length) handleImportFiles(files).catch(logError('import_drop'));
  });
  // A stray drop elsewhere must not navigate the managed page to the file.
  listen(document, 'dragover', (e) => e.preventDefault());
  listen(document, 'drop', (e) => e.preventDefault());
  listen(els.importCancel, 'click', () => {
    panelNavigation?.closeImport();
  });
  listen(els.importConfirm, 'click', () => confirmImport());
}

function bindDesk() {
  listen(document, 'mousemove', onDocumentMouseMove);
  listen(document, 'mouseout', (e) => {
    if (!e.relatedTarget) onPointerLeave();
  });
  listen(root, 'mouseleave', onPointerLeave);
  listen(document, 'visibilitychange', () => {
    if (!document.hidden) return;
    onPointerLeave();
    stopLook();
  });
  listen(window, 'blur', () => {
    if (app.mode !== 'window') return;
    onPointerLeave();
    closeMenu();
    closeBellStack();
    if (app.workbenchOpen && !app.dragging && !app.modeSwitching) {
      void closeWorkbench({ restoreFocus: false });
    }
  });

  listen(els.sprite, 'pointerenter', (e) => {
    if (app.mode !== 'window') return;
    app.hovered = true;
    if (e.pointerType === 'mouse') app.pointer = { x: e.clientX, y: e.clientY };
    applyActivity();
  });
  listen(els.sprite, 'pointerleave', (e) => {
    app.hovered = false;
    if (!pointInRect(els.sprite.getBoundingClientRect(), e.clientX, e.clientY)) resetHoverJump();
    syncQuickbar();
  });
  listen(els.sprite, 'focusin', () => syncQuickbar());
  listen(els.sprite, 'focusout', () => queueMicrotask(() => !disposed && syncQuickbar()));
  listen(els.quickbar, 'focusin', () => syncQuickbar());
  listen(els.quickbar, 'focusout', () => queueMicrotask(() => !disposed && syncQuickbar()));
  listen(els.sprite, 'pointerdown', onSpritePointerDown);
  listen(els.sprite, 'pointermove', onSpritePointerMove);
  listen(els.sprite, 'pointerup', (e) => finishDrag(e, false));
  listen(els.sprite, 'pointercancel', (e) => finishDrag(e, true));
  listen(els.sprite, 'keydown', (e) => {
    if (app.mode !== 'window') return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      noteInteraction();
      player.skipStretch();
      void openWorkbench('chat');
    } else if (e.key === 'F10' && e.shiftKey) {
      e.preventDefault();
      const r = els.sprite.getBoundingClientRect();
      openMenu(r.left + r.width / 2, r.top + r.height / 2);
    }
  });

  listen(document, 'contextmenu', (e) => {
    if (app.mode !== 'window') return;
    if (els.workbench.contains(e.target)) return;
    e.preventDefault();
    if (!els.desk.contains(e.target) || els.menu.contains(e.target)) return;
    let { clientX: x, clientY: y } = e;
    if (x === 0 && y === 0) {
      // Keyboard ContextMenu key: anchor to the sprite.
      const r = els.sprite.getBoundingClientRect();
      x = r.left + r.width / 2;
      y = r.top + r.height / 2;
    }
    openMenu(x, y);
  });

  listen(document, 'pointerdown', (e) => {
    if (app.mode !== 'window') return;
    noteInteraction();
    if (app.menuOpen && !els.menu.contains(e.target)) closeMenu();
    if (bellView && !els.quickBell.contains(e.target) && !els.notificationStack.contains(e.target)) closeBellStack();
    if (app.workbenchOpen && e.button === 0 &&
        ![els.workbench, els.sprite, els.quickbar, els.bubble, els.notificationStack, els.menu].some((element) => element.contains(e.target))) {
      void closeWorkbench({ restoreFocus: false });
    }
  });

  listen(document, 'keydown', (e) => {
    if (app.mode !== 'window' || e.key !== 'Escape') return;
    if (closeBellStack()) {
      els.quickBell.focus({ preventScroll: true });
      return;
    }
    if (app.workbenchOpen) { void closeWorkbench(); }
  });

  listen(els.menu, 'keydown', onMenuKeyDown);

  listen(els.quickChat, 'click', () => {
    if (app.workbenchOpen && workbenchView.view === 'chat') void closeWorkbench();
    else void openWorkbench('chat');
  });
  listen(els.quickQuota, 'click', () => {
    void openWorkbench('chat').then(() => petQuota.panel.focus({ preventScroll: true }));
  });
  const previewBubble = () => { void openWorkbench('tasks'); };
  listen(els.bubble, 'click', previewBubble);
  listen(els.bubble, 'keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); previewBubble(); }
  });
  listen(els.quickBell, 'click', () => {
    if (closeBellStack()) return;
    if (!bellTasks().length) return;
    bellView = 'stacked';
    syncQuickbar();
    renderBubble();
  });
  listen(window, 'resize', () => { if (bellView === 'expanded') renderBubble(); });

  // Hover or keyboard focus pauses dismissible error cards.
  listen(els.notificationStack, 'pointerenter', () => pauseNotices(true));
  listen(els.notificationStack, 'pointerleave', () => pauseNotices(false));
  listen(els.notificationStack, 'focusin', () => pauseNotices(true));
  listen(els.notificationStack, 'focusout', (e) => {
    if (!els.notificationStack.contains(e.relatedTarget)) queueMicrotask(() => { if (!disposed) pauseNotices(false); });
  });
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

function showFatal(text) {
  root.classList.remove('booting');
  els.loadError.textContent = text;
  els.loadError.hidden = false;
}

async function boot() {
  player = new SpritePlayer(els.sprite, {
    scale: 1,
    idleVariety: true,
    onStretchEnd: () => { if (player.pose === 'idle') updateHoverJump(); },
  });
  animationGate = createAnimationGate(player, logError('play_activity'));
  player.setReducedMotion(reducedMotion.matches);
  panelNavigation = createPanelNavigation({
    panel: els.panel,
    beforeCloseImport() {
      if (importState.busy) return false;
      resetImport(); setMsg(els.importMsg, t('import.cancelled')); return true;
    },
  });
  disposers.push(() => panelNavigation.dispose());
  listen(reducedMotion, 'change', (e) => {
    player.setReducedMotion(e.matches);
    importState.player?.setReducedMotion(e.matches);
    if (e.matches) stopLook();
    else applyActivity();
  });

  initHostUi();
  bindPanel();
  initWorkbench();
  bindDesk();
  listen(window, 'pagehide', disposeApp);
  await initPreferences();
  if (disposed) return;
  applyLanguage();
  await initMode();
  if (disposed) return;
  root.classList.remove('booting');
  await initActivitySource();
  renderAll();

  try {
    await refreshPets();
  } catch (error) {
    showLoadError(error);
  }
  const initial = app.pets.find((p) => p.id === prefs.petId) ?? app.pets[0];
  if (initial) await selectPet(initial.id);
  else if (!app.loadError) showLoadError({ code: 'no_pets', message: t('appearance.noPetsReason') });
  renderAll();
  noteInteraction();

}

function disposeApp() {
  if (disposed) return;
  disposed = true;
  resetHoverJump();
  stopLook();
  if (deskPointerFrame !== null) cancelAnimationFrame(deskPointerFrame);
  clearTimeout(shortcutHideTimer);
  cancelDrag();
  for (const dispose of disposers.splice(0).reverse()) {
    try { dispose(); } catch (error) { console.warn('[pet] dispose_failed:', errCode(error), error); }
  }
  stopNoticeTimer();
  noticeShownAt.clear();
  for (const key of ['positionTimer', 'ctWatchdog', 'menuCloseTimer', 'transientTimer']) {
    clearTimeout(app[key]);
    clearInterval(app[key]);
    app[key] = null;
  }
  clearInterval(importState.cycleTimer);
  importState.player?.destroy();
  if (importState.blobUrl) URL.revokeObjectURL(importState.blobUrl);
  player?.destroy();
}

try {
  const mod = await import('/assets/pet-player.js');
  ({ STATES, SpritePlayer, loadPet, loadPetFromParts } = mod);
  if (typeof SpritePlayer !== 'function' || typeof loadPet !== 'function' || typeof loadPetFromParts !== 'function') {
    throw Object.assign(new Error('player_module_invalid: missing exports'), { code: 'player_module_invalid' });
  }
} catch (error) {
  console.error('[pet] player_module_unavailable:', errCode(error), error);
  SpritePlayer = null;
  showFatal(t('app.fatal.player', { code: error?.code ?? 'player_module_unavailable' }));
}

if (SpritePlayer) {
  boot().catch((error) => {
    console.error('[pet] boot_failed:', errCode(error), error);
    showFatal(t('app.fatal.boot', { code: errCode(error) }));
  });
}
