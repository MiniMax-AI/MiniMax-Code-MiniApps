import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import * as activity from '../miniapp/client/activity.mjs';
import {
  activeUnreadCompletion, buildBellTasks, buildTaskPreviewState, deriveSessionProjects, expandedNoticeColumns, hostConfirmsCompletion, hostSupersedesCompletion,
  mergeCompactTaskLists,
} from '../miniapp/client/compact-task-state.mjs';
import { createCompactPetView } from '../miniapp/client/compact-pet-view.mjs';
import { createLiveProgress } from '../miniapp/client/live-progress.mjs';
import { t as translate } from '../miniapp/client/i18n.mjs';

const { createActivitySource, normalizeSession } = activity;
let JSDOM;
try { ({ JSDOM } = createRequire(import.meta.url)('jsdom')); } catch { /* Use the existing workspace DOM runtime. */ }
const domTest = JSDOM ? test : test.skip;

const labels = { needsAnswer: 'needs answer', running: 'working', completed: 'done' };
const row = (id, status, patch = {}) => ({ sessionId: id, title: `Task ${id}`, status, updatedAtMs: 2000, observedTurnId: 'turn-b', ...patch });
// An unread completion recorded for the earlier turn A of the same session.
const staleA = (id) => ({ sessionId: id, turnId: 'turn-a', title: `Task ${id}`, text: 'old reply A', updatedAtMs: 1000, viewed: false });
const bell = (sessions, unread, reminderItems = []) => buildBellTasks({ sessions, unread, reminderItems, labels,
  getProgress: () => null, getNotificationText: (item) => `notice ${item.sessionId}` });
const preview = (patch) => buildTaskPreviewState({ sessions: [], availability: 'ready', selectedSessionId: null, appDetail: null,
  detailLoading: false, detailError: null, observedProgress: null, ...patch });

test('deriveSessionProjects groups the default workspace and project paths in recency order', () => {
  const sessions = [
    row('s1', 'idle', { projectPath: '/work/alpha' }),
    row('s2', 'running', { projectPath: '' }),
    row('s3', 'idle', { projectPath: '/work/beta/' }),
    row('s4', 'idle', { projectPath: '/work/alpha' }),
    row('s5', 'idle'),
    row('s6', 'idle', { projectPath: 'C:\\repos\\gamma' }),
  ];
  const { projects, bySession, firstSession } = deriveSessionProjects(sessions);
  assert.deepEqual(projects, [
    { id: '/work/alpha', path: '/work/alpha', name: 'alpha' },
    { id: 'default', path: '', name: '' },
    { id: '/work/beta/', path: '/work/beta/', name: 'beta' },
    { id: 'C:\\repos\\gamma', path: 'C:\\repos\\gamma', name: 'gamma' },
  ]);
  assert.deepEqual([...bySession], [['s1', '/work/alpha'], ['s2', 'default'], ['s3', '/work/beta/'], ['s4', '/work/alpha'], ['s5', 'default'], ['s6', 'C:\\repos\\gamma']]);
  assert.deepEqual([...firstSession], [['/work/alpha', 's1'], ['default', 's2'], ['/work/beta/', 's3'], ['C:\\repos\\gamma', 's6']]);
  assert.deepEqual(deriveSessionProjects([]), { projects: [], bySession: new Map(), firstSession: new Map() });
  assert.deepEqual(deriveSessionProjects([], { fallbackDefault: true }).projects, [{ id: 'default', path: '', name: '' }],
    'with no history the default workspace is still a project');
  assert.deepEqual(deriveSessionProjects(sessions, { fallbackDefault: true }).projects, projects);
});

test('a live question stays in the top three recent tasks ahead of unread completions', () => {
  const sessions = ['c1', 'c2', 'c3'].map((id) => row(id, 'idle', { observedTurnId: 'turn-a' })).concat(row('ask', 'running'), row('err', 'error'));
  const reminderItems = [{ ...sessions[4], displayStatus: 'error' }, { ...sessions[3], displayStatus: 'running', needsAnswer: true }];
  const { recent } = mergeCompactTaskLists({ sessions, unread: ['c1', 'c2', 'c3'].map(staleA), reminderItems, previews: { ask: 'question' } });
  assert.deepEqual(recent.slice(0, 3).map((item) => item.sessionId), ['ask', 'c1', 'c2']);
  assert.equal(recent[0].previewText, 'question');
  assert.deepEqual(recent.map((item) => item.sessionId), ['ask', 'c1', 'c2', 'c3', 'err']);
});

test('activeUnreadCompletion keeps only completions of the idle turn they belong to', () => {
  const completion = staleA('a');
  assert.equal(activeUnreadCompletion(null, row('a', 'idle')), null);
  assert.equal(activeUnreadCompletion(completion, undefined), completion, 'a persisted completion outside the list stays');
  assert.equal(activeUnreadCompletion(completion, row('a', 'idle', { observedTurnId: null })), completion);
  assert.equal(activeUnreadCompletion(completion, row('a', 'idle', { observedTurnId: 'turn-a', updatedAtMs: 1001 })), completion,
    'a Host timestamp slightly newer than the record on the same idle turn keeps it unread');
  for (const status of ['running', 'error', 'aborted']) assert.equal(activeUnreadCompletion(completion, row('a', status)), null, status);
  assert.equal(activeUnreadCompletion(completion, row('a', 'idle')), null, 'idle on turn B');
});

test('a stale turn A completion never masks turn B in the bell', () => {
  for (const status of ['running', 'error', 'aborted', 'idle']) {
    const sessions = [row('a', status)];
    const reminderItems = status === 'error' ? [{ ...sessions[0], displayStatus: 'error' }] : [];
    const tasks = bell(sessions, [staleA('a')], reminderItems);
    assert.equal(tasks.some((task) => task.displayStatus === 'completed'), false, status);
    if (status === 'running') assert.deepEqual(tasks.map((task) => [task.sessionId, task.displayStatus, task.preview]), [['a', 'running', 'working']]);
    if (status === 'error') assert.deepEqual(tasks.map((task) => [task.sessionId, task.displayStatus, task.preview]), [['a', 'error', 'notice a']]);
    if (status === 'aborted' || status === 'idle') assert.deepEqual(tasks, [], status);
  }
});

test('bell tasks order running, then active completions, then uncovered errors, and ignore progress of an old turn', () => {
  const sessions = [row('done', 'idle', { observedTurnId: 'turn-a', updatedAtMs: 3000 }), row('r1', 'running', { updatedAtMs: 1 }),
    row('r2', 'running', { needsAnswer: true, updatedAtMs: 0 }), row('err', 'error')];
  const reminderItems = [{ ...sessions[3], displayStatus: 'error' }, { ...sessions[1], displayStatus: 'running' }];
  const progress = { r1: { turnId: 'turn-old', steps: ['old step'], text: 'old text' } };
  const tasks = buildBellTasks({ sessions, unread: [staleA('done'), { ...staleA('gone'), text: '' }], reminderItems, labels,
    getProgress: (id) => progress[id] ?? null, getNotificationText: (item) => `notice ${item.sessionId}` });
  assert.deepEqual(tasks.map((task) => [task.sessionId, task.displayStatus, task.preview]), [
    ['r2', 'running', 'needs answer'], ['r1', 'running', 'working'],
    ['done', 'completed', 'old reply A'], ['gone', 'completed', 'done'], ['err', 'error', 'notice err'],
  ]);
  progress.r1.turnId = 'turn-b';
  const current = buildBellTasks({ sessions, unread: [], reminderItems, labels, getProgress: (id) => progress[id] ?? null, getNotificationText: () => '' });
  assert.equal(current.find((task) => task.sessionId === 'r1').preview, 'old step');
});

test('recent and all-task lists keep live running, error and aborted rows over a stale unread snapshot', () => {
  for (const status of ['running', 'error', 'aborted', 'idle']) {
    const sessions = [row('a', status), row('b', 'idle', { observedTurnId: 'turn-a' })];
    const reminderItems = status === 'idle' || status === 'aborted' ? [] : [{ ...sessions[0], displayStatus: status }];
    const { recent, allSessions } = mergeCompactTaskLists({ sessions, unread: [staleA('a'), staleA('b')], reminderItems, previews: { a: 'live preview' } });
    const a = allSessions.find((item) => item.sessionId === 'a');
    assert.equal(a.status, status, status);
    assert.equal(a.liveCompleted, undefined, status);
    assert.equal(recent.some((item) => item.sessionId === 'a' && item.liveCompleted), false, status);
    if (reminderItems.length) assert.equal(recent.find((item) => item.sessionId === 'a').previewText, 'live preview');
    const b = allSessions.find((item) => item.sessionId === 'b');
    assert.deepEqual([b.status, b.liveCompleted, b.previewText], ['idle', true, 'old reply A'], 'the active completion of b stays');
    assert.equal(allSessions[0].sessionId, 'b');
    assert.equal(allSessions.filter((item) => item.sessionId === 'b').length, 1);
  }
});

test('the task preview shows turn B status and text instead of a stale turn A completion', () => {
  for (const status of ['running', 'error', 'aborted', 'idle']) {
    const native = row('a', status);
    const state = preview({ task: { sessionId: 'a', completion: staleA('a') }, sessions: [native], selectedSessionId: 'a',
      appDetail: { sessionId: 'a', title: 'Task a', status, updatedAtMs: 2000, lastAssistantText: 'reply B', ...(status === 'error' ? { error: 'boom' } : {}) },
      observedProgress: { turnId: 'turn-a', steps: ['old'], text: 'old stream' } });
    assert.equal(state.session.status, status, status);
    assert.equal(state.steps, undefined, `${status}: progress of turn A is not shown`);
    assert.equal(state.reminderCompleted, false);
    assert.equal(state.readable, false, `${status}: turn B was never completed on screen`);
    // A running Host read still holds the previous committed reply, never turn B's.
    if (status === 'running') { assert.equal(state.detail, null); continue; }
    assert.equal(state.detail.status, status, status);
    assert.equal(state.detail.lastAssistantText, 'reply B', status);
    assert.equal(state.detail.error, status === 'error' ? 'boom' : undefined);
  }
});

test('cached completions stay hidden until availability is verified ready again', () => {
  const task = { sessionId: 'a', completion: staleA('a') };
  const sessions = [row('a', 'idle', { observedTurnId: 'turn-a' })];
  const closed = { selectedSessionId: 'a', session: null, detail: null, detailLoading: false,
    steps: undefined, canOpenHost: false, reminderCompleted: false, readable: false };
  assert.deepEqual(preview({ task, sessions, availability: 'not_permitted' }), { availability: 'not_permitted', ...closed, detailError: null });
  for (const code of ['PERMISSION_DENIED', 'not_permitted']) {
    assert.deepEqual(preview({ task: { ...task, error: code }, sessions }), { availability: 'not_permitted', ...closed, detailError: null }, code);
  }
  assert.deepEqual(preview({ task, sessions, availability: 'unavailable', sessionsError: 'runtime_unavailable' }),
    { availability: 'unavailable', ...closed, detailError: 'runtime_unavailable' });
  assert.deepEqual(preview({ task, sessions: [], availability: 'connecting', observedProgress: { turnId: 'turn-a', steps: ['s'], text: 'live' } }),
    { availability: 'connecting', ...closed, detailError: null });
  assert.equal(preview({ task, sessions }).detail.lastAssistantText, 'old reply A');
});

test('a running turn shows only its own live text or steps, never the previous reply', () => {
  const native = row('a', 'running', { observedTurnId: 'turn-b', activityRevision: 3 });
  const replyA = { sessionId: 'a', title: 'Task a', status: 'running', hostStatus: 'running', updatedAtMs: 2000,
    observedTurnId: 'turn-b', activityRevision: 3, lastAssistantText: 'Reply A' };
  const stepsOnly = preview({ task: { sessionId: 'a' }, sessions: [native], selectedSessionId: 'a', appDetail: replyA,
    observedProgress: { turnId: 'turn-b', steps: ['Reading'], text: '' } });
  assert.deepEqual([stepsOnly.detail, stepsOnly.steps, stepsOnly.readable], [null, ['Reading'], false]);
  const streaming = preview({ task: { sessionId: 'a' }, sessions: [native], selectedSessionId: 'a', appDetail: replyA,
    observedProgress: { turnId: 'turn-b', steps: [], text: 'Streaming B' } });
  assert.equal(streaming.detail.lastAssistantText, 'Streaming B');
  assert.equal(streaming.readable, false);
  // An idle Host read taken before turn B started is from an earlier revision.
  const earlier = preview({ task: { sessionId: 'a' }, sessions: [native], selectedSessionId: 'a',
    appDetail: { ...replyA, status: 'idle', hostStatus: 'idle', observedTurnId: 'turn-a', activityRevision: 1 } });
  assert.equal(earlier.detail, null);
});

test('an off-list Host error read replaces the cached completion of an earlier turn', () => {
  const detail = normalizeSession({ sessionId: 'x', status: 'error', error: { message: 'new error' }, updatedAtMs: 999, lastAssistantText: 'Reply A' }, { detail: true });
  const state = preview({ task: { sessionId: 'x', completion: { ...staleA('x'), updatedAtMs: 500 }, detail } });
  assert.equal(state.session.status, 'error');
  assert.equal(state.detail.status, 'error');
  assert.equal(state.detail.error, 'new error');
  assert.equal(state.reminderCompleted, false);
  assert.equal(state.readable, false);
});

test('only a completed idle turn is readable', () => {
  const task = { sessionId: 'a' };
  const running = preview({ task, sessions: [row('a', 'running', { observedTurnId: 'turn-b' })], selectedSessionId: 'a',
    observedProgress: { turnId: 'turn-b', steps: [], text: 'Streaming B' } });
  assert.equal(running.readable, false);
  for (const status of ['error', 'aborted']) {
    const ended = preview({ task, sessions: [row('a', status)], selectedSessionId: 'a',
      appDetail: { sessionId: 'a', status, hostStatus: status, updatedAtMs: 2000, lastAssistantText: 'x' } });
    assert.equal(ended.readable, false, status);
  }
  const finished = preview({ task: { ...task, completion: { ...staleA('a'), turnId: 'turn-b', text: 'Reply B' } },
    sessions: [row('a', 'idle', { liveCompleted: true })], selectedSessionId: 'a',
    observedProgress: { turnId: 'turn-b', steps: [], text: 'Reply B' } });
  assert.deepEqual([finished.readable, finished.reminderCompleted, finished.detail.lastAssistantText], [true, true, 'Reply B']);
  const offList = { sessionId: 'x', completion: { ...staleA('x'), updatedAtMs: 500 } };
  assert.equal(preview({ task: offList }).readable, false, 'an off-list cache is unverified until the Host read lands');
  assert.equal(preview({ task: { ...offList, detail: { sessionId: 'x', status: 'idle', updatedAtMs: 900, lastAssistantText: 'Reply A' } } }).readable, true);
});

test('an empty cached completion never claims the reply is empty after a failed read', () => {
  const task = { sessionId: 'a', completion: { ...staleA('a'), text: '' } };
  const sessions = [row('a', 'idle', { observedTurnId: 'turn-a', liveCompleted: true })];
  const failed = preview({ task, sessions, selectedSessionId: 'a', detailError: 'read_failed' });
  assert.deepEqual([failed.detail, failed.detailError, failed.readable], [null, 'read_failed', false]);
  const unavailable = preview({ task, sessions: [], availability: 'unavailable', sessionsError: 'runtime_unavailable' });
  assert.deepEqual([unavailable.availability, unavailable.detail, unavailable.readable], ['unavailable', null, false]);
  const unread = preview({ task, sessions });
  assert.equal(unread.detail, null, 'no Host read yet: nothing to show, not an empty reply');
  const empty = preview({ task, sessions, selectedSessionId: 'a',
    appDetail: { sessionId: 'a', status: 'idle', hostStatus: 'idle', updatedAtMs: 2000, lastAssistantText: '' } });
  assert.equal(empty.detail.lastAssistantText, '', 'the Host confirmed the reply is empty');
});

test('a loaded full Host reply overrides the truncated saved completion', () => {
  const full = `${'x'.repeat(6500)}\n<deliver-assets>\n- report.md\n</deliver-assets>`;
  const saved = { ...staleA('a'), turnId: 'turn-b', text: full.slice(0, 6000), truncated: true, updatedAtMs: 2000 };
  // The Host persisted the same idle turn a moment after the client recorded it.
  const native = row('a', 'idle', { liveCompleted: true, updatedAtMs: 2003 });
  const task = { sessionId: 'a', completion: saved };
  const loading = preview({ task, sessions: [native], selectedSessionId: 'a', detailLoading: true });
  assert.equal(loading.detailLoading, true);
  assert.equal(loading.detail.lastAssistantText, saved.text);
  assert.equal(loading.readable, false, 'a pending Host read may still contradict the cache');
  const loaded = preview({ task, sessions: [native], selectedSessionId: 'a',
    appDetail: { sessionId: 'a', title: 'Task a', status: 'idle', updatedAtMs: 2003, lastAssistantText: full } });
  assert.equal(loaded.detail.lastAssistantText, full);
  assert.equal(loaded.detail.status, 'idle');
  assert.equal(loaded.session.liveCompleted, true);
  assert.equal(loaded.readable, true);
  assert.equal(loaded.reminderCompleted, true);
  const offList = preview({ task: { ...task, detail: { sessionId: 'a', status: 'idle', updatedAtMs: 2003, lastAssistantText: full } } });
  assert.equal(offList.detail.lastAssistantText, full, 'a directly read off-list detail also replaces the snapshot');
  const running = preview({ task, sessions: [native], selectedSessionId: 'a',
    appDetail: { sessionId: 'a', status: 'running', updatedAtMs: 2003, lastAssistantText: 'partial' } });
  assert.equal(running.detail.lastAssistantText, saved.text, 'a running read is not a full reply');
});

