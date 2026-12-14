import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activeUnreadCompletion, buildBellTasks, buildTaskPreviewState, deriveSessionProjects, expandedNoticeColumns, mergeCompactTaskLists,
} from '../miniapp/client/compact-task-state.mjs';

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
    assert.equal(state.detail.status, status, status);
    assert.equal(state.detail.lastAssistantText, 'reply B', status);
    assert.equal(state.steps, undefined, `${status}: progress of turn A is not shown`);
    assert.equal(state.detail.error, status === 'error' ? 'boom' : undefined);
    assert.equal(state.reminderCompleted, false);
  }
});

test('not_permitted hides cached completion text while unavailable still shows it offline', () => {
  const task = { sessionId: 'a', completion: staleA('a') };
  const sessions = [row('a', 'idle', { observedTurnId: 'turn-a' })];
  assert.deepEqual(preview({ task, sessions, availability: 'not_permitted' }), {
    availability: 'not_permitted', selectedSessionId: 'a', session: null, detail: null, detailLoading: false, detailError: null,
    steps: undefined, canOpenHost: false, reminderCompleted: false, readable: false,
  });
  const offline = preview({ task, sessions, availability: 'unavailable' });
  assert.equal(offline.availability, 'ready');
  assert.equal(offline.canOpenHost, false);
  assert.equal(offline.detail.lastAssistantText, 'old reply A');
  assert.equal(offline.readable, true);
});

test('a loaded full Host reply overrides the truncated saved completion', () => {
  const full = `${'x'.repeat(6500)}\n<deliver-assets>\n- report.md\n</deliver-assets>`;
  const saved = { ...staleA('a'), turnId: 'turn-b', text: full.slice(0, 6000), updatedAtMs: 2000 };
  // The Host persisted the same idle turn a moment after the client recorded it.
  const native = row('a', 'idle', { liveCompleted: true, updatedAtMs: 2003 });
  const task = { sessionId: 'a', completion: saved };
  const loading = preview({ task, sessions: [native], selectedSessionId: 'a', detailLoading: true });
  assert.equal(loading.detailLoading, true);
  assert.equal(loading.detail.lastAssistantText, saved.text);
  assert.equal(loading.readable, true);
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

test('expanded notices never split a 248px stack into crushed columns', () => {
  assert.equal(expandedNoticeColumns({ count: 25, availableHeight: 200 }), 1);
  assert.equal(expandedNoticeColumns({ count: 25, availableHeight: 200, availableWidth: 400 }), 2);
  assert.equal(expandedNoticeColumns({ count: 3, availableHeight: 200, availableWidth: 600 }), 1);
  assert.equal(expandedNoticeColumns({ count: 12, availableHeight: 20, availableWidth: 600 }), 3);
});