test('a failed detail read without cached text is neither shown nor readable', () => {
  const task = { sessionId: 'a', completion: { ...staleA('a'), text: '' }, error: 'runtime_unavailable' };
  const state = preview({ task, sessions: [row('a', 'idle', { observedTurnId: 'turn-a', liveCompleted: true })] });
  assert.equal(state.detail, null);
  assert.equal(state.readable, false);
  assert.equal(state.detailError, 'runtime_unavailable');
  const selectedError = preview({ task: { sessionId: 'a', completion: { ...staleA('a'), text: '' } }, selectedSessionId: 'a', detailError: 'busy',
    sessions: [row('a', 'idle', { observedTurnId: 'turn-a' })] });
  assert.deepEqual([selectedError.detail, selectedError.readable, selectedError.detailError], [null, false, 'busy']);
  const stale = preview({ task: { sessionId: 'a', completion: staleA('a'), error: 'runtime_unavailable' }, sessions: [row('a', 'error')] });
  assert.equal(stale.detail, null, 'the masked turn A text is not a fallback for turn B');
  assert.equal(stale.readable, false);
});

test('a failed read never acknowledges a cached reply, even without a known prior Host time', () => {
  const task = { sessionId: 'a', completion: { ...staleA('a'), afterHostUpdatedAtMs: null } };
  const sessions = [row('a', 'idle', { observedTurnId: 'turn-a', liveCompleted: true })];
  for (const failure of [{ detailError: 'read_failed', selectedSessionId: 'a' }, { task: { ...task, error: 'read_failed' } }]) {
    const state = preview({ task, sessions, ...failure });
    assert.deepEqual([state.detail?.lastAssistantText, state.readable], ['old reply A', false], JSON.stringify(failure));
  }
  assert.equal(preview({ task, sessions }).readable, true, 'with no failure the confirmed idle row still reads it');
});

test('expanded notices never split a 248px stack into crushed columns', () => {
  assert.equal(expandedNoticeColumns({ count: 25, availableHeight: 200 }), 1);
  assert.equal(expandedNoticeColumns({ count: 25, availableHeight: 200, availableWidth: 400 }), 2);
  assert.equal(expandedNoticeColumns({ count: 3, availableHeight: 200, availableWidth: 600 }), 1);
  assert.equal(expandedNoticeColumns({ count: 12, availableHeight: 20, availableWidth: 600 }), 3);
});

// The page wiring between the activity source, the unread inbox and the compact card, driven
// through the production renderCompactView/openTaskPreview with fake Host bridges.
const petApp = await readFile(new URL('../miniapp/client/pet-app.js', import.meta.url), 'utf8');
const previewWiring = (() => {
  const start = petApp.indexOf('function renderCompactView()'), end = petApp.indexOf('function focusFullPanel(', start);
  assert.ok(start >= 0 && end > start, 'missing compact preview wiring');
  return petApp.slice(start, end);
})();
const panelRead = (() => {
  const start = petApp.indexOf('function markPanelDetailRead('), end = petApp.indexOf('function initWorkbench()', start);
  assert.ok(start >= 0 && end > start, 'missing panel read wiring');
  return petApp.slice(start, end);
})();
const visibleRule = /isVisibleSession: ([^\n]*?),\n\s*onChange:/u.exec(petApp)?.[1];
assert.ok(visibleRule, 'missing the unread visibility rule');
const settle = () => new Promise((resolve) => setImmediate(resolve));
const flush = async () => { for (let i = 0; i < 6; i++) await settle(); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const listed = (id, status = 'idle') => ({ sessionId: id, title: `Task ${id}`, status, updatedAtMs: 1000 });
const record = (id, turnId, text) => ({ sessionId: id, turnId, title: `Task ${id}`, text, updatedAtMs: 500, viewed: false });

async function wiring(t, { sessions = [], records = [], session }) {
  const dom = new JSDOM('<!doctype html><button id="bell"><span class="desk-bell-badge"></span></button><div id="compact"></div>');
  const doc = dom.window.document;
  const posts = [], dismissed = [], streams = [], muted = new Set();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (options.method === 'POST') posts.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ records }) };
  };
  let list = () => Promise.resolve({ sessions });
  let serial = 0;
  const agent = {
    sessions: () => list(),
    session: (id) => id === undefined ? Promise.resolve(null) : session(id),
    observe(input, options) { const end = deferred(); streams.push({ input, options, end }); return end.promise; },
    cancel(id) { streams.find((stream) => stream.input.requestId === id)?.end.resolve(); },
  };
  const app = { availability: 'connecting', sessionsError: null, sessions: [], selectedSessionId: null, detail: null,
    detailLoading: false, detailRejected: false, detailError: null, detailErrorSessionId: null, workbenchOpen: true, originSession: null };
  const context = vm.createContext({ app, agent, notificationTask: null, bellView: '', notificationPreviews: null,
    reminders: { getState: () => ({ items: [], mutedIds: [...muted] }), dismiss: (id) => dismissed.push(id) }, completionSequence: 0,
    openInHost: (target) => ({ opened: target }), openSessionInHost: (sessionId) => ({ opened: sessionId }),
    narrowPanel: { matches: false },
    callBridge: (run) => { try { return Promise.resolve(run()); } catch (error) { return Promise.reject(error); } },
    errCode: (error) => error?.code || error?.message || 'unknown_error',
    mergeCompactTaskLists, deriveSessionProjects, buildTaskPreviewState, activeUnreadCompletion, hostConfirmsCompletion, hostSupersedesCompletion,
    isPermissionError: activity.isPermissionError, normalizeSession });
  vm.runInContext(`${previewWiring}
${panelRead}
    globalThis.api = { renderCompactView, openTaskPreview, recordSettledTurn, clearCompletedTasks, markPanelDetailRead, forgetMissingSession, openProjectInHost,
      visible: ${visibleRule}, task: () => notificationTask };`, context);
  const { api } = context;
  const bell = doc.getElementById('bell');
  const progress = createLiveProgress({ button: bell, isVisibleSession: (id, row) => api.visible(id, row),
    isPinnedSession: (id) => id === app.selectedSessionId || id === api.task()?.sessionId,
    onRestored: () => { if (app.availability === 'ready') void context.activitySource?.refresh(); } });
  context.liveProgress = progress;
  context.workbenchView = createCompactPetView({ container: doc.getElementById('compact'), onClose() {},
    onSelectChat: (sessionId) => context.activitySource?.selectSession(sessionId) });
  context.openWorkbench = async (view) => { context.workbenchView.open(view); api.renderCompactView(); };
  context.activitySource = createActivitySource({ agent, pollIntervalMs: 0, now: () => 2000, makeRequestId: () => `observer-${++serial}`,
    extraSessionIds: () => progress.unviewedSessionIds ?? [],
    openSessionId: () => api.task()?.sessionId ?? null,
    onSettled: (event) => api.recordSettledTurn(event),
    onSessionMissing: (id) => api.forgetMissingSession(id),
    onChange(snapshot) {
      Object.assign(app, { availability: snapshot.availability, sessionsError: snapshot.error, sessions: snapshot.sessions,
        selectedSessionId: snapshot.selectedSessionId, detail: snapshot.detail, detailLoading: snapshot.detailLoading,
        detailRejected: Boolean(snapshot.detailRejected), detailError: snapshot.detailError,
        detailErrorSessionId: snapshot.detailErrorSessionId });
      if (snapshot.availability !== 'ready') {
        if (snapshot.availability === 'not_permitted') context.notificationTask = null;
        progress.clear();
      }
      if (app.workbenchOpen) api.renderCompactView();
      progress.update(false, true);
    } });
  t.after(() => {
    context.activitySource.dispose(); progress.dispose(); context.workbenchView.dispose();
    globalThis.fetch = originalFetch; dom.window.close();
  });
  await flush();
  await context.activitySource.start(); await flush();
  const show = () => { api.renderCompactView(); progress.update(false, true); };
  return { app, api, context, progress, posts, dismissed, streams, bell, show, muted, doc,
    setList: (next) => { list = next; },
    emit: (event) => streams.at(-1).options.onEvent(event),
    viewed: async () => { await flush(); return posts.filter((change) => change.action === 'view'); },
    text: () => doc.querySelector('.compact-detail-reply').textContent,
    chatText: () => doc.querySelector('.compact-chat .chat-preview').hidden ? '' : doc.querySelector('.compact-chat .chat-preview').textContent,
    chatSteps: () => [...doc.querySelectorAll('.compact-chat .chat-steps li')].map((node) => node.textContent),
    chatHint: () => doc.querySelector('.compact-chat .chat-content .chat-status').textContent,
    status: () => doc.querySelector('.compact-detail-status').dataset.status,
    steps: () => [...doc.querySelectorAll('.compact-detail-steps li')].map((node) => node.textContent) };
}

domTest('C2/C4: a running task shows only its own progress and is read once that turn finishes', async (t) => {
  let reply = { status: 'running', updatedAtMs: 1500, lastAssistantText: 'Reply A' };
  const h = await wiring(t, { sessions: [listed('a')], session: async (id) => ({ ...listed(id), ...reply }) });
  h.emit({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
  h.progress.receive({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
  h.progress.receive({ type: 'tool.started', sessionId: 'a', turnId: 'turn-B', name: 'read_file' });
  h.api.openTaskPreview('a'); await flush(); h.show();
  assert.equal(h.text(), translate('desk.loading'), 'steps only: no stale previous reply');
  assert.equal(h.steps().length, 1);
  h.progress.receive({ type: 'text.delta', sessionId: 'a', turnId: 'turn-B', text: 'Streaming B' }); h.show();
  assert.equal(h.text(), 'Streaming B');
  assert.deepEqual([await h.viewed(), h.dismissed], [[], []], 'a running turn is never marked read');
  reply = { status: 'idle', updatedAtMs: 2500, lastAssistantText: 'Reply B' };
  h.emit({ type: 'turn.finished', sessionId: 'a', turnId: 'turn-B', status: 'finished', text: 'Reply B' });
  await flush(); h.show();
  assert.equal(h.text(), 'Reply B');
  assert.deepEqual(h.dismissed, ['a']);
  assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'a', turnId: 'turn-B' }]);
  assert.equal(h.progress.unread.length, 0);
});

domTest('C1: an off-list permission denial hides the cached reply and never marks it read', async (t) => {
  const denied = { code: 'PERMISSION_DENIED', message: 'permission_denied' };
  let revoked = false;
  const h = await wiring(t, { records: [record('x', 'turn-A', 'cached reply')],
    session: async (id) => { if (revoked) throw denied; return listed(id); } });
  assert.equal(h.progress.unread.length, 1);
  revoked = true;
  h.setList(async () => { throw denied; });
  h.api.openTaskPreview('x'); await flush(); h.show();
  assert.equal(h.api.task(), null);
  assert.equal(h.app.availability, 'not_permitted');
  assert.equal(h.text().includes('cached reply'), false);
  assert.deepEqual(await h.viewed(), []);
  assert.deepEqual([h.progress.unread.length, h.bell.hidden], [0, true]);
});

domTest('C1: cached completions stay hidden while the observer is down or reconnecting', async (t) => {
  const h = await wiring(t, { sessions: [listed('a'), listed('b')], records: [record('a', 'turn-A', 'cached reply'), record('b', 'turn-A', 'other reply')],
    session: async (id) => ({ ...listed(id), lastAssistantText: 'cached reply' }) });
  h.api.openTaskPreview('a'); await flush(); h.show();
  assert.equal(h.text(), 'cached reply');
  assert.deepEqual([h.progress.unread.map((row) => row.sessionId), h.bell.hidden], [['b'], false]);
  // The Host resolves session.observe when session:read is switched off.
  h.streams[0].end.resolve(); await flush(); h.show();
  assert.equal(h.app.availability, 'unavailable');
  assert.deepEqual([h.progress.unread.length, h.bell.hidden, h.text()], [0, true, translate('desk.unavailable')]);
  const reconnect = h.context.activitySource.refresh(); h.show();
  assert.equal(h.app.availability, 'connecting');
  assert.deepEqual([h.progress.unread.length, h.bell.hidden, h.text()], [0, true, translate('desk.unavailable')]);
  await reconnect; await flush(); h.show();
  assert.deepEqual([h.app.availability, h.progress.unread.map((row) => row.sessionId), h.bell.hidden], ['ready', ['b'], false]);
  assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'a', turnId: 'turn-A' }]);
});

domTest('I1: a later aborted or failed turn drops the unread badge with the bell list', async (t) => {
  for (const status of ['aborted', 'error']) {
    const h = await wiring(t, { sessions: [listed('a')], records: [record('a', 'turn-A', 'Reply A')], session: async (id) => listed(id) });
    h.show();
    assert.equal(h.bell.querySelector('.desk-bell-badge').textContent, '1');
    h.emit({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
    h.emit({ type: 'turn.finished', sessionId: 'a', turnId: 'turn-B', status });
    h.show();
    const tasks = buildBellTasks({ sessions: h.app.sessions, unread: h.progress.unread, reminderItems: [], labels,
      getProgress: () => null, getNotificationText: () => '' });
    assert.deepEqual([h.progress.unread.length, h.bell.hidden, tasks.length], [0, true, 0], status);
  }
});

domTest('C3: an off-list Host error read replaces the cached completion on screen', async (t) => {
  let failed = false;
  const h = await wiring(t, { records: [record('x', 'turn-A', 'Reply A')],
    session: async (id) => failed
      ? ({ sessionId: id, status: 'error', error: { message: 'new error' }, updatedAtMs: 1001, lastAssistantText: 'Reply A' })
      : listed(id) });
  failed = true;
  h.api.openTaskPreview('x'); await flush(); h.show();
  assert.deepEqual([h.status(), h.text()], ['error', 'new error']);
  assert.deepEqual(await h.viewed(), []);
});

domTest('I2: an empty cached completion shows the read failure, never an empty reply', async (t) => {
  for (const [code, expected] of [['read_failed', translate('desk.replyFailed', { code: 'read_failed' })], ['RUNTIME_UNAVAILABLE', translate('desk.unavailable')]]) {
    const h = await wiring(t, { sessions: [listed('a')], records: [record('a', 'turn-A', '')], session: async () => { throw { code }; } });
    h.api.openTaskPreview('a'); await flush(); h.show();
    assert.equal(h.text(), expected, code);
    assert.deepEqual(await h.viewed(), [], code);
  }
});

domTest('C1: an off-list permission denial revokes at once, even while a refresh is pending', async (t) => {
  const denied = { code: 'PERMISSION_DENIED', message: 'permission_denied' };
  let revoked = false;
  const h = await wiring(t, { sessions: [listed('a')], records: [record('x', 'turn-A', 'cached reply A')],
    session: async (id) => { if (revoked) throw denied; return listed(id); } });
  h.show();
  assert.deepEqual([h.progress.unread.length, h.bell.hidden], [1, false]);
  revoked = true;
  const pending = deferred();
  h.setList(() => pending.promise);
  void h.context.activitySource.refresh();
  h.api.openTaskPreview('x'); await flush(); h.show();
  assert.equal(h.app.availability, 'not_permitted', 'revoked before the pending refresh answers');
  assert.deepEqual([h.progress.unread.length, h.bell.hidden], [0, true]);
  assert.equal(h.text().includes('cached reply A'), false);
  assert.deepEqual(await h.viewed(), []);
  pending.resolve({ sessions: [listed('a')] }); await flush(); h.show();
  assert.equal(h.app.availability, 'not_permitted');
});

domTest('C2: a stale Host read after turn B finishes never shows turn A or marks turn B read', async (t) => {
  for (const cached of ['Short B', '']) {
    let reply = { status: 'idle', updatedAtMs: 100, lastAssistantText: 'Reply A' };
    let listedAt = 100;
    const h = await wiring(t, { session: async (id) => ({ ...listed(id), ...reply }) });
    h.setList(async () => ({ sessions: [{ ...listed('a'), updatedAtMs: listedAt }] }));
    await h.context.activitySource.refresh(); await flush();
    h.emit({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
    h.emit({ type: 'turn.finished', sessionId: 'a', turnId: 'turn-B', status: 'finished', text: cached });
    await flush();
    h.api.openTaskPreview('a'); await flush(); h.show();
    assert.equal(h.text().includes('Reply A'), false, `${cached || 'empty'}: turn A reply hidden`);
    if (cached) assert.equal(h.text(), cached);
    assert.deepEqual(await h.viewed(), [], `${cached || 'empty'}: turn B is not read on a stale Host answer`);
    reply = { status: 'idle', updatedAtMs: 105, lastAssistantText: cached || 'Short B full text' };
    listedAt = 105;
    await h.context.activitySource.refresh(); await flush(); h.show();
    assert.equal(h.text(), cached || 'Short B full text', 'a complete cached reply is never replaced');
    assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'a', turnId: 'turn-B' }], cached || 'empty');
  }
});

domTest('I2: a deleted task reports session_not_found instead of loading or its cached reply', async (t) => {
  for (const [text, missing] of [['', { code: 'SESSION_NOT_FOUND' }], ['cached', { code: 'SESSION_NOT_FOUND' }], ['', null], ['cached', null]]) {
    const label = `${text || 'empty'} / ${missing ? 'rejected' : 'null'}`;
    const h = await wiring(t, { sessions: [listed('a')], records: [record('a', 'turn-A', text)],
      session: async () => { if (missing) throw missing; return null; } });
    h.api.openTaskPreview('a'); await flush(); h.show();
    const expected = translate('desk.replyFailed', { code: 'session_not_found' });
    assert.deepEqual([h.app.detailLoading, h.app.detailError, h.text()], [false, 'session_not_found', expected], label);
    // The deleted task leaves the bell: its unread completion is read and its reminder dismissed.
    assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'a', turnId: 'turn-A' }], label);
    assert.deepEqual([h.progress.unread.length, h.dismissed.includes('a')], [0, true], label);
    // The next snapshot no longer lists the deleted task and clears the activity error.
    h.setList(async () => ({ sessions: [] }));
    await h.context.activitySource.refresh(); await flush(); h.show();
    assert.equal(h.text(), expected, `${label}: still failed after the next snapshot`);
  }
});

test('a synthetic pet task without a Host read shows an empty reply, not loading', () => {
  const state = preview({ task: { sessionId: 'pet:demo', row: { sessionId: 'pet:demo', title: 'Demo', status: 'idle', updatedAtMs: 1 } } });
  assert.deepEqual([state.detail?.lastAssistantText, state.detailLoading, state.canOpenHost], ['', false, false]);
});

domTest('C2: after a reconnect, a stale Host list and read never show turn A or mark turn B read', async (t) => {
  for (const cached of ['Short B', '']) {
    let reply = { status: 'idle', updatedAtMs: 100, lastAssistantText: 'Reply A' };
    let listedAt = 100;
    const h = await wiring(t, { session: async (id) => ({ ...listed(id), ...reply }) });
    h.setList(async () => ({ sessions: [{ ...listed('a'), updatedAtMs: listedAt }] }));
    await h.context.activitySource.refresh(); await flush();
    h.emit({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
    h.emit({ type: 'turn.finished', sessionId: 'a', turnId: 'turn-B', status: 'finished', text: cached });
    assert.equal(h.progress.unread[0].afterHostUpdatedAtMs, 100);
    // The observer drops and reconnects; the Host list and read still lag at turn A.
    h.streams.at(-1).end.resolve(); await flush();
    await h.context.activitySource.refresh(); await flush();
    assert.equal(h.app.availability, 'ready');
    h.api.openTaskPreview('a'); await flush(); h.show();
    const label = cached || 'empty';
    assert.equal(h.text().includes('Reply A'), false, `${label}: turn A reply hidden`);
    if (cached) assert.equal(h.text(), cached);
    assert.deepEqual(await h.viewed(), [], `${label}: turn B is not read on a stale Host answer`);
    reply = { status: 'idle', updatedAtMs: 105, lastAssistantText: cached || 'Short B full text' };
    listedAt = 105;
    await h.context.activitySource.refresh(); await flush(); h.show();
    assert.equal(h.text(), cached || 'Short B full text');
    assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'a', turnId: 'turn-B' }], label);
  }
});

test('a truncated cached reply upgrades only to a newer Host reply it is the start of', () => {
  const full = 'y'.repeat(8000);
  const saved = { ...staleA('a'), turnId: 'turn-b', text: full.slice(0, 6000), truncated: true, exactPrefix: true, afterHostUpdatedAtMs: 100 };
  const sessions = [row('a', 'idle', { observedTurnId: 'turn-b', liveCompleted: true, updatedAtMs: 100 })];
  const read = (patch) => preview({ task: { sessionId: 'a', completion: saved }, sessions, selectedSessionId: 'a',
    appDetail: { sessionId: 'a', status: 'idle', hostStatus: 'idle', observedTurnId: 'turn-b', ...patch } });
  const upgraded = read({ updatedAtMs: 105, lastAssistantText: full });
  assert.deepEqual([upgraded.detail.lastAssistantText.length, upgraded.readable], [8000, true]);
  const other = read({ updatedAtMs: 105, lastAssistantText: `z${full}` });
  assert.deepEqual([other.detail.lastAssistantText === saved.text, other.readable], [true, false], 'another reply is not this turn');
  const stale = read({ updatedAtMs: 100, lastAssistantText: full });
  assert.deepEqual([stale.detail.lastAssistantText === saved.text, stale.readable], [true, false], 'not newer than the turn before it');
  const exact = (reply) => preview({ task: { sessionId: 'a', completion: { ...saved, text: 'Short B', truncated: false } }, sessions, selectedSessionId: 'a',
    appDetail: { sessionId: 'a', status: 'idle', hostStatus: 'idle', observedTurnId: 'turn-b', updatedAtMs: 105, lastAssistantText: reply } });
  assert.deepEqual([exact('Short B and more').detail.lastAssistantText, exact('Short B and more').readable], ['Short B', false],
    'a whole cached reply is confirmed only by the same Host reply');
  assert.deepEqual([exact('Short B').detail.lastAssistantText, exact('Short B').readable], ['Short B', true]);
});

test('an upper-case SESSION_NOT_FOUND drops the cached reply like the lower-case code', () => {
  const state = preview({ task: { sessionId: 'x', completion: staleA('x'), error: 'SESSION_NOT_FOUND' } });
  assert.deepEqual([state.detail, state.detailError, state.readable], [null, 'SESSION_NOT_FOUND', false]);
});

domTest('reopening a deleted off-list task on a 3.1.20+ Host shows session_not_found and purges its cache', async (t) => {
  for (const missing of [{ code: 'SESSION_NOT_FOUND', message: 'session_not_found' }, null]) {
    let deleted = false;
    const h = await wiring(t, { records: [record('x', 'turn-A', 'cached reply')],
      session: async (id) => { if (!deleted) return listed(id); if (missing) throw missing; return null; } });
    deleted = true;
    h.api.openTaskPreview('x'); await flush(); h.show();
    assert.equal(h.text(), translate('desk.replyFailed', { code: 'session_not_found' }));
    assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'x', turnId: 'turn-A' }]);
    assert.deepEqual([h.progress.unread.length, h.bell.hidden, h.dismissed], [0, true, ['x']]);
  }
});

domTest('an observed off-list task deleted outside the pet leaves the bell at the next snapshot', async (t) => {
  let deleted = false;
  const h = await wiring(t, { session: async (id) => deleted ? null : { ...listed(id), lastAssistantText: 'Reply A' } });
  h.emit({ type: 'turn.started', sessionId: 'x', turnId: 'turn-A' });
  h.emit({ type: 'turn.finished', sessionId: 'x', turnId: 'turn-A', status: 'finished', text: 'Reply A' });
  await flush(); h.show();
  assert.equal(h.progress.unread.length, 1);
  deleted = true;
  await h.context.activitySource.refresh(); await flush(); h.show();
  assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'x', turnId: 'turn-A' }]);
  assert.deepEqual([h.progress.unread.length, h.dismissed], [0, ['x']]);
});

domTest('with no conversation history the compact chat still offers the default workspace', async (t) => {
  const h = await wiring(t, { session: async (id) => listed(id) });
  const updates = [];
  const update = h.context.workbenchView.update;
  h.context.workbenchView.update = (next) => { updates.push(next); return update(next); };
  h.api.renderCompactView();
  assert.equal(JSON.stringify(updates.at(-1).projects), JSON.stringify([{ id: 'default', path: '', name: '' }]));
  assert.equal(JSON.stringify(h.api.openProjectInHost('default')), JSON.stringify({ opened: { id: 'home' } }));
  Object.assign(h.app, { availability: 'unavailable' });
  h.api.renderCompactView();
  assert.equal(updates.at(-1).projects.length, 0, 'no workspace is offered while the Host is not ready');
});

domTest('muting a task hides its unread completion from the badge', async (t) => {
  const h = await wiring(t, { sessions: [listed('a')], records: [record('a', 'turn-A', 'Reply A')], session: async (id) => listed(id) });
  h.show();
  assert.equal(h.progress.unread.length, 1);
  h.muted.add('a'); h.show();
  assert.deepEqual([h.progress.unread.length, h.bell.hidden], [0, true]);
});

domTest('clearing completed tasks also reads their unread completions', async (t) => {
  const h = await wiring(t, { sessions: [listed('a'), listed('b')], records: [record('a', 'turn-A', 'Reply A'), record('b', 'turn-B', 'Reply B')],
    session: async (id) => listed(id) });
  h.api.clearCompletedTasks();
  assert.deepEqual((await h.viewed()).map((change) => change.sessionId).sort(), ['a', 'b']);
  assert.equal(h.progress.unread.length, 0);
});

domTest('the panel reads an unread completion only from a Host detail newer than the turn before it', async (t) => {
  const h = await wiring(t, { sessions: [listed('a')], records: [{ ...record('a', 'turn-B', 'Reply B'), afterHostUpdatedAtMs: 1000 }],
    session: async (id) => listed(id) });
  Object.assign(h.context, { document: { hidden: false }, panelNavigation: { getState: () => ({ tab: 'tasks' }) } });
  Object.assign(h.app, { mode: 'panel' });
  const session = h.app.sessions[0];
  h.api.markPanelDetailRead(session, { sessionId: 'a', status: 'idle', updatedAtMs: 1000, lastAssistantText: 'Reply A' });
  assert.deepEqual([await h.viewed(), h.dismissed], [[], []]);
  h.api.markPanelDetailRead(session, { sessionId: 'a', status: 'idle', updatedAtMs: 1001, lastAssistantText: 'Reply B' });
  assert.deepEqual([await h.viewed(), h.dismissed], [[{ action: 'view', sessionId: 'a', turnId: 'turn-B' }], ['a']]);
});

domTest('the Host time of a completion is taken when its turn starts, not when the finish arrives', async (t) => {
  let reply = { status: 'idle', updatedAtMs: 1000, lastAssistantText: 'Reply A' };
  let listedAt = 1000;
  const h = await wiring(t, { session: async (id) => ({ ...listed(id), ...reply }) });
  h.setList(async () => ({ sessions: [{ ...listed('a'), updatedAtMs: listedAt }] }));
  await h.context.activitySource.refresh(); await flush();
  h.emit({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
  // The Host finishes turn B and a poll sees it before the observer delivers turn.finished.
  reply = { status: 'idle', updatedAtMs: 1100, lastAssistantText: 'Reply B' };
  listedAt = 1100;
  await h.context.activitySource.refresh(); await flush();
  h.emit({ type: 'turn.finished', sessionId: 'a', turnId: 'turn-B', status: 'finished', text: 'Reply B' });
  assert.equal(h.progress.unread[0].afterHostUpdatedAtMs, 1000);
  h.api.openTaskPreview('a'); await flush(); h.show();
  assert.equal(h.text(), 'Reply B');
  assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'a', turnId: 'turn-B' }]);
});

domTest('two turns between snapshots: turn A\u2019s newer Host record never confirms turn B', async (t) => {
  let reply = { status: 'idle', updatedAtMs: 1000, lastAssistantText: 'Old' };
  let listedAt = 1000;
  const h = await wiring(t, { session: async (id) => ({ ...listed(id), ...reply }) });
  h.setList(async () => ({ sessions: [{ ...listed('a'), updatedAtMs: listedAt }] }));
  await h.context.activitySource.refresh(); await flush();
  h.emit({ type: 'turn.started', sessionId: 'a', turnId: 'turn-A' });
  h.emit({ type: 'turn.finished', sessionId: 'a', turnId: 'turn-A', status: 'finished', text: 'Reply A' });
  h.emit({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
  h.emit({ type: 'turn.finished', sessionId: 'a', turnId: 'turn-B', status: 'finished', text: 'Short B' });
  reply = { status: 'idle', updatedAtMs: 1100, lastAssistantText: 'Reply A' };
  h.api.openTaskPreview('a'); await flush(); h.show();
  assert.equal(h.text(), 'Short B');
  assert.deepEqual(await h.viewed(), [], 'turn A\u2019s record is not turn B\u2019s reply');
  reply = { status: 'idle', updatedAtMs: 1200, lastAssistantText: 'Short B' };
  listedAt = 1200;
  await h.context.activitySource.refresh(); await flush(); h.show();
  assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'a', turnId: 'turn-B' }]);
});

domTest('a reply longer than the streamed tail is read whole from the Host and acknowledged', async (t) => {
  const full = `${'b'.repeat(11)}${'a'.repeat(25_000)}`;
  let reply = { status: 'idle', updatedAtMs: 1000, lastAssistantText: 'Old' };
  const h = await wiring(t, { session: async (id) => ({ ...listed(id), ...reply }) });
  h.setList(async () => ({ sessions: [{ ...listed('a'), updatedAtMs: 1000 }] }));
  await h.context.activitySource.refresh(); await flush();
  h.emit({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
  h.progress.receive({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
  for (let i = 0; i < full.length; i += 5000) h.progress.receive({ type: 'text.delta', sessionId: 'a', turnId: 'turn-B', text: full.slice(i, i + 5000) });
  // The Host could not read the final reply, so turn.finished carries no text.
  h.emit({ type: 'turn.finished', sessionId: 'a', turnId: 'turn-B', status: 'finished' });
  reply = { status: 'idle', updatedAtMs: 1100, lastAssistantText: full };
  h.api.openTaskPreview('a'); await flush(); h.show();
  assert.equal(h.text().length, full.length);
  assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'a', turnId: 'turn-B' }]);
});

domTest('F-5276a6: Compact Chat shows the active turn stream and steps instead of the previous turn reply', async (t) => {
  let reply = { status: 'running', updatedAtMs: 1500, lastAssistantText: 'Reply A' };
  const h = await wiring(t, { sessions: [listed('a', 'running')], session: async (id) => ({ ...listed(id, reply.status), ...reply }) });
  h.emit({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
  h.progress.receive({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
  h.progress.receive({ type: 'tool.started', sessionId: 'a', turnId: 'turn-B', name: 'read_file' });
  await h.context.activitySource.selectSession('a');
  await h.context.openWorkbench('chat');
  h.show();
  assert.equal(h.chatText(), '', 'running turn without text never shows previous Reply A');
  assert.equal(h.chatSteps().length, 1, 'Compact Chat renders live tool steps before streaming');
  assert.equal(h.chatHint().includes(translate('desk.replyEmpty')), false, 'running turn never claims reply is empty');
  h.progress.receive({ type: 'text.delta', sessionId: 'a', turnId: 'turn-B', text: 'Streaming B' });
  h.progress.receive({ type: 'tool.started', sessionId: 'a', turnId: 'turn-B', name: 'grep' });
  h.show();
  assert.equal(h.chatText(), 'Streaming B');
  assert.equal(h.chatSteps().length, 2, 'Compact Chat keeps rendering live tool steps during streaming');
  assert.deepEqual(await h.viewed(), []);
  reply = { status: 'idle', updatedAtMs: 2500, lastAssistantText: 'Final B' };
  h.setList(async () => ({ sessions: [{ ...listed('a', 'idle'), updatedAtMs: 2500 }] }));
  h.emit({ type: 'turn.finished', sessionId: 'a', turnId: 'turn-B', status: 'finished', text: 'Final B' });
  await flush(); h.show();
  assert.equal(h.chatText(), 'Final B');
  assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'a', turnId: 'turn-B' }]);
  await h.context.activitySource.refresh(); await flush(); h.show();
  assert.equal(h.chatText(), 'Final B');
});

domTest('Compact Chat retains the observed turn final reply while detail read is pending, lagging on turn A, or failing', async (t) => {
  const pendingRead = deferred(), pendingLong = deferred(), pendingMuted = deferred();
  const longReply = `HEAD-${'B'.repeat(8040)}-TAIL`;
  let mode = 'init';
  let listedAt = 1000;
  const h = await wiring(t, {
    sessions: [{ ...listed('a', 'idle'), updatedAtMs: 1000 }],
    session: async (id) => {
      if (mode === 'pending') return pendingRead.promise;
      if (mode === 'stale-A') return { ...listed(id, 'idle'), updatedAtMs: 1100, lastAssistantText: 'Reply A' };
      if (mode === 'fail' || mode === 'fail-muted') throw { code: 'read_failed' };
      if (mode === 'final-B') return { ...listed(id, 'idle'), updatedAtMs: 1200, lastAssistantText: 'Final B' };
      if (mode === 'pending-long') return pendingLong.promise;
      if (mode === 'done-long') return { ...listed(id, 'idle'), updatedAtMs: 1400, lastAssistantText: longReply };
      if (mode === 'pending-muted') return pendingMuted.promise;
      if (mode === 'done-muted') return { ...listed(id, 'idle'), updatedAtMs: 1600, lastAssistantText: 'Muted Final C' };
      return { ...listed(id, 'idle'), updatedAtMs: 1000, lastAssistantText: 'Old' };
    },
  });
  h.setList(async () => ({ sessions: [{ ...listed('a', 'idle'), updatedAtMs: listedAt }] }));
  await h.context.activitySource.refresh(); await flush();
  await h.context.activitySource.selectSession('a');
  await h.context.openWorkbench('chat');
  await flush(); h.show();

  h.emit({ type: 'turn.started', sessionId: 'a', turnId: 'turn-A' });
  h.emit({ type: 'turn.finished', sessionId: 'a', turnId: 'turn-A', status: 'finished', text: 'Reply A' });
  h.emit({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
  h.progress.receive({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
  h.progress.receive({ type: 'text.delta', sessionId: 'a', turnId: 'turn-B', text: 'Streaming B' });
  h.show();
  assert.equal(h.chatText(), 'Streaming B');

  // 1. Turn B finishes while detail read is still in flight: Compact Chat must keep Final B (no blank/loading flash).
  mode = 'pending';
  h.emit({ type: 'turn.finished', sessionId: 'a', turnId: 'turn-B', status: 'finished', text: 'Final B' });
  await settle(); h.show();
  assert.equal(h.chatText(), 'Final B', 'pending detail read keeps observed turn B final text');
  assert.equal(h.chatHint().includes(translate('desk.loading')), false);

  // 2. Host detail read lags and returns turn A: Compact Chat must still display Final B and keep turn B unread.
  pendingRead.resolve({ ...listed('a', 'idle'), updatedAtMs: 1100, lastAssistantText: 'Reply A' });
  await flush(); h.show();
  assert.equal(h.chatText(), 'Final B', 'lagging Host detail for turn A never overwrites observed turn B in Compact Chat');
  assert.deepEqual(await h.viewed(), []);

  // 3. Subsequent detail read fails transiently: Compact Chat still shows Final B rather than read_failed.
  mode = 'fail';
  await h.context.activitySource.refresh(); await flush(); h.show();
  assert.equal(h.chatText(), 'Final B', 'transient detail read failure preserves unconfirmed observed turn B');
  assert.equal(h.chatHint().includes('read_failed'), false);

  // 4. Once Host commits Final B, Compact Chat displays Final B and marks turn B viewed.
  mode = 'final-B';
  listedAt = 1200;
  await h.context.activitySource.refresh(); await flush(); h.show();
  assert.equal(h.chatText(), 'Final B');
  assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'a', turnId: 'turn-B' }]);

  // 5. Long >6000-char live replies stay full-length in Compact Chat while detail read is pending (never clipped to 6000-char inbox cap).
  mode = 'pending-long';
  h.emit({ type: 'turn.started', sessionId: 'a', turnId: 'turn-long' });
  h.progress.receive({ type: 'turn.started', sessionId: 'a', turnId: 'turn-long' });
  h.progress.receive({ type: 'text.delta', sessionId: 'a', turnId: 'turn-long', text: longReply });
  h.show();
  assert.equal(h.chatText().length, longReply.length);
  h.emit({ type: 'turn.finished', sessionId: 'a', turnId: 'turn-long', status: 'finished', text: longReply });
  await settle(); h.show();
  assert.equal(h.chatText().length, longReply.length, 'pending read never shrinks 8049-char reply to 6000-char inbox preview');
  assert.equal(h.chatText().endsWith('-TAIL'), true);
  mode = 'done-long';
  listedAt = 1400;
  pendingLong.resolve({ ...listed('a', 'idle'), updatedAtMs: 1400, lastAssistantText: longReply });
  await flush(); h.show();
  assert.equal(h.chatText().length, longReply.length);

  // 6. Muted session: bell stays suppressed (unread = 0), yet Compact Chat retains completed text across pending/lagging/failed reads.
  h.muted.add('a');
  mode = 'pending-muted';
  h.emit({ type: 'turn.started', sessionId: 'a', turnId: 'turn-C' });
  h.emit({ type: 'turn.finished', sessionId: 'a', turnId: 'turn-C', status: 'finished', text: 'Muted Final C' });
  await settle(); h.show();
  assert.equal(h.progress.unread.length, 0, 'muted session stays hidden from bell unread');
  assert.equal(h.chatText(), 'Muted Final C', 'muted session keeps live completion in Compact Chat while pending');
  pendingMuted.resolve({ ...listed('a', 'idle'), updatedAtMs: 1500, lastAssistantText: longReply });
  await flush(); h.show();
  assert.equal(h.chatText(), 'Muted Final C', 'muted session rejects stale previous turn reply');
  mode = 'fail-muted';
  await h.context.activitySource.refresh(); await flush(); h.show();
  assert.equal(h.chatText(), 'Muted Final C', 'muted session survives transient detail read failure');
  mode = 'done-muted';
  listedAt = 1600;
  await h.context.activitySource.refresh(); await flush(); h.show();
  assert.equal(h.chatText(), 'Muted Final C');
  h.muted.delete('a');
  h.show();
  assert.equal(h.progress.unread.length, 0, 'confirmed muted turn was acknowledged on view');

  // 7. Legacy Host without turnId after restart with persisted `observed-1` never resurrects pre-restart text A.
  const pendingLegacy = deferred();
  let legacyMode = 'init';
  const leg = await wiring(t, {
    sessions: [{ ...listed('a', 'idle'), updatedAtMs: 1000 }],
    records: [{ ...record('a', 'observed-1', 'Pre-restart A'), updatedAtMs: 500, exactPrefix: true }],
    session: async (id) => legacyMode === 'pending' ? pendingLegacy.promise
      : { ...listed(id, 'idle'), updatedAtMs: 1000, lastAssistantText: 'Pre-restart A' },
  });
  await leg.context.activitySource.selectSession('a');
  await leg.context.openWorkbench('chat');
  await flush(); leg.show();
  legacyMode = 'pending';
  leg.emit({ type: 'turn.started', sessionId: 'a' });
  leg.emit({ type: 'turn.finished', sessionId: 'a', status: 'finished', text: 'Fresh Legacy B' });
  await settle(); leg.show();
  assert.equal(leg.chatText(), 'Fresh Legacy B', 'legacy completion without turnId never collides with pre-restart observed-1');

  // Legacy 3.1.6 global finish carrying neither turnId nor text also overwrites pre-restart observed-1 instead of reviving it.
  const pendingLegacyEmpty = deferred();
  let legEmptyMode = 'init';
  const legEmpty = await wiring(t, {
    sessions: [{ ...listed('a', 'idle'), updatedAtMs: 1000 }],
    records: [{ ...record('a', 'observed-1', 'Pre-restart A'), updatedAtMs: 500, exactPrefix: true }],
    session: async (id) => legEmptyMode === 'pending' ? pendingLegacyEmpty.promise
      : { ...listed(id, 'idle'), updatedAtMs: 1000, lastAssistantText: 'Pre-restart A' },
  });
  await legEmpty.context.activitySource.selectSession('a');
  await legEmpty.context.openWorkbench('chat');
  await flush(); legEmpty.show();
  legEmptyMode = 'pending';
  legEmpty.emit({ type: 'turn.started', sessionId: 'a' });
  legEmpty.emit({ type: 'turn.finished', sessionId: 'a', status: 'finished' });
  await settle(); legEmpty.show();
  assert.equal(legEmpty.chatText(), '', 'no-text legacy finish waits for Host read rather than reviving pre-restart observed-1');

  // 8. Consecutive >6000-char replies A and B sharing the same 6000-char prefix: stale A must never confirm/retire full B,
  // and 10 unrelated background completions while pending must never evict active selected session 'a'.
  const sharedPrefix = 'P'.repeat(6010);
  const longA = `${sharedPrefix}-STALE-A`;
  const longB = `${sharedPrefix}-FRESH-B`;
  const pendingShared = deferred();
  let sharedMode = 'init';
  const sh = await wiring(t, {
    sessions: [{ ...listed('a', 'idle'), updatedAtMs: 1000 }],
    session: async (id) => {
      if (id !== 'a') return listed(id, 'idle');
      if (sharedMode === 'init') return { ...listed('a', 'idle'), updatedAtMs: 1000, lastAssistantText: 'Baseline' };
      if (sharedMode === 'pending') return pendingShared.promise;
      if (sharedMode === 'stale-long-A') return { ...listed('a', 'idle'), updatedAtMs: 2200, lastAssistantText: longA };
      return { ...listed('a', 'idle'), updatedAtMs: 2400, lastAssistantText: longB };
    },
  });
  await sh.context.activitySource.selectSession('a');
  await sh.context.openWorkbench('chat');
  await flush(); sh.show();
  sh.emit({ type: 'turn.started', sessionId: 'a', turnId: 't-long-A' });
  sh.emit({ type: 'turn.finished', sessionId: 'a', turnId: 't-long-A', status: 'finished', text: longA });
  sharedMode = 'pending';
  sh.emit({ type: 'turn.started', sessionId: 'a', turnId: 't-long-B' });
  sh.emit({ type: 'turn.finished', sessionId: 'a', turnId: 't-long-B', status: 'finished', text: longB });
  for (let idx = 0; idx < 10; idx++) {
    sh.emit({ type: 'turn.started', sessionId: `bg-${idx}`, turnId: `bg-t-${idx}` });
    sh.emit({ type: 'turn.finished', sessionId: `bg-${idx}`, turnId: `bg-t-${idx}`, status: 'finished', text: `BG ${idx}` });
  }
  await settle(); sh.show();
  assert.equal(sh.chatText(), longB, '10 unrelated background completions never evict active selected session');
  pendingShared.resolve({ ...listed('a', 'idle'), updatedAtMs: 2200, lastAssistantText: longA });
  await flush(); sh.show();
  assert.equal(sh.chatText(), longB, '6000-char inbox prefix match on stale longA must never confirm/retire full longB');
  assert.equal(sh.progress.settled('a')?.text, longB);
  assert.deepEqual((await sh.viewed()).filter((v) => v.sessionId === 'a'), []);
  sharedMode = 'confirmed-B';
  sh.setList(async () => ({ sessions: [{ ...listed('a', 'idle'), updatedAtMs: 2400 }] }));
  await sh.context.activitySource.refresh(); await flush(); sh.show();
  assert.equal(sh.chatText(), longB);
  assert.equal(sh.progress.settled('a'), null);
  assert.deepEqual((await sh.viewed()).filter((v) => v.sessionId === 'a'), [{ action: 'view', sessionId: 'a', turnId: 't-long-B' }]);
});

domTest('F-36a950: a legacy 6000-char cached preview without truncated flag is still replaced by the full Host reply', async (t) => {
  const full = `${'x'.repeat(6000)}\n\nTail conclusion`;
  const h = await wiring(t, {
    sessions: [{ ...listed('a'), updatedAtMs: 2000 }],
    records: [{ ...record('a', 'turn-A', full.slice(0, 6000)), afterHostUpdatedAtMs: 1000 }],
    session: async (id) => ({ ...listed(id), updatedAtMs: 2000, lastAssistantText: full }),
  });
  h.api.openTaskPreview('a'); await flush(); h.show();
  assert.equal(h.text().includes('Tail conclusion'), true);
  assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'a', turnId: 'turn-A' }]);
});

domTest('a delayed SESSION_NOT_FOUND from an older read never clears or corrupts a newer turn card', async (t) => {
  for (const staleOutcome of ['reject', 'null']) {
    const firstRead = deferred();
    let calls = 0;
    const h = await wiring(t, {
      records: [record('x', 'turn-A', 'Old A')],
      session: async (id) => ++calls === 1 ? listed(id) : calls === 2 ? firstRead.promise : deferred().promise,
    });
    h.api.openTaskPreview('x');
    h.emit({ type: 'turn.started', sessionId: 'x', turnId: 'turn-B' });
    h.emit({ type: 'turn.finished', sessionId: 'x', turnId: 'turn-B', status: 'finished', text: 'Fresh B' });
    await flush();
    if (staleOutcome === 'reject') firstRead.reject({ code: 'SESSION_NOT_FOUND' });
    else firstRead.resolve(null);
    await flush(); h.show();
    assert.deepEqual(h.progress.unread.map((row) => row.turnId), ['turn-B']);
    assert.equal(h.text(), 'Fresh B', staleOutcome);
    assert.deepEqual(await h.viewed(), []);
  }

  // Also when the stale response arrives while turn B is still running (before turn B finishes).
  const midTurnRead = deferred();
  let midCalls = 0;
  const running = await wiring(t, {
    records: [record('x', 'turn-A', 'Old A')],
    session: async (id) => ++midCalls === 1 ? listed(id) : midCalls === 2 ? midTurnRead.promise : deferred().promise,
  });
  running.api.openTaskPreview('x');
  running.emit({ type: 'turn.started', sessionId: 'x', turnId: 'turn-B' });
  running.progress.receive({ type: 'turn.started', sessionId: 'x', turnId: 'turn-B' });
  running.progress.receive({ type: 'text.delta', sessionId: 'x', turnId: 'turn-B', text: 'Live B' });
  await flush(); running.show();
  assert.equal(running.text(), 'Live B');
  midTurnRead.reject({ code: 'SESSION_NOT_FOUND' });
  await flush(); running.show();
  assert.equal(running.text(), 'Live B', 'stale missing response during running turn B is ignored');
  running.emit({ type: 'turn.finished', sessionId: 'x', turnId: 'turn-B', status: 'finished', text: 'Final B' });
  await flush(); running.show();
  assert.equal(running.text(), 'Final B');
  assert.deepEqual(running.progress.unread.map((row) => row.turnId), ['turn-B']);
});

domTest('restored off-list verification respects non-idle status, caches once, isolates read_failed, and monitors open read cards', async (t) => {
  for (const status of ['running', 'error', 'aborted']) {
    const h = await wiring(t, {
      records: [record('x', 'turn-A', 'Stale cached A')],
      session: async (id) => ({ ...listed(id, status), ...(status === 'error' ? { error: { message: 'boom' } } : {}) }),
    });
    h.show();
    assert.deepEqual([h.progress.unread.length, h.bell.hidden], [0, true], `non-idle ${status} hides stale completion`);
  }

  let reads = 0, failRead = false, offDeleted = false;
  const healthy = await wiring(t, {
    sessions: [listed('ok')],
    records: [record('off', 'turn-A', 'Valid off-list')],
    session: async (id) => {
      if (id === 'off') {
        reads++;
        if (offDeleted) return null;
        if (failRead) throw { code: 'read_failed' };
      }
      return { ...listed(id), lastAssistantText: 'Valid off-list' };
    },
  });
  assert.equal(reads, 1);
  await healthy.context.activitySource.refresh(); await flush();
  assert.equal(reads, 1, 'immediate follow-up snapshot reuses fresh verification');
  offDeleted = true;
  for (let cycle = 0; cycle < 4; cycle++) {
    await healthy.context.activitySource.refresh();
    await flush();
  }
  healthy.show();
  assert.deepEqual([healthy.progress.unread.length, healthy.bell.hidden], [0, true], 'periodic off-list revalidation purges sessions deleted after startup');

  // An isolated per-record read_failed on an unverified off-list record never takes down healthy listed sessions.
  failRead = true;
  const isolated = await wiring(t, {
    sessions: [listed('ok')],
    records: [record('bad', 'turn-A', 'Broken off-list')],
    session: async (id) => {
      if (id === 'bad') throw { code: 'read_failed' };
      return listed(id);
    },
  });
  assert.equal(isolated.app.availability, 'ready');
  assert.deepEqual(isolated.app.sessions.map((row) => row.sessionId), ['ok']);
  assert.equal(isolated.progress.unread.length, 0);

  // An open off-list card that was already read still detects later deletion on refresh.
  let deleted = false;
  const openRead = await wiring(t, {
    records: [record('open-off', 'turn-A', 'Read off-list reply')],
    session: async (id) => deleted ? null : { ...listed(id), updatedAtMs: 1500, lastAssistantText: 'Read off-list reply' },
  });
  openRead.api.openTaskPreview('open-off'); await flush(); openRead.show();
  assert.equal(openRead.text(), 'Read off-list reply');
  assert.equal(openRead.progress.unread.length, 0, 'card was marked viewed');
  deleted = true;
  await openRead.context.activitySource.refresh(); await flush(); openRead.show();
  assert.equal(openRead.text(), translate('desk.replyFailed', { code: 'session_not_found' }));

  // An open off-list card that transitions running -> idle across polls shows the new reply B instead of obsolete reply A.
  let state = { status: 'idle', updatedAtMs: 1100, lastAssistantText: 'Reply A' };
  const transitioned = await wiring(t, {
    records: [record('polled-off', 'turn-A', 'Reply A')],
    session: async (id) => ({ ...listed(id, state.status), ...state }),
  });
  transitioned.api.openTaskPreview('polled-off'); await flush(); transitioned.show();
  assert.equal(transitioned.text(), 'Reply A');
  assert.equal(transitioned.progress.unread.length, 0);
  state = { status: 'running', updatedAtMs: 1200, lastAssistantText: 'Reply A' };
  await transitioned.context.activitySource.refresh(); await flush(); transitioned.show();
  assert.equal(transitioned.text().includes('Reply A'), false);
  state = { status: 'idle', updatedAtMs: 1500, lastAssistantText: 'Reply B' };
  await transitioned.context.activitySource.refresh(); await flush(); transitioned.show();
  assert.equal(transitioned.text(), 'Reply B');

  // Production-shaped exactPrefix: true completion also yields to polled running -> idle Reply B,
  // and a delayed SESSION_NOT_FOUND from the initial direct read cannot override newer polls.
  const initialDirect = deferred();
  let exactCalls = 0;
  let exactState = { status: 'idle', updatedAtMs: 1100, lastAssistantText: 'Reply A' };
  const exactPolled = await wiring(t, {
    records: [{ ...record('exact-off', 'turn-A', 'Reply A'), exactPrefix: true }],
    session: async (id) => {
      exactCalls++;
      // Call #1 is startup verification; call #2 is openTaskPreview's initial direct read (hung).
      if (exactCalls === 2) return initialDirect.promise;
      return { ...listed(id, exactState.status), ...exactState };
    },
  });
  exactPolled.api.openTaskPreview('exact-off'); await flush(); exactPolled.show();
  assert.equal(exactPolled.text(), 'Reply A');
  exactState = { status: 'running', updatedAtMs: 1200, lastAssistantText: 'Reply A' };
  await exactPolled.context.activitySource.refresh(); await flush(); exactPolled.show();
  exactState = { status: 'idle', updatedAtMs: 1500, lastAssistantText: 'Reply B' };
  await exactPolled.context.activitySource.refresh(); await flush(); exactPolled.show();
  assert.equal(exactPolled.text(), 'Reply B', 'exactPrefix: true completion yields to polled turn B');
  initialDirect.reject({ code: 'SESSION_NOT_FOUND' });
  await flush(); exactPolled.show();
  assert.equal(exactPolled.text(), 'Reply B', 'delayed direct SESSION_NOT_FOUND never overrides newer polls');

  // Closing monitored off-list cards releases full reply text from long-lived verification state.
  const huge = (tag) => `${tag}:${'z'.repeat(20_000)}`;
  const closedCards = await wiring(t, {
    records: [
      record('off-1', 't1', 'short 1'),
      record('off-2', 't2', 'short 2'),
      record('off-3', 't3', 'short 3'),
    ],
    session: async (id) => ({ ...listed(id), updatedAtMs: 1500, lastAssistantText: huge(id) }),
  });
  for (const id of ['off-1', 'off-2', 'off-3']) {
    closedCards.api.openTaskPreview(id); await flush();
    await closedCards.context.activitySource.refresh(); await flush(); closedCards.show();
    assert.equal(closedCards.text().length, huge(id).length);
  }
  closedCards.context.notificationTask = null;
  await closedCards.context.activitySource.refresh(); await flush();
  for (const id of ['off-1', 'off-2', 'off-3']) {
    assert.equal(JSON.stringify(closedCards.context.activitySource.verifiedSession(id)).includes('zzzzzz'), false, `${id} retains no full reply`);
  }
});

domTest('an older monitored poll cannot overwrite a reopened card, promoted/retained cards keep refreshing, and acknowledged fallback stays on screen', async (t) => {
  // 1. Critical #1: older monitored poll resolves null after close + reopen -> must not overwrite reopened card.
  const stalePoll = deferred(), firstDirect = deferred();
  let mode = 'init';
  const reopen = await wiring(t, {
    records: [record('reopen-x', 'turn-A', 'Current reply')],
    session: async (id) => mode === 'init' ? listed(id)
      : mode === 'hang-direct' ? firstDirect.promise
      : mode === 'hang-poll' ? stalePoll.promise
      : { ...listed(id), updatedAtMs: 1500, lastAssistantText: 'Current reply' },
  });
  mode = 'hang-direct';
  reopen.api.openTaskPreview('reopen-x');
  mode = 'hang-poll';
  const pendingRefresh = reopen.context.activitySource.refresh();
  await settle();
  // Close and reopen from the bell while the old poll is still in flight.
  reopen.context.notificationTask = null;
  reopen.context.activitySource.closeCard();
  mode = 'normal';
  reopen.api.openTaskPreview('reopen-x'); await flush(); reopen.show();
  assert.equal(reopen.text(), 'Current reply');
  const dismissedBefore = reopen.dismissed.length;
  stalePoll.resolve(null);
  firstDirect.resolve(null);
  await pendingRefresh; await flush(); reopen.show();
  assert.equal(reopen.text(), 'Current reply', 'superseded poll null result must not clobber reopened card');
  assert.equal(reopen.dismissed.length, dismissedBefore);

  // 2. Critical #2: off-list card promoted into listed sessions (and observer-retained off-list card) refreshes cleanly.
  const initialHung = deferred();
  let promoCalls = 0;
  let promoDetail = { status: 'idle', updatedAtMs: 1100, lastAssistantText: 'Reply A' };
  const promoted = await wiring(t, {
    records: [record('promo', 'turn-A', 'Reply A')],
    session: async (id) => ++promoCalls === 2 ? initialHung.promise : { ...listed(id, promoDetail.status), ...promoDetail },
  });
  promoted.api.openTaskPreview('promo');
  await settle();
  // `promo` enters main session.list() as running.
  promoDetail = { status: 'running', updatedAtMs: 1300, lastAssistantText: 'Reply A' };
  promoted.setList(async () => ({ sessions: [{ ...listed('promo', 'running'), updatedAtMs: 1300 }] }));
  await promoted.context.activitySource.refresh(); await flush();
  // Late direct SESSION_NOT_FOUND from before list promotion must be ignored.
  initialHung.reject({ code: 'SESSION_NOT_FOUND' });
  await flush(); promoted.show();
  assert.notEqual(promoted.text(), translate('desk.replyFailed', { code: 'session_not_found' }));
  // `promo` finishes in main session.list() with Reply B.
  promoDetail = { status: 'idle', updatedAtMs: 1600, lastAssistantText: 'Promoted Reply B' };
  promoted.setList(async () => ({ sessions: [{ ...listed('promo', 'idle'), updatedAtMs: 1600 }] }));
  await promoted.context.activitySource.refresh(); await flush(); promoted.show();
  assert.equal(promoted.text(), 'Promoted Reply B');

  // Observer-retained off-list card whose first post-finish read is stale recovers on next poll.
  let retDetail = { status: 'idle', updatedAtMs: 1000, lastAssistantText: 'Old A' };
  const retained = await wiring(t, {
    session: async (id) => ({ ...listed(id, retDetail.status), ...retDetail }),
  });
  retained.emit({ type: 'turn.started', sessionId: 'ret', turnId: 'turn-A' });
  retained.emit({ type: 'turn.finished', sessionId: 'ret', turnId: 'turn-A', status: 'finished', text: 'Old A' });
  await flush();
  await retained.context.activitySource.refresh(); await flush();
  retained.emit({ type: 'turn.started', sessionId: 'ret', turnId: 'turn-B' });
  // Turn B finishes without event.text while first read still returns stale timestamp 1000 (< minHostTs 1001).
  retained.emit({ type: 'turn.finished', sessionId: 'ret', turnId: 'turn-B', status: 'finished' });
  retained.api.openTaskPreview('ret'); await flush(); retained.show();
  retDetail = { status: 'idle', updatedAtMs: 2000, lastAssistantText: 'Retained Reply B' };
  await retained.context.activitySource.refresh(); await flush(); retained.show();
  assert.equal(retained.text(), 'Retained Reply B');

  // 3. Important #3: acknowledged cached text stays displayed across subsequent renders when Host lastAssistantText is empty.
  const acked = await wiring(t, {
    sessions: [{ ...listed('prov'), updatedAtMs: 2000 }],
    records: [{ ...record('prov', 'turn-B', 'Checking\n\nDone'), afterHostUpdatedAtMs: 1000 }],
    session: async (id) => ({ ...listed(id), updatedAtMs: 2000, lastAssistantText: '' }),
  });
  acked.api.openTaskPreview('prov'); await flush();
  acked.show(); // Render #1: displays cached text and marks viewed.
  assert.equal(acked.text(), 'CheckingDone');
  assert.equal(acked.progress.unread.length, 0);
  acked.show(); // Render #2 after unread entry was cleared: text must not vanish!
  assert.equal(acked.text(), 'CheckingDone', 'acknowledged fallback remains visible while card stays on that turn');

  // 4. Superseded monitored poll must never drop a newer observer-promoted running row from app.sessions.
  const overtakePoll = deferred();
  let ovMode = 'init';
  const overtaken = await wiring(t, {
    records: [record('ov-x', 'turn-A', 'Old A')],
    session: async (id) => ovMode === 'hang-poll' ? overtakePoll.promise : { ...listed(id), updatedAtMs: 1100, lastAssistantText: 'Old A' },
  });
  overtaken.api.openTaskPreview('ov-x'); await flush(); overtaken.show();
  ovMode = 'hang-poll';
  const ovRefresh = overtaken.context.activitySource.refresh();
  await settle();
  ovMode = 'running';
  overtaken.emit({ type: 'turn.started', sessionId: 'ov-x', turnId: 'turn-B' });
  await settle();
  assert.equal(overtaken.app.sessions.some((row) => row.sessionId === 'ov-x' && row.status === 'running'), true);
  overtakePoll.resolve({ ...listed('ov-x', 'idle'), updatedAtMs: 1100, lastAssistantText: 'Old A' });
  await ovRefresh; await flush();
  assert.equal(overtaken.app.sessions.some((row) => row.sessionId === 'ov-x' && row.status === 'running'), true, 'observer-promoted running row survives superseded poll');
  assert.equal(overtaken.app.selectedSessionId, 'ov-x');

  // 5. Open acknowledged off-list card recovers its Host reply after a transient disconnect + reconnect.
  const reconnected = await wiring(t, {
    records: [record('rec-off', 'turn-A', 'Recovered reply')],
    session: async (id) => ({ ...listed(id), updatedAtMs: 1500, lastAssistantText: 'Recovered reply' }),
  });
  reconnected.api.openTaskPreview('rec-off'); await flush(); reconnected.show();
  assert.equal(reconnected.text(), 'Recovered reply');
  assert.equal(reconnected.progress.unread.length, 0);
  // Simulate transient observer disconnect (not permission denial).
  reconnected.streams[0].end.resolve(); await flush(); reconnected.show();
  assert.equal(reconnected.app.availability, 'unavailable');
  assert.equal(reconnected.text(), translate('desk.unavailable'));
  await reconnected.context.activitySource.refresh(); await flush(); reconnected.show();
  assert.equal(reconnected.app.availability, 'ready');
  assert.equal(reconnected.text(), 'Recovered reply', 'open off-list card reacquires ownership and reloads reply on reconnect');
});

domTest('a newer reply finished while closed overrides old unread cache in Compact Chat and Task Detail, and reverse deletion order never resurrects old text', async (t) => {
  // 1. Spec #2 & F-508f41: unread A persisted before close, turn B completed while closed -> both Chat and Detail show B and retire A.
  for (const surface of ['chat', 'detail']) {
    const h = await wiring(t, {
      sessions: [{ ...listed('a', 'idle'), updatedAtMs: 2000 }],
      records: [{ ...record('a', 'turn-A', 'Old reply A'), updatedAtMs: 500, exactPrefix: true }],
      session: async (id) => ({ ...listed(id, 'idle'), updatedAtMs: 2000, lastAssistantText: 'New reply B' }),
    });
    if (surface === 'chat') {
      await h.context.activitySource.selectSession('a');
      await h.context.openWorkbench('chat');
      await flush(); h.show();
      assert.equal(h.chatText(), 'New reply B', 'Compact Chat shows latest Host reply B instead of stale unread A');
    } else {
      h.api.openTaskPreview('a');
      await flush(); h.show();
      assert.equal(h.text(), 'New reply B', 'Task Detail shows latest Host reply B when Host moved past turn A while closed');
    }
    assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'a', turnId: 'turn-A' }], surface);
  }

  // Critical #2: once newer reply B supersedes obsolete A in Task Detail, a subsequent failed refresh must never resurrect A.
  let failAfterSupersede = false;
  const sup = await wiring(t, {
    sessions: [{ ...listed('a', 'idle'), updatedAtMs: 2000 }],
    records: [{ ...record('a', 'turn-A', 'Old reply A'), updatedAtMs: 500, exactPrefix: true }],
    session: async (id) => {
      if (failAfterSupersede) throw { code: 'read_failed' };
      return { ...listed(id, 'idle'), updatedAtMs: 2000, lastAssistantText: 'New reply B' };
    },
  });
  sup.api.openTaskPreview('a'); await flush(); sup.show();
  assert.equal(sup.text(), 'New reply B');
  failAfterSupersede = true;
  await sup.context.activitySource.refresh(); await flush(); sup.show();
  assert.equal(sup.text().includes('Old reply A'), false, 'superseded fallback A must never return after refresh failure');
  assert.equal(sup.text(), translate('desk.replyFailed', { code: 'read_failed' }));

  // Critical #1: periodic off-list verification confirming deletion while user concurrently opens the card must invalidate the card.
  const periodicCheck = deferred(), concurrentOpenRead = deferred();
  let perPhase = 'init';
  const per = await wiring(t, {
    records: [record('per-x', 'turn-A', 'Deleted text')],
    session: async (id) => perPhase === 'init' ? listed(id)
      : perPhase === 'periodic' ? periodicCheck.promise
      : concurrentOpenRead.promise,
  });
  // Exhaust the 2-skip freshness budget so the next refresh dispatches periodic verification.
  await per.context.activitySource.refresh(); await flush();
  await per.context.activitySource.refresh(); await flush();
  perPhase = 'periodic';
  const periodicRefresh = per.context.activitySource.refresh();
  await settle();
  // User opens the card while periodic verification is in flight.
  perPhase = 'open';
  per.api.openTaskPreview('per-x');
  await settle();
  periodicCheck.resolve(null);
  await periodicRefresh; await flush();
  concurrentOpenRead.resolve({ ...listed('per-x'), updatedAtMs: 1100, lastAssistantText: 'Deleted text' });
  await flush(); per.show();
  assert.equal(per.text(), translate('desk.replyFailed', { code: 'session_not_found' }), 'confirmed periodic deletion invalidates concurrent open card');

  // Important #3: revalidateOffList() called while an unrelated snapshot is in flight preserves visibility and queues follow-up recheck.
  const slowList = deferred();
  let revReads = 0, useSlowList = false;
  const coalesced = await wiring(t, {
    sessions: [listed('ok')],
    records: [record('keep-off', 'turn-A', 'Healthy off-list')],
    session: async (id) => {
      if (id === 'keep-off') revReads++;
      return listed(id);
    },
  });
  assert.equal(revReads, 1);
  const origList = () => useSlowList ? slowList.promise : Promise.resolve({ sessions: [listed('ok')] });
  coalesced.setList(origList);
  useSlowList = true;
  const firstSnap = coalesced.context.activitySource.refresh();
  await settle();
  useSlowList = false;
  coalesced.context.activitySource.revalidateOffList();
  slowList.resolve({ sessions: [listed('ok')] });
  await firstSnap;
  // Immediately after firstSnap finishes, keep-off must NOT drop out of unread while follow-up recheck runs.
  assert.equal(coalesced.progress.unread.length, 1, 'in-flight snapshot never drops invalidated entry before follow-up recheck');
  await flush();
  assert.equal(revReads, 2, 'follow-up snapshot rechecked keep-off');
  assert.equal(coalesced.progress.unread.length, 1);

  // 2. Spec #1: direct card read confirms SESSION_NOT_FOUND first, then an older in-flight poll returns pre-deletion snapshot -> must stay deleted!
  const directMissing = deferred(), preDeletePoll = deferred();
  let phase = 'init';
  const rev = await wiring(t, {
    records: [record('rev-x', 'turn-A', 'Pre-delete text')],
    session: async (id) => phase === 'init' ? listed(id)
      : phase === 'direct' ? directMissing.promise
      : preDeletePoll.promise,
  });
  phase = 'direct';
  rev.api.openTaskPreview('rev-x');
  phase = 'poll';
  const inFlightRefresh = rev.context.activitySource.refresh();
  await settle();
  directMissing.reject({ code: 'SESSION_NOT_FOUND' });
  await flush(); rev.show();
  assert.equal(rev.text(), translate('desk.replyFailed', { code: 'session_not_found' }));
  assert.equal(rev.progress.unread.length, 0);
  preDeletePoll.resolve({ ...listed('rev-x', 'idle'), updatedAtMs: 1500, lastAssistantText: 'Pre-delete text' });
  await inFlightRefresh; await flush(); rev.show();
  assert.equal(rev.text(), translate('desk.replyFailed', { code: 'session_not_found' }), 'pre-deletion poll must never resurrect deleted reply');
  assert.equal(rev.progress.unread.length, 0);
});

domTest('poll confirming deletion invalidates the open card, and sessions deleted while closed never enter the bell', async (t) => {
  const directRead = deferred();
  let phase = 'alive';
  const h = await wiring(t, {
    records: [record('x', 'turn-A', 'Cached reply')],
    session: async (id) => phase === 'alive' ? listed(id) : phase === 'hang' ? directRead.promise : null,
  });
  phase = 'hang';
  h.api.openTaskPreview('x');
  h.show();
  assert.equal(h.text(), 'Cached reply');
  phase = 'deleted';
  await h.context.activitySource.refresh(); await flush(); h.show();
  assert.equal(h.progress.unread.length, 0);
  assert.equal(h.text(), translate('desk.replyFailed', { code: 'session_not_found' }));
  directRead.resolve(null); await flush(); h.show();
  assert.equal(h.text(), translate('desk.replyFailed', { code: 'session_not_found' }));

  const restarted = await wiring(t, {
    records: [record('gone', 'turn-0', 'Deleted while closed')],
    session: async () => null,
  });
  restarted.show();
  assert.deepEqual([restarted.progress.unread.length, restarted.bell.hidden], [0, true]);
  assert.deepEqual(await restarted.viewed(), [{ action: 'view', sessionId: 'gone', turnId: 'turn-0' }]);
});

domTest('F-a01175: an off-list RUNTIME_UNAVAILABLE read drops availability and hides cached text', async (t) => {
  let down = false;
  const h = await wiring(t, {
    records: [record('x', 'turn-A', 'Secret cached reply')],
    session: async (id) => { if (down) throw { code: 'RUNTIME_UNAVAILABLE' }; return listed(id); },
  });
  down = true;
  h.api.openTaskPreview('x'); await flush(); h.show();
  assert.equal(h.app.availability, 'unavailable');
  assert.equal(h.text(), translate('desk.unavailable'));
  assert.deepEqual(await h.viewed(), []);
});

domTest('F-6d0a6b & F-7fa23f: partial stream before global finish grows to full reply, and finished turns clear old steps', async (t) => {
  let reply = { status: 'idle', updatedAtMs: 1000, lastAssistantText: 'Old' };
  const h = await wiring(t, { sessions: [listed('a')], session: async (id) => ({ ...listed(id, reply.status), ...reply }) });
  h.emit({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
  h.progress.receive({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
  h.progress.receive({ type: 'tool.started', sessionId: 'a', turnId: 'turn-B', name: 'read_file' });
  h.progress.receive({ type: 'text.delta', sessionId: 'a', turnId: 'turn-B', text: 'Half ' });
  // Global finish arrives without text before the final delta chunk.
  h.emit({ type: 'turn.finished', sessionId: 'a', turnId: 'turn-B', status: 'finished' });
  reply = { status: 'idle', updatedAtMs: 2000, lastAssistantText: 'Half full' };
  h.api.openTaskPreview('a'); await flush(); h.show();
  assert.equal(h.text(), 'Half full');
  assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'a', turnId: 'turn-B' }]);

  // Reconnect with a running session lacking observedTurnId must not reuse turn-B tool steps.
  h.streams[0].end.resolve(); await flush();
  reply = { status: 'running', updatedAtMs: 3000, lastAssistantText: 'Half full' };
  h.setList(async () => ({ sessions: [listed('a', 'running')] }));
  await h.context.activitySource.refresh(); await flush();
  h.api.openTaskPreview('a'); await flush(); h.show();
  assert.deepEqual(h.steps(), []);
});

domTest('Round-5 regressions: off-list older poll never resurrects superseded unread, list-ahead timestamp never drops settled text, and Compact Chat surfaces turn error/abort & project-gated empty ack', async (t) => {
  // 1. Round-5 P2 #2: off-list direct read confirms turn B failed first; delayed older periodic poll returning idle A must NOT resurrect A in bell!
  const staleOffPoll = deferred();
  let offPhase = 'init';
  const off = await wiring(t, {
    sessions: [listed('top')],
    records: [record('off-race', 'turn-A', 'Old A')],
    session: async (id) => {
      if (id !== 'off-race') return listed(id);
      if (offPhase === 'init') return { ...listed('off-race', 'idle'), updatedAtMs: 1000, lastAssistantText: 'Old A' };
      if (offPhase === 'hang-poll') return staleOffPoll.promise;
      return { ...listed('off-race', 'error'), updatedAtMs: 1800, error: { message: 'failed B' }, lastAssistantText: 'Old A' };
    },
  });
  assert.equal(off.progress.unread.length, 1);
  // Exhaust 2-skip off-list TTL so the next refresh dispatches an off-list periodic poll
  await off.context.activitySource.refresh(); await flush();
  await off.context.activitySource.refresh(); await flush();
  offPhase = 'hang-poll';
  const pendingPoll = off.context.activitySource.refresh();
  await settle();
  // User opens the card: newer direct read resolves immediately with status 'error' ('failed B')
  offPhase = 'direct-error';
  off.api.openTaskPreview('off-race');
  await flush(); off.show();
  assert.equal(off.status(), 'error');
  assert.equal(off.text(), 'failed B');
  assert.equal(off.progress.unread.length, 0, 'bell hides stale turn A once direct read observes turn B error');
  // Now the older periodic poll resolves with pre-error idle state A
  staleOffPoll.resolve({ ...listed('off-race', 'idle'), updatedAtMs: 1000, lastAssistantText: 'Old A' });
  await pendingPoll; await flush(); off.show();
  assert.equal(off.progress.unread.length, 0, 'older off-list poll must never resurrect turn A unread in bell');
  assert.equal(off.text(), 'failed B');

  // 2. Round-5 timestamp boundary (#3): list timestamp (1500) ahead of detail timestamp (1400 <= baseline 1400) with matching text
  // must NEVER retire `settled` prematurely and leave the next render blank!
  let tsDetail = { status: 'idle', updatedAtMs: 1400, lastAssistantText: 'Old' };
  let tsListAt = 1400;
  const ts = await wiring(t, {
    sessions: [{ ...listed('a', 'idle'), updatedAtMs: 1400 }],
    session: async (id) => ({ ...listed(id, tsDetail.status), ...tsDetail }),
  });
  ts.setList(async () => ({ sessions: [{ ...listed('a', 'idle'), updatedAtMs: tsListAt }] }));
  await ts.context.activitySource.refresh(); await flush();
  await ts.context.activitySource.selectSession('a');
  await ts.context.openWorkbench('chat');
  await flush(); ts.show();
  ts.emit({ type: 'turn.started', sessionId: 'a', turnId: 'turn-B' });
  // List moves to 1500, detail returns matching 'Final B' but at old timestamp 1400 (<= baseline 1400)
  tsListAt = 1500;
  tsDetail = { status: 'idle', updatedAtMs: 1400, lastAssistantText: 'Final B' };
  ts.emit({ type: 'turn.finished', sessionId: 'a', turnId: 'turn-B', status: 'finished', text: 'Final B' });
  await ts.context.activitySource.refresh(); await flush();
  ts.show(); // Render 1
  assert.equal(ts.chatText(), 'Final B');
  assert.deepEqual(await ts.viewed(), [], 'unconfirmed detail timestamp 1400 must not prematurely acknowledge turn-B');
  ts.show(); // Render 2 (simulating timer re-render): must still show Final B, never empty!
  assert.equal(ts.chatText(), 'Final B', 'subsequent re-render never flashes blank before detail timestamp catches up');
  tsDetail = { status: 'idle', updatedAtMs: 1500, lastAssistantText: 'Final B' };
  await ts.context.activitySource.refresh(); await flush(); ts.show();
  assert.equal(ts.chatText(), 'Final B');
  assert.deepEqual(await ts.viewed(), [{ action: 'view', sessionId: 'a', turnId: 'turn-B' }]);

  // 3. F-0cad81 & real Electron "Hi" stopped end-to-end through activitySource -> Compact Chat
  let outcomeState = { status: 'idle', updatedAtMs: 1000, lastAssistantText: 'Reply A' };
  const e2e = await wiring(t, {
    sessions: [{ ...listed('a', 'idle'), workspaceDir: '/work/p1', isDefaultWorkspace: false }, { ...listed('b', 'idle'), workspaceDir: '/work/p2', isDefaultWorkspace: false }],
    session: async (id) => id === 'a'
      ? { ...listed('a', outcomeState.status), workspaceDir: '/work/p1', isDefaultWorkspace: false, ...outcomeState }
      : { ...listed('b', 'idle'), workspaceDir: '/work/p2', isDefaultWorkspace: false, lastAssistantText: 'B' },
  });
  e2e.setList(async () => ({
    sessions: [
      { ...listed('a', outcomeState.status), updatedAtMs: outcomeState.updatedAtMs, workspaceDir: '/work/p1', isDefaultWorkspace: false },
      { ...listed('b', 'idle'), updatedAtMs: 1000, workspaceDir: '/work/p2', isDefaultWorkspace: false },
    ],
  }));
  await e2e.context.activitySource.refresh(); await flush();
  await e2e.context.activitySource.selectSession('a');
  await e2e.context.openWorkbench('chat');
  await flush(); e2e.show();
  assert.equal(e2e.chatText(), 'Reply A');

  // Turn B fails: Compact Chat hides Reply A and shows error reason
  outcomeState = { status: 'error', updatedAtMs: 2000, error: { message: 'task failed B' }, lastAssistantText: 'Reply A' };
  e2e.emit({ type: 'turn.started', sessionId: 'a', turnId: 't-err' });
  e2e.emit({ type: 'turn.finished', sessionId: 'a', turnId: 't-err', status: 'error' });
  await e2e.context.activitySource.refresh(); await flush(); e2e.show();
  assert.equal(e2e.chatText(), '', 'failed turn B never displays Reply A in Compact Chat');
  assert.equal(e2e.chatHint(), 'task failed B');

  // Turn C is stopped ("aborted"): Compact Chat shows '任务已停止'
  outcomeState = { status: 'aborted', updatedAtMs: 3000, lastAssistantText: '' };
  e2e.emit({ type: 'turn.started', sessionId: 'a', turnId: 't-abort' });
  e2e.emit({ type: 'turn.finished', sessionId: 'a', turnId: 't-abort', status: 'aborted' });
  await e2e.context.activitySource.refresh(); await flush(); e2e.show();
  assert.equal(e2e.chatText(), '');
  assert.equal(e2e.chatHint(), translate('status.abortedText'));

  // Turn D finishes legitimately with empty assistant text: hidden when viewing project p2, acknowledged when viewing project p1!
  const projectSelect = e2e.doc.querySelector('#pet-chat-project');
  projectSelect.value = '/work/p2';
  projectSelect.dispatchEvent(new e2e.doc.defaultView.Event('change'));
  outcomeState = { status: 'idle', updatedAtMs: 4000, lastAssistantText: '' };
  e2e.emit({ type: 'turn.started', sessionId: 'a', turnId: 't-empty' });
  e2e.emit({ type: 'turn.finished', sessionId: 'a', turnId: 't-empty', status: 'finished', text: '' });
  await e2e.context.activitySource.refresh(); await flush(); e2e.show();
  assert.deepEqual(await e2e.viewed(), [], 'hidden session in unselected project p2 is NOT acknowledged');
  projectSelect.value = '/work/p1';
  projectSelect.dispatchEvent(new e2e.doc.defaultView.Event('change'));
  e2e.show();
  assert.equal(e2e.chatHint(), translate('desk.replyEmpty'));
  assert.deepEqual(await e2e.viewed(), [{ action: 'view', sessionId: 'a', turnId: 't-empty' }]);
});

domTest('Final review regressions: list/detail status disagreement, delayed list promotion, off-list soft failures, and confirmed empty-Host multi-message streams', async (t) => {
  // 1. Critical #1: session.list lags at idle@1000 while session.get returns newer error@1200 (empty error, Reply A) or aborted@1200 (empty reply)
  let detailMode = 'error-empty-msg';
  const disagree = await wiring(t, {
    sessions: [{ ...listed('a', 'idle'), updatedAtMs: 1000 }],
    session: async (id) => detailMode === 'error-empty-msg'
      ? { ...listed(id, 'error'), updatedAtMs: 1200, error: { message: '' }, lastAssistantText: 'Reply A' }
      : { ...listed(id, 'aborted'), updatedAtMs: 1300, lastAssistantText: '' },
  });
  await disagree.context.activitySource.selectSession('a');
  await disagree.context.openWorkbench('chat');
  await flush(); disagree.show();
  assert.equal(disagree.chatText(), '', 'newer Host error detail hides Reply A even when session.list lagged at idle');
  assert.equal(disagree.chatHint(), translate('status.errorText'));
  disagree.api.openTaskPreview('a');
  await flush(); disagree.show();
  assert.equal(disagree.status(), 'error');
  assert.equal(disagree.text(), translate('status.errorText'));

  detailMode = 'aborted-empty';
  await disagree.context.activitySource.refresh();
  await disagree.context.activitySource.selectSession('a');
  await disagree.context.openWorkbench('chat');
  await flush(); disagree.show();
  assert.equal(disagree.chatText(), '');
  assert.equal(disagree.chatHint(), translate('status.abortedText'), 'newer Host aborted detail never shows desk.replyEmpty');
  disagree.api.openTaskPreview('a');
  await flush(); disagree.show();
  assert.equal(disagree.status(), 'aborted');
  assert.equal(disagree.text(), translate('status.abortedText'));

  // 2. Critical #2: off-list session A has unread completion; slow list starts, openCard gets newer error (unread -> 0),
  // then older list resolves promoting A as stale idle -> unread must stay 0!
  const slowList = deferred();
  let useSlowList = false;
  let promoStatus = 'init';
  const promoRace = await wiring(t, {
    sessions: [listed('top')],
    records: [record('off-p', 'turn-A', 'Old A')],
    session: async (id) => {
      if (id !== 'off-p') return listed(id);
      if (promoStatus === 'init') return { ...listed('off-p', 'idle'), updatedAtMs: 1000, lastAssistantText: 'Old A' };
      return { ...listed('off-p', 'error'), updatedAtMs: 1500, error: { message: 'boom B' }, lastAssistantText: 'Old A' };
    },
  });
  assert.equal(promoRace.progress.unread.length, 1);
  promoRace.setList(() => useSlowList ? slowList.promise : Promise.resolve({ sessions: [listed('top')] }));
  useSlowList = true;
  const inFlightSnap = promoRace.context.activitySource.refresh();
  await settle();
  promoStatus = 'error';
  promoRace.api.openTaskPreview('off-p');
  await flush(); promoRace.show();
  assert.equal(promoRace.progress.unread.length, 0);
  assert.equal(promoRace.status(), 'error');
  slowList.resolve({ sessions: [listed('top'), { ...listed('off-p', 'idle'), updatedAtMs: 1000 }] });
  useSlowList = false;
  await inFlightSnap; await flush(); promoRace.show();
  assert.equal(promoRace.progress.unread.length, 0, 'older list promotion must never drop newer off-list error or resurrect unread A');

  // 3a. Critical #3A: off-list poll starts, turn.started(B) promotes session to running, then old poll rejects read_failed -> running session stays!
  const softPoll = deferred();
  let softMode = 'init';
  const softEv = await wiring(t, {
    sessions: [listed('top')],
    records: [record('off-s', 'turn-A', 'Old A')],
    session: async (id) => {
      if (id !== 'off-s') return listed(id);
      if (softMode === 'init') return { ...listed('off-s', 'idle'), updatedAtMs: 1000, lastAssistantText: 'Old A' };
      if (softMode === 'hang') return softPoll.promise;
      return { ...listed('off-s', 'running'), updatedAtMs: 1600 };
    },
  });
  await softEv.context.activitySource.refresh(); await flush();
  await softEv.context.activitySource.refresh(); await flush();
  softMode = 'hang';
  const softRefresh = softEv.context.activitySource.refresh();
  await settle();
  softMode = 'running';
  softEv.emit({ type: 'turn.started', sessionId: 'off-s', turnId: 'turn-B' });
  await settle();
  assert.equal(softEv.app.sessions.some((s) => s.sessionId === 'off-s' && s.status === 'running'), true);
  softPoll.reject({ code: 'read_failed' });
  await softRefresh; await flush();
  assert.equal(softEv.app.sessions.some((s) => s.sessionId === 'off-s' && s.status === 'running'), true,
    'pre-event soft failure must never drop observer-promoted running session');

  // 3b. Critical #3B: acknowledged off-list card displays Reply A; next periodic refresh fails with read_failed -> surfaces read_failed!
  let cardFail = false;
  const softCard = await wiring(t, {
    sessions: [listed('top')],
    records: [record('off-c', 'turn-A', 'Reply A')],
    session: async (id) => {
      if (id !== 'off-c') return listed(id);
      if (cardFail) throw { code: 'read_failed' };
      return { ...listed('off-c', 'idle'), updatedAtMs: 1500, lastAssistantText: 'Reply A' };
    },
  });
  softCard.api.openTaskPreview('off-c');
  await flush(); softCard.show();
  assert.equal(softCard.text(), 'Reply A');
  assert.equal(softCard.progress.unread.length, 0);
  cardFail = true;
  await softCard.context.activitySource.refresh();
  await flush(); softCard.show();
  assert.equal(softCard.text(), translate('desk.replyFailed', { code: 'read_failed' }),
    'periodic refresh failure on acknowledged off-list card clears stale Reply A and surfaces read_failed');

  // 4. Important #5: multi-message committed stream ('Intro' + 'Result') + textless finish + Host lastAssistantText: ''
  // acknowledges once on Render 1 and retains 'IntroResult' across Render 2+ until superseded!
  let multiDetail = { status: 'idle', updatedAtMs: 1000, lastAssistantText: 'Old' };
  const multi = await wiring(t, {
    sessions: [{ ...listed('m', 'idle'), updatedAtMs: 1000 }],
    session: async (id) => ({ ...listed(id, multiDetail.status), ...multiDetail }),
  });
  await multi.context.activitySource.selectSession('m');
  await multi.context.openWorkbench('chat');
  await flush(); multi.show();
  multiDetail = { status: 'idle', updatedAtMs: 2000, lastAssistantText: '' };
  multi.setList(async () => ({ sessions: [{ ...listed('m', 'idle'), updatedAtMs: 2000 }] }));
  multi.emit({ type: 'turn.started', sessionId: 'm', turnId: 't-multi' });
  multi.progress.receive({ type: 'turn.started', sessionId: 'm', turnId: 't-multi' });
  multi.progress.receive({ type: 'message.committed', sessionId: 'm', turnId: 't-multi', text: 'Intro' });
  multi.progress.receive({ type: 'message.committed', sessionId: 'm', turnId: 't-multi', text: 'Result' });
  multi.emit({ type: 'turn.finished', sessionId: 'm', turnId: 't-multi', status: 'finished' });
  await multi.context.activitySource.refresh();
  await flush();
  multi.show(); // Render 1: displays assembled text and acknowledges turn
  assert.equal(multi.chatText(), 'IntroResult');
  assert.deepEqual(await multi.viewed(), [{ action: 'view', sessionId: 'm', turnId: 't-multi' }]);
  multi.show(); // Render 2: must retain 'IntroResult' rather than erasing it to desk.replyEmpty!
  assert.equal(multi.chatText(), 'IntroResult', 'confirmed empty-Host multi-message turn retains streamed text after acknowledgement');

  // 5. Incremental review regressions: lagging Host detail after observed turn.finished ('error', 'aborted', 'finished')
  // must NEVER roll back the observed terminal outcome, and stale previous-turn error must NEVER mask live stream.
  let lagDetail = { status: 'idle', updatedAtMs: 1000, lastAssistantText: 'Reply A' };
  const lagErr = await wiring(t, {
    sessions: [{ ...listed('le', 'idle'), updatedAtMs: 1000 }],
    session: async (id) => ({ ...listed(id, lagDetail.status), ...lagDetail }),
  });
  await lagErr.context.activitySource.selectSession('le');
  await lagErr.context.openWorkbench('chat');
  await flush(); lagErr.show();
  lagDetail = { status: 'idle', updatedAtMs: 1200, lastAssistantText: 'Reply A' };
  lagErr.setList(async () => ({ sessions: [{ ...listed('le', 'idle'), updatedAtMs: 1200 }] }));
  lagErr.emit({ type: 'turn.started', sessionId: 'le', turnId: 't-err' });
  lagErr.emit({ type: 'turn.finished', sessionId: 'le', turnId: 't-err', status: 'error' });
  await flush(); lagErr.show();
  assert.equal(lagErr.chatText(), '', 'observed turn.finished(error) hides Reply A even if detail lags at idle@1200');
  assert.equal(lagErr.chatHint(), translate('status.errorText'));
  await lagErr.context.activitySource.refresh();
  await flush(); lagErr.show();
  assert.equal(lagErr.chatText(), '', 'subsequent lagging list at idle@1200 also never undoes observed error');
  assert.equal(lagErr.chatHint(), translate('status.errorText'));

  let lagAbortDetail = { status: 'idle', updatedAtMs: 1000, lastAssistantText: 'Reply A' };
  const lagAb = await wiring(t, {
    sessions: [{ ...listed('la', 'idle'), updatedAtMs: 1000 }],
    session: async (id) => ({ ...listed(id, lagAbortDetail.status), ...lagAbortDetail }),
  });
  await lagAb.context.activitySource.selectSession('la');
  await lagAb.context.openWorkbench('chat');
  await flush(); lagAb.show();
  lagAbortDetail = { status: 'idle', updatedAtMs: 1200, lastAssistantText: 'Reply A' };
  lagAb.setList(async () => ({ sessions: [{ ...listed('la', 'idle'), updatedAtMs: 1200 }] }));
  lagAb.emit({ type: 'turn.started', sessionId: 'la', turnId: 't-ab' });
  lagAb.emit({ type: 'turn.finished', sessionId: 'la', turnId: 't-ab', status: 'aborted' });
  await flush(); lagAb.show();
  assert.equal(lagAb.chatText(), '');
  assert.equal(lagAb.chatHint(), translate('status.abortedText'), 'observed turn.finished(aborted) keeps stopped hint and hides lagging idle Reply A');
  await lagAb.context.activitySource.refresh();
  await flush(); lagAb.show();
  assert.equal(lagAb.chatText(), '');
  assert.equal(lagAb.chatHint(), translate('status.abortedText'), 'subsequent lagging list at idle@1200 never reverts stopped hint to desk.replyEmpty');

  let lagFinDetail = { status: 'idle', updatedAtMs: 1000, lastAssistantText: 'Reply A' };
  const lagFin = await wiring(t, {
    sessions: [{ ...listed('lf', 'idle'), updatedAtMs: 1000 }],
    session: async (id) => ({ ...listed(id, lagFinDetail.status), ...lagFinDetail }),
  });
  await lagFin.context.activitySource.selectSession('lf');
  await lagFin.context.openWorkbench('chat');
  await flush(); lagFin.show();
  lagFinDetail = { status: 'running', updatedAtMs: 1200, lastAssistantText: 'Reply A' };
  lagFin.setList(async () => ({ sessions: [{ ...listed('lf', 'running'), updatedAtMs: 1200 }] }));
  lagFin.emit({ type: 'turn.started', sessionId: 'lf', turnId: 't-fin' });
  lagFin.emit({ type: 'turn.finished', sessionId: 'lf', turnId: 't-fin', status: 'finished', text: 'Final B' });
  await flush(); lagFin.show();
  assert.equal(lagFin.chatText(), 'Final B', 'lagging running@1200 detail never erases Final B');
  assert.equal(lagFin.progress.unread.length, 1, 'lagging running@1200 detail never drops unread or acknowledges prematurely');
  await lagFin.context.activitySource.refresh();
  await flush(); lagFin.show();
  assert.equal(lagFin.chatText(), 'Final B', 'lagging running@1200 list also never erases Final B');
  assert.equal(lagFin.progress.unread.length, 1, 'lagging running@1200 list also never bumps polledTurnGeneration or drops unread');
  // Even after an agreeing status-only idle@1200 (still carrying stale Reply A) marks status 'matched' at 1200,
  // a subsequent equal-timestamp running@1200 list STILL cannot undo completion or bump polledTurnGeneration!
  lagFinDetail = { status: 'idle', updatedAtMs: 1200, lastAssistantText: 'Reply A' };
  await lagFin.context.activitySource.selectSession('lf');
  await flush(); lagFin.show();
  assert.equal(lagFin.chatText(), 'Final B');
  assert.equal(lagFin.progress.unread.length, 1);
  lagFinDetail = { status: 'running', updatedAtMs: 1200, lastAssistantText: 'Reply A' };
  await lagFin.context.activitySource.refresh();
  await flush(); lagFin.show();
  assert.equal(lagFin.chatText(), 'Final B', 'equal-ts running@1200 after matched idle@1200 is still held');
  assert.equal(lagFin.progress.unread.length, 1);
  assert.deepEqual(await lagFin.viewed(), []);
  lagFinDetail = { status: 'idle', updatedAtMs: 1250, lastAssistantText: 'Final B' };
  lagFin.setList(async () => ({ sessions: [{ ...listed('lf', 'idle'), updatedAtMs: 1250 }] }));
  await lagFin.context.activitySource.refresh();
  await flush(); lagFin.show();
  assert.equal(lagFin.chatText(), 'Final B');
  assert.equal(lagFin.progress.unread.length, 0);
  assert.deepEqual(await lagFin.viewed(), [{ action: 'view', sessionId: 'lf', turnId: 't-fin' }]);

  // 7. Schedule C: once observed turn A is confirmed at idle@1200, an agreeing list at idle@1200
  // never prevents a strictly newer detail error@1500 ('Boom B', historical 'Reply A') from superseding A!
  let schedCDetail = { status: 'idle', updatedAtMs: 1000, lastAssistantText: 'Old' };
  const schedC = await wiring(t, {
    sessions: [{ ...listed('sc', 'idle'), updatedAtMs: 1000 }],
    session: async (id) => ({ ...listed(id, schedCDetail.status), ...schedCDetail }),
  });
  await schedC.context.activitySource.selectSession('sc');
  await schedC.context.openWorkbench('chat');
  await flush(); schedC.show();
  schedCDetail = { status: 'idle', updatedAtMs: 1200, lastAssistantText: 'Reply A' };
  schedC.setList(async () => ({ sessions: [{ ...listed('sc', 'idle'), updatedAtMs: 1200 }] }));
  schedC.emit({ type: 'turn.started', sessionId: 'sc', turnId: 't-A' });
  schedC.emit({ type: 'turn.finished', sessionId: 'sc', turnId: 't-A', status: 'finished', text: 'Reply A' });
  await schedC.context.activitySource.refresh();
  await flush(); schedC.show();
  assert.equal(schedC.chatText(), 'Reply A');
  assert.equal(schedC.progress.unread.length, 0);
  // Agreeing list at 1200 arrives, then turn B fails on Host at 1500 while list still lags at 1200:
  await schedC.context.activitySource.refresh();
  await flush();
  schedCDetail = { status: 'error', updatedAtMs: 1500, error: { message: 'Boom B' }, lastAssistantText: 'Reply A' };
  await schedC.context.activitySource.selectSession('sc');
  await flush(); schedC.show();
  assert.equal(schedC.chatText(), '', 'strictly newer detail error@1500 supersedes confirmed turn A@1200 and hides Reply A');
  assert.equal(schedC.chatHint(), 'Boom B');
  schedC.api.openTaskPreview('sc');
  await flush(); schedC.show();
  assert.equal(schedC.status(), 'error');
  assert.equal(schedC.text(), 'Boom B');

  // 6. Stale previous-turn error@1000 returned during running turn B must never suppress live 'Streaming B'
  let streamErrDetail = { status: 'error', updatedAtMs: 1000, error: { message: 'Boom A' }, lastAssistantText: 'Reply A' };
  const streamOverErr = await wiring(t, {
    sessions: [{ ...listed('se', 'error'), updatedAtMs: 1000 }],
    session: async (id) => ({ ...listed(id, streamErrDetail.status), ...streamErrDetail }),
  });
  await streamOverErr.context.activitySource.selectSession('se');
  await streamOverErr.context.openWorkbench('chat');
  await flush(); streamOverErr.show();
  assert.equal(streamOverErr.chatHint(), 'Boom A');
  streamOverErr.emit({ type: 'turn.started', sessionId: 'se', turnId: 't-live-b' });
  streamOverErr.progress.receive({ type: 'turn.started', sessionId: 'se', turnId: 't-live-b' });
  streamOverErr.progress.receive({ type: 'text.delta', sessionId: 'se', turnId: 't-live-b', text: 'Streaming B' });
  await flush(); streamOverErr.show();
  assert.equal(streamOverErr.chatText(), 'Streaming B', 'live stream B wins over stale turn A error@1000');

  // 8. Pass-4/5 Critical #1 + Important #4:
  // turn.started(B) -> poll confirms running@1100 -> poll sees idle@1200 -> equal-ts running@1200 (held!) ->
  // first legitimate turn.finished(B, finished, 'Final B') accepted once with matched guard ->
  // subsequent Host transitions running@1500 -> error@1600 ('Boom C') succeed without blocking!
  let pollFirstDetail = { status: 'idle', updatedAtMs: 1000, lastAssistantText: 'Reply A' };
  let pollFirstList = { status: 'idle', updatedAtMs: 1000 };
  const pollFirst = await wiring(t, {
    sessions: [listed('other'), { ...listed('pf', 'idle'), updatedAtMs: 1000 }],
    session: async (id) => id === 'pf' ? { ...listed(id, pollFirstDetail.status), ...pollFirstDetail } : listed(id),
  });
  pollFirst.setList(async () => ({
    sessions: [listed('other', 'idle'), { ...listed('pf', pollFirstList.status), updatedAtMs: pollFirstList.updatedAtMs }],
  }));
  await pollFirst.context.activitySource.refresh();
  await flush();
  pollFirst.emit({ type: 'turn.started', sessionId: 'pf', turnId: 't-B' });
  pollFirstList = { status: 'running', updatedAtMs: 1100 };
  pollFirstDetail = { status: 'running', updatedAtMs: 1100, lastAssistantText: 'Reply A' };
  await pollFirst.context.activitySource.refresh();
  await flush();
  pollFirstList = { status: 'idle', updatedAtMs: 1200 };
  pollFirstDetail = { status: 'idle', updatedAtMs: 1200, lastAssistantText: 'Final B' };
  await pollFirst.context.activitySource.refresh();
  await flush();
  // Equal-timestamp running@1200 before turn.finished(B) arrives MUST NOT retire t-B or bump polledTurnGeneration!
  pollFirstList = { status: 'running', updatedAtMs: 1200 };
  await pollFirst.context.activitySource.refresh();
  await flush();
  assert.equal(pollFirst.app.sessions.find((s) => s.sessionId === 'pf')?.status, 'idle');
  assert.equal(pollFirst.app.sessions.find((s) => s.sessionId === 'pf')?.polledTurnGeneration, 0);
  // First legitimate finish arrives:
  pollFirstList = { status: 'idle', updatedAtMs: 1200 };
  pollFirst.emit({ type: 'turn.finished', sessionId: 'pf', turnId: 't-B', status: 'finished', text: 'Final B' });
  await flush();
  assert.equal(pollFirst.app.sessions.find((s) => s.sessionId === 'pf')?.liveCompleted, true,
    'first legitimate turn.finished after polled completion sets liveCompleted');
  assert.equal(pollFirst.progress.unread.length, 1, 'unread completion persisted and counted once');
  assert.equal(pollFirst.progress.unread[0].text, 'Final B');
  // Duplicate replay of the same finish is suppressed:
  pollFirst.emit({ type: 'turn.finished', sessionId: 'pf', turnId: 't-B', status: 'finished', text: 'Final B' });
  await flush();
  assert.equal(pollFirst.progress.unread.length, 1);
  // Now subsequent unobserved Host transitions running@1500 -> error@1600 ('Boom C') MUST succeed and drop unread!
  pollFirstList = { status: 'running', updatedAtMs: 1500 };
  pollFirstDetail = { status: 'running', updatedAtMs: 1500, lastAssistantText: 'Final B' };
  await pollFirst.context.activitySource.refresh();
  await flush();
  assert.equal(pollFirst.app.sessions.find((s) => s.sessionId === 'pf')?.status, 'running');
  assert.equal(pollFirst.progress.unread.length, 0);
  pollFirstList = { status: 'error', updatedAtMs: 1600 };
  pollFirstDetail = { status: 'error', updatedAtMs: 1600, error: { message: 'Boom C' }, lastAssistantText: 'Final B' };
  await pollFirst.context.activitySource.refresh();
  await pollFirst.context.activitySource.selectSession('pf');
  await pollFirst.context.openWorkbench('chat');
  await flush(); pollFirst.show();
  assert.equal(pollFirst.app.sessions.find((s) => s.sessionId === 'pf')?.status, 'error');
  assert.equal(pollFirst.chatText(), '');
  assert.equal(pollFirst.chatHint(), 'Boom C');

  // 9. Pass-4 Critical #2: confirmed & acknowledged idle@1200 ('Reply B') followed by a rejected
  // equal-timestamp error@1200 ('Reply A') detail MUST retain 'Reply B' on both Compact Chat & Task Detail!
  let rejPayDetail = { status: 'idle', updatedAtMs: 1000, lastAssistantText: 'Reply A' };
  const rejPay = await wiring(t, {
    sessions: [{ ...listed('rp', 'idle'), updatedAtMs: 1000 }],
    session: async (id) => ({ ...listed(id, rejPayDetail.status), ...rejPayDetail }),
  });
  await rejPay.context.activitySource.selectSession('rp');
  await rejPay.context.openWorkbench('chat');
  await flush(); rejPay.show();
  rejPayDetail = { status: 'idle', updatedAtMs: 1200, lastAssistantText: 'Reply B' };
  rejPay.setList(async () => ({ sessions: [{ ...listed('rp', 'idle'), updatedAtMs: 1200 }] }));
  rejPay.emit({ type: 'turn.started', sessionId: 'rp', turnId: 't-rp-b' });
  rejPay.emit({ type: 'turn.finished', sessionId: 'rp', turnId: 't-rp-b', status: 'finished', text: 'Reply B' });
  await rejPay.context.activitySource.refresh();
  await flush(); rejPay.show();
  assert.equal(rejPay.chatText(), 'Reply B');
  assert.equal(rejPay.progress.unread.length, 0);
  // Now background refresh sees agreeing list idle@1200, but detail returns contradictory error@1200 with stale 'Reply A'
  rejPayDetail = { status: 'error', updatedAtMs: 1200, error: { message: 'Stale err' }, lastAssistantText: 'Reply A' };
  await rejPay.context.activitySource.refresh();
  await flush(); rejPay.show();
  assert.equal(rejPay.chatText(), 'Reply B', 'rejected equal-ts error detail must not overwrite confirmed Reply B in Compact Chat');
  rejPay.api.openTaskPreview('rp');
  await flush(); rejPay.show();
  assert.equal(rejPay.text(), 'Reply B', 'rejected equal-ts error detail must not overwrite confirmed Reply B in Compact Task Detail');

  // 10. Pass-4/5 Important #3 & Critical #3: rejected stale reads NEVER acknowledge obsolete cached Reply A
  // across ALL three routes: (a) off-list card, (b) already-listed card, and (c) off-list card promoted into list!
  // Route (a): off-list card
  let offRejPhase = 'verify-1500';
  const offRej = await wiring(t, {
    sessions: [listed('top')],
    records: [record('off-rej', 'turn-A', 'Reply A')],
    session: async (id) => {
      if (id !== 'off-rej') return listed(id);
      if (offRejPhase === 'verify-1500') return { ...listed('off-rej', 'idle'), updatedAtMs: 1500, lastAssistantText: 'Reply B' };
      if (offRejPhase === 'stale-1000') return { ...listed('off-rej', 'idle'), updatedAtMs: 1000, lastAssistantText: 'Reply A' };
      return { ...listed('off-rej', 'idle'), updatedAtMs: 1500, lastAssistantText: 'Reply B' };
    },
  });
  assert.equal(offRej.progress.unread.length, 1);
  offRejPhase = 'stale-1000';
  offRej.api.openTaskPreview('off-rej');
  await flush(); offRej.show();
  assert.deepEqual(await offRej.viewed(), [], 'Route (a) off-list: rejected stale read at 1000 must not acknowledge Reply A');
  // Route (c): promote that rejected off-list card into the top-50 list while its selected detail read is STILL unresolved,
  // and even if that selected detail read ALSO returns stale 1000!
  const promoGet = deferred();
  let usePromoDeferred = true;
  offRejPhase = 'stale-1000';
  const origOffRejSession = offRej.context.agent.session;
  offRej.context.agent.session = (id) => {
    if (id === 'off-rej' && usePromoDeferred) return promoGet.promise;
    return origOffRejSession(id);
  };
  offRej.setList(async () => ({ sessions: [listed('top'), { ...listed('off-rej', 'idle'), updatedAtMs: 1500 }] }));
  await offRej.context.activitySource.refresh();
  await flush();
  assert.deepEqual(await offRej.viewed(), [], 'Route (c) promoted with pending get: synchronous promotion must not acknowledge Reply A');
  promoGet.resolve({ ...listed('off-rej', 'idle'), updatedAtMs: 1000, lastAssistantText: 'Reply A' });
  await flush(); offRej.show();
  assert.deepEqual(await offRej.viewed(), [], 'Route (c) promoted with rejected stale get@1000: must still not acknowledge Reply A');
  usePromoDeferred = false;
  offRejPhase = 'fresh-1500';
  await offRej.context.activitySource.refresh();
  await flush(); offRej.show();
  assert.equal(offRej.text(), 'Reply B');

  // Route (b): already-listed legacy completion (`afterHostUpdatedAtMs` absent) + rejected stale detail@1000
  let listedRejMode = 'stale-1000';
  const listedRej = await wiring(t, {
    sessions: [listed('other', 'idle'), { ...listed('l-rej', 'idle'), updatedAtMs: 1500 }],
    records: [record('l-rej', 'turn-A', 'Reply A')],
    session: async (id) => {
      if (id !== 'l-rej') return { ...listed(id, 'idle'), updatedAtMs: 1500, lastAssistantText: 'Other' };
      if (listedRejMode === 'stale-1000') return { ...listed('l-rej', 'idle'), updatedAtMs: 1000, lastAssistantText: 'Reply A' };
      return { ...listed('l-rej', 'idle'), updatedAtMs: 1500, lastAssistantText: 'Reply B' };
    },
  });
  assert.equal(listedRej.progress.unread.length, 1);
  listedRej.api.openTaskPreview('l-rej');
  await flush(); listedRej.show();
  assert.deepEqual(await listedRej.viewed(), [], 'Route (b) listed: rejected stale detail@1000 must not acknowledge Reply A');
  listedRejMode = 'fresh-1500';
  await listedRej.context.activitySource.refresh();
  await flush(); listedRej.show();
  assert.equal(listedRej.text(), 'Reply B');

  // 11. Pass-5 Critical #2: immutable detail provenance — selected session displays Reply A at idle@1000,
  // then an orphan textless turn.finished(B) arrives and immediate detail read returns contradictory running@1100 (rejected):
  // MUST NOT relabel Reply A as turn B, display Reply A for B, or acknowledge B!
  let orphanProvDetail = { status: 'idle', updatedAtMs: 1000, lastAssistantText: 'Reply A' };
  const orphanProv = await wiring(t, {
    sessions: [{ ...listed('op', 'idle'), updatedAtMs: 1000 }],
    session: async (id) => ({ ...listed(id, orphanProvDetail.status), ...orphanProvDetail }),
  });
  await orphanProv.context.activitySource.selectSession('op');
  await orphanProv.context.openWorkbench('chat');
  await flush(); orphanProv.show();
  assert.equal(orphanProv.chatText(), 'Reply A');
  orphanProvDetail = { status: 'running', updatedAtMs: 1100, lastAssistantText: 'Reply A' };
  orphanProv.emit({ type: 'turn.finished', sessionId: 'op', turnId: 'turn-B', status: 'finished' });
  await flush(); orphanProv.show();
  assert.equal(orphanProv.chatText(), '', 'orphan turn.finished(B) + rejected running@1100 read must never display stale Reply A');
  assert.deepEqual(await orphanProv.viewed(), [], 'orphan turn.finished(B) must not be acknowledged by rejected read');
  orphanProvDetail = { status: 'idle', updatedAtMs: 1200, lastAssistantText: 'Reply B' };
  orphanProv.setList(async () => ({ sessions: [{ ...listed('op', 'idle'), updatedAtMs: 1200 }] }));
  await orphanProv.context.activitySource.refresh();
  await flush(); orphanProv.show();
  assert.equal(orphanProv.chatText(), 'Reply B');
  assert.deepEqual(await orphanProv.viewed(), [{ action: 'view', sessionId: 'op', turnId: 'turn-B' }]);

  // 12. readCard thrown SESSION_NOT_FOUND preserves dispatch callSeq (an older in-flight missing error
  // resolving after a newer alive poll must NOT bypass lastAliveRpcSeq and purge the session!)
  // Case 12a: ticket-based cancellation when newer poll succeeds at 1500
  let interceptCard = false;
  const slowThrow = deferred();
  const oldMissRace = await wiring(t, {
    sessions: [listed('top')],
    records: [{ ...record('om', 'turn-A', 'Cached B'), afterHostUpdatedAtMs: 2000 }],
    session: async (id) => {
      if (id !== 'om') return listed(id);
      if (interceptCard) return slowThrow.promise;
      return { ...listed('om', 'idle'), updatedAtMs: 1500, lastAssistantText: 'Old A' };
    },
  });
  assert.equal(oldMissRace.progress.unread.length, 1);
  interceptCard = true;
  oldMissRace.api.openTaskPreview('om');
  await flush();
  interceptCard = false;
  oldMissRace.context.activitySource.revalidateOffList();
  await flush();
  slowThrow.reject({ code: 'SESSION_NOT_FOUND' });
  await flush();
  assert.equal(oldMissRace.progress.unread.length, 1, 'older thrown SESSION_NOT_FOUND must not purge session (ticket cancel)');
  assert.deepEqual(await oldMissRace.viewed(), []);

  // Case 12b: dispatch callSeq watermark check directly inside applyMissingRow (newer poll returns older timestamp 1400 < verified 1500,
  // advancing lastAliveRpcSeq WITHOUT advancing cardTicket, so the delayed SESSION_NOT_FOUND reaches applyMissingRow and MUST be rejected by callSeq < lastAliveRpcSeq!)
  let mode12b = 'verify-1500';
  const slowThrow12b = deferred();
  const oldMissWatermark = await wiring(t, {
    sessions: [listed('top')],
    records: [{ ...record('om2', 'turn-A', 'Cached B'), afterHostUpdatedAtMs: 2000 }],
    session: async (id) => {
      if (id !== 'om2') return listed(id);
      if (mode12b === 'slow-throw') return slowThrow12b.promise;
      if (mode12b === 'lag-1400') return { ...listed('om2', 'idle'), updatedAtMs: 1400, lastAssistantText: 'Old A' };
      return { ...listed('om2', 'idle'), updatedAtMs: 1500, lastAssistantText: 'Old A' };
    },
  });
  assert.equal(oldMissWatermark.progress.unread.length, 1);
  mode12b = 'slow-throw';
  oldMissWatermark.api.openTaskPreview('om2');
  await flush();
  // Newer poll returns 1400 (< minHostUpdatedAtMs 1500): evaluateRpcResult advances lastAliveRpcSeq and returns ignore_older_rpc, leaving cardTicket untouched!
  mode12b = 'lag-1400';
  oldMissWatermark.context.activitySource.revalidateOffList();
  await flush();
  // Now the older openCard read rejects with SESSION_NOT_FOUND and enters applyMissingRow with its original dispatch callSeq:
  slowThrow12b.reject({ code: 'SESSION_NOT_FOUND' });
  await flush();
  assert.equal(oldMissWatermark.progress.unread.length, 1, 'older thrown SESSION_NOT_FOUND reaching applyMissingRow must be fenced by dispatch callSeq < lastAliveRpcSeq');
  assert.deepEqual(await oldMissWatermark.viewed(), []);
});

domTest('missed finish: show the latest Host reply without acknowledging it until the real finish', async (t) => {
  let reply = { ...listed('a'), lastAssistantText: 'Old A' };
  const h = await wiring(t, { sessions: [reply], records: [record('a', 'A', 'Old A')], session: async () => reply });
  h.setList(async () => ({ sessions: [reply] }));
  reply = { ...listed('a'), updatedAtMs: 1500, lastAssistantText: 'Final B' };
  h.emit({ type: 'turn.started', sessionId: 'a', turnId: 'B' });
  h.progress.receive({ type: 'tool.started', sessionId: 'a', turnId: 'B', name: 'Read' });
  for (let i = 0; i < 8; i++) await h.context.activitySource.refresh();
  h.api.openTaskPreview('a'); await flush(); h.show();
  assert.equal(h.status(), 'idle');
  assert.equal(h.text(), 'Final B');
  assert.deepEqual(h.steps(), []);
  await h.context.openWorkbench('chat'); await flush(); h.show();
  assert.equal(h.chatText(), 'Final B');
  assert.match(h.chatHint(), /待确认/u);
  assert.equal(h.context.workbenchView.viewing('a'), false);
  assert.deepEqual(h.posts, [], 'no completion or read receipt for a provisional reply');
  assert.deepEqual(h.progress.unviewedRows.map((r) => r.turnId), ['A']);

  const finish = { type: 'turn.finished', sessionId: 'a', turnId: 'B', status: 'finished', text: 'Final B' };
  h.emit(finish); h.emit(finish); await flush(); h.show();
  assert.equal(h.chatText(), 'Final B');
  assert.equal(h.chatHint(), '');
  assert.deepEqual(h.posts.filter((p) => p.action === 'complete').map((p) => p.row.turnId), ['B']);
  assert.deepEqual(await h.viewed(), [{ action: 'view', sessionId: 'a', turnId: 'B' }]);
});

domTest('F-8741b4: clearCompletedTasks marks muted and off-list live-completed tasks viewed so unmuting never resurrects them', async (t) => {
  const muteClear = await wiring(t, {
    sessions: [listed('vis'), listed('mut')],
    records: [record('vis', 't-vis', 'Vis reply'), record('mut', 't-mut', 'Muted reply')],
    session: async (id) => ({ ...listed(id, 'idle'), updatedAtMs: 1500, lastAssistantText: 'Reply' }),
  });
  muteClear.emit({ type: 'turn.started', sessionId: 'off-live', turnId: 't-off' });
  muteClear.emit({ type: 'turn.finished', sessionId: 'off-live', turnId: 't-off', status: 'finished', text: 'Off live reply' });
  await flush();
  muteClear.muted.add('mut');
  muteClear.show();
  assert.deepEqual(muteClear.progress.unread.map((r) => r.sessionId).sort(), ['off-live', 'vis']);
  muteClear.api.clearCompletedTasks();
  await flush();
  muteClear.muted.delete('mut');
  muteClear.show();
  assert.deepEqual(muteClear.progress.unread, [], 'unmuting after clearCompletedTasks must not resurrect cleared muted completion');
  assert.deepEqual((await muteClear.viewed()).map((v) => v.sessionId).sort(), ['mut', 'off-live', 'vis']);
});

domTest('F-9c79a7: committed intermediate message plus second message delta is not marked exactPrefix so final Host reply acknowledges cleanly', async (t) => {
  let twoMsgDetail = { status: 'running', updatedAtMs: 1000, lastAssistantText: '' };
  const twoMsg = await wiring(t, {
    sessions: [{ ...listed('tm', 'running'), updatedAtMs: 1000 }],
    session: async (id) => ({ ...listed(id, twoMsgDetail.status), ...twoMsgDetail }),
  });
  twoMsg.emit({ type: 'turn.started', sessionId: 'tm', turnId: 't-2m' });
  twoMsg.progress.receive({ type: 'turn.started', sessionId: 'tm', turnId: 't-2m' });
  twoMsg.progress.receive({ type: 'message.committed', sessionId: 'tm', turnId: 't-2m', text: 'Checking files first.' });
  twoMsg.progress.receive({ type: 'text.delta', sessionId: 'tm', turnId: 't-2m', text: 'Here is the final answer.' });
  twoMsgDetail = { status: 'idle', updatedAtMs: 1500, lastAssistantText: 'Here is the final answer completely.' };
  twoMsg.setList(async () => ({ sessions: [{ ...listed('tm', 'idle'), updatedAtMs: 1500 }] }));
  twoMsg.emit({ type: 'turn.finished', sessionId: 'tm', turnId: 't-2m', status: 'finished' });
  await flush();
  assert.equal(twoMsg.progress.unread[0]?.exactPrefix, false, 'concatenated committed + delta from two messages is not an exact prefix of final reply');
  twoMsg.api.openTaskPreview('tm');
  await flush(); twoMsg.show();
  assert.equal(twoMsg.text(), 'Here is the final answer completely.');
  assert.deepEqual(await twoMsg.viewed(), [{ action: 'view', sessionId: 'tm', turnId: 't-2m' }]);
});

domTest('F-e161db: detailed turn.finished carrying >24k or >200k text before global turn.finished preserves start-anchored reply and accurate truncation metadata', async (t) => {
  const long30k = `START_ANCHOR_${'x'.repeat(30_000)}_END`;
  const earlyDet = await wiring(t, {
    sessions: [{ ...listed('ed', 'running'), updatedAtMs: 1000 }],
    session: async (id) => ({ ...listed(id, 'running'), updatedAtMs: 1000, lastAssistantText: '' }),
  });
  earlyDet.emit({ type: 'turn.started', sessionId: 'ed', turnId: 't-30k' });
  earlyDet.progress.receive({ type: 'turn.started', sessionId: 'ed', turnId: 't-30k' });
  earlyDet.progress.receive({ type: 'turn.finished', sessionId: 'ed', turnId: 't-30k', status: 'finished', text: long30k });
  earlyDet.emit({ type: 'turn.finished', sessionId: 'ed', turnId: 't-30k', status: 'finished' });
  await flush();
  assert.equal(earlyDet.progress.settled('ed')?.text, long30k, 'full 30k reply preserved without 24k tail clipping');
  assert.equal(earlyDet.progress.settled('ed')?.truncated, false);
  assert.equal(earlyDet.progress.unread[0]?.text.startsWith('START_ANCHOR_'), true, 'inbox preview starts at beginning of 30k reply');
  assert.equal(earlyDet.progress.unread[0]?.exactPrefix, true);
  // Same-turn turn.started replay on a fresh detailed watch must NOT wipe the settled reply bridge:
  earlyDet.progress.receive({ type: 'turn.started', sessionId: 'ed', turnId: 't-30k' });
  assert.equal(earlyDet.progress.settled('ed')?.text, long30k, 'same-turn turn.started replay preserves settled reply');

  // >200k reply arriving on detailed turn.finished first MUST mark settled.truncated=true so 250k Host reply confirms & acknowledges!
  const huge210k = `HUGE_START_${'y'.repeat(210_000)}_TAIL`;
  let hugeDetail = { status: 'running', updatedAtMs: 1000, lastAssistantText: '' };
  const huge = await wiring(t, {
    sessions: [{ ...listed('hg', 'running'), updatedAtMs: 1000 }],
    session: async (id) => ({ ...listed(id, hugeDetail.status), ...hugeDetail }),
  });
  huge.emit({ type: 'turn.started', sessionId: 'hg', turnId: 't-210k' });
  huge.progress.receive({ type: 'turn.started', sessionId: 'hg', turnId: 't-210k' });
  huge.progress.receive({ type: 'turn.finished', sessionId: 'hg', turnId: 't-210k', status: 'finished', text: huge210k });
  hugeDetail = { status: 'idle', updatedAtMs: 1500, lastAssistantText: huge210k };
  huge.setList(async () => ({ sessions: [{ ...listed('hg', 'idle'), updatedAtMs: 1500 }] }));
  huge.emit({ type: 'turn.finished', sessionId: 'hg', turnId: 't-210k', status: 'finished' });
  await flush();
  assert.equal(huge.progress.settled('hg')?.text.length, 200_000);
  assert.equal(huge.progress.settled('hg')?.truncated, true, '>200k detailed finish must mark settled.truncated=true');
  assert.equal(huge.progress.settled('hg')?.exactPrefix, true);
  huge.api.openTaskPreview('hg');
  await flush(); huge.show();
  assert.deepEqual(await huge.viewed(), [{ action: 'view', sessionId: 'hg', turnId: 't-210k' }], 'full 210k Host reply confirms and acknowledges 200k truncated settled prefix');
});

domTest('F-246567: delayed global turn.finished for older turn A never overwrites or steals active turn B progress', async (t) => {
  const crossStream = await wiring(t, {
    sessions: [{ ...listed('cs', 'running'), updatedAtMs: 1000 }],
    session: async (id) => ({ ...listed(id, 'running'), updatedAtMs: 1000, lastAssistantText: '' }),
  });
  crossStream.emit({ type: 'turn.started', sessionId: 'cs', turnId: 't-cs-A' });
  crossStream.progress.receive({ type: 'turn.started', sessionId: 'cs', turnId: 't-cs-A' });
  crossStream.progress.receive({ type: 'text.delta', sessionId: 'cs', turnId: 't-cs-A', text: 'Old A' });
  crossStream.progress.receive({ type: 'turn.finished', sessionId: 'cs', turnId: 't-cs-A', status: 'finished', text: 'Old A' });
  crossStream.progress.receive({ type: 'turn.started', sessionId: 'cs', turnId: 't-cs-B' });
  crossStream.progress.receive({ type: 'tool.started', sessionId: 'cs', turnId: 't-cs-B', name: 'Read' });
  crossStream.progress.receive({ type: 'text.delta', sessionId: 'cs', turnId: 't-cs-B', text: 'Live B stream' });
  crossStream.api.recordSettledTurn({ type: 'turn.finished', sessionId: 'cs', turnId: 't-cs-A', status: 'finished' });
  await flush();
  assert.equal(crossStream.progress.progress('cs')?.turnId, 't-cs-B', 'lagging global finish for A must not wipe active turn B progress');
  assert.equal(crossStream.progress.progress('cs')?.text, 'Live B stream');
  assert.equal(crossStream.progress.progress('cs')?.steps.length, 1);
  crossStream.progress.receive({ type: 'turn.finished', sessionId: 'cs', turnId: 't-cs-B', status: 'finished', text: 'Final B authoritative' });
  crossStream.emit({ type: 'turn.started', sessionId: 'cs', turnId: 't-cs-B' });
  crossStream.emit({ type: 'turn.finished', sessionId: 'cs', turnId: 't-cs-B', status: 'finished' });
  await flush();
  assert.equal(crossStream.progress.settled('cs')?.text, 'Final B authoritative');

  // Reverse-order F-246567 (code-reviewer Pass-2): detailed watch subscribes AFTER turn A and sees ONLY turn B,
  // then lagging global turn.finished(A) arrives while B is active -> must NOT silence B's subsequent stream/completion,
  // AND if B instead aborts, A's completion remains in unread!
  const rev = await wiring(t, {
    sessions: [{ ...listed('rv', 'running'), updatedAtMs: 1000 }, { ...listed('rv-abort', 'running'), updatedAtMs: 1000 }],
    session: async (id) => ({ ...listed(id, 'running'), updatedAtMs: 1000, lastAssistantText: '' }),
  });
  // Session 'rv': detailed stream only sees B, global A arrives late, then B streams more and finishes
  rev.progress.receive({ type: 'turn.started', sessionId: 'rv', turnId: 't-rv-B' });
  rev.progress.receive({ type: 'text.delta', sessionId: 'rv', turnId: 't-rv-B', text: 'Part 1 of B' });
  rev.api.recordSettledTurn({ type: 'turn.finished', sessionId: 'rv', turnId: 't-rv-A', status: 'finished', text: 'Late A' });
  await flush();
  assert.equal(rev.progress.progress('rv')?.turnId, 't-rv-B', 'active B progress survives late global A');
  rev.progress.receive({ type: 'text.delta', sessionId: 'rv', turnId: 't-rv-B', text: ' + Part 2' });
  assert.equal(rev.progress.progress('rv')?.text, 'Part 1 of B + Part 2', 'later B deltas are not dropped after late global A');
  rev.progress.receive({ type: 'turn.finished', sessionId: 'rv', turnId: 't-rv-B', status: 'finished', text: 'Complete B' });
  rev.emit({ type: 'turn.started', sessionId: 'rv', turnId: 't-rv-B' });
  rev.emit({ type: 'turn.finished', sessionId: 'rv', turnId: 't-rv-B', status: 'finished' });
  await flush();
  assert.equal(rev.progress.settled('rv')?.text, 'Complete B', 'B completion lands in settled');
  assert.equal(rev.progress.unread.find((r) => r.sessionId === 'rv')?.turnId, 't-rv-B', 'B completion replaces A in unread');
  assert.equal(rev.progress.unread.find((r) => r.sessionId === 'rv')?.text, 'Complete B');

  // Session 'rv-abort': detailed stream sees A then B, global A arrives late, then B aborts -> A's completion was not dropped!
  rev.progress.receive({ type: 'turn.started', sessionId: 'rv-abort', turnId: 't-ra-A' });
  rev.progress.receive({ type: 'turn.started', sessionId: 'rv-abort', turnId: 't-ra-B' });
  rev.api.recordSettledTurn({ type: 'turn.finished', sessionId: 'rv-abort', turnId: 't-ra-A', status: 'finished', text: 'Saved A' });
  rev.emit({ type: 'turn.started', sessionId: 'rv-abort', turnId: 't-ra-B' });
  rev.emit({ type: 'turn.finished', sessionId: 'rv-abort', turnId: 't-ra-B', status: 'aborted' });
  await flush();
  assert.equal(rev.posts.some((p) => p.action === 'complete' && p.row?.sessionId === 'rv-abort' && p.row?.turnId === 't-ra-A' && p.row?.text === 'Saved A'),
    true, 'late global completion for older turn A is still recorded in inbox when B has not completed');

  // 3-turn out-of-order: B completed in inbox, C is active on detailed stream, and super-late global A arrives -> must NOT overwrite B in inbox!
  const multi = await wiring(t, {
    sessions: [
      { ...listed('m3', 'running'), updatedAtMs: 1000 },
      { ...listed('syn', 'running'), updatedAtMs: 1000 },
    ],
    session: async (id) => ({ ...listed(id, 'running'), updatedAtMs: 1000, lastAssistantText: '' }),
  });
  multi.progress.receive({ type: 'turn.started', sessionId: 'm3', turnId: 't-m3-B' });
  multi.progress.receive({ type: 'turn.finished', sessionId: 'm3', turnId: 't-m3-B', status: 'finished', text: 'Completed B' });
  multi.api.recordSettledTurn({ type: 'turn.finished', sessionId: 'm3', turnId: 't-m3-B', status: 'finished' });
  multi.progress.receive({ type: 'turn.started', sessionId: 'm3', turnId: 't-m3-C' });
  multi.api.recordSettledTurn({ type: 'turn.finished', sessionId: 'm3', turnId: 't-m3-A', status: 'finished', text: 'Super-late A' });
  await flush();
  assert.equal(multi.progress.unviewedRows.find((r) => r.sessionId === 'm3')?.turnId, 't-m3-B', 'super-late A must not overwrite already-completed B in inbox');

  // Synthetic ID-less global finish never silences detailed turns, and 64-session / 16-turn bounds + clear() on reconnect work cleanly:
  multi.api.recordSettledTurn({ type: 'turn.finished', sessionId: 'syn', status: 'finished', text: 'Anonymous finish' });
  multi.progress.receive({ type: 'turn.started', sessionId: 'syn', turnId: 't-syn-real' });
  multi.progress.receive({ type: 'text.delta', sessionId: 'syn', turnId: 't-syn-real', text: 'Real turn live' });
  assert.equal(multi.progress.progress('syn')?.text, 'Real turn live', 'synthetic observed-* ID never marks real detailed turns superseded');
  for (let s = 0; s < 68; s++) {
    for (let k = 0; k < 18; k++) {
      multi.progress.receive({ type: 'turn.started', sessionId: `cap-${s}`, turnId: `t-${k}` });
    }
  }
  assert.equal(multi.progress.progress('cap-67')?.turnId, 't-17');
  multi.progress.clear();
  assert.equal(multi.progress.progress('cap-67'), undefined, 'clear() resets conversations and detailed turn tracking on reconnect');
  multi.progress.receive({ type: 'turn.started', sessionId: 'cap-67', turnId: 't-16' });
  multi.progress.receive({ type: 'text.delta', sessionId: 'cap-67', turnId: 't-16', text: 'Post-reconnect replay' });
  assert.equal(multi.progress.progress('cap-67')?.text, 'Post-reconnect replay', 'turn IDs seen before clear() are accepted after reconnect');
});
