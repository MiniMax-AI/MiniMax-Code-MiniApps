// Pure merge rules for the compact pet: project grouping from session summaries, and which of a
// cached unread completion or the live session facts (turn, status, permission, full reply) wins.

const basename = (path) => path.replace(/[\\/]+$/u, '').split(/[\\/]/u).pop() || path;

/** Groups `session.list()` summaries by workspace, keeping the first-seen (most recent) order. */
export function deriveSessionProjects(sessions) {
  const projects = [];
  const bySession = new Map();
  const firstSession = new Map();
  for (const row of sessions) {
    const path = row.projectPath || '';
    const id = path || 'default';
    bySession.set(row.sessionId, id);
    if (firstSession.has(id)) continue;
    firstSession.set(id, row.sessionId);
    projects.push({ id, path, name: path ? basename(path) : '' });
  }
  return { projects, bySession, firstSession };
}

/** A cached completion only stands for its session while that session is idle on the same turn. */
export function activeUnreadCompletion(completion, native) {
  if (!completion) return null;
  if (!native) return completion;
  return native.status === 'idle' && (!native.observedTurnId || native.observedTurnId === completion.turnId) ? completion : null;
}

const indexSessions = (sessions) => new Map(sessions.map((row) => [row.sessionId, row]));

export function buildBellTasks({ sessions, unread, reminderItems, getProgress, getNotificationText, labels }) {
  const byId = indexSessions(sessions);
  const running = sessions.filter((row) => row.status === 'running')
    .sort((a, b) => Number(b.needsAnswer === true) - Number(a.needsAnswer === true) || b.updatedAtMs - a.updatedAtMs);
  const finished = unread.filter((row) => activeUnreadCompletion(row, byId.get(row.sessionId)));
  const included = new Set([...running, ...finished].map((row) => row.sessionId));
  const errors = reminderItems.filter((row) => row.displayStatus === 'error' && !included.has(row.sessionId));
  return [
    ...running.map((row) => {
      const observed = getProgress(row.sessionId);
      const progress = !row.observedTurnId || observed?.turnId === row.observedTurnId ? observed : null;
      const preview = row.needsAnswer ? labels.needsAnswer : progress?.steps.at(-1) || progress?.text || labels.running;
      return { ...row, displayStatus: 'running', preview };
    }),
    ...finished.map((row) => ({ ...row, displayStatus: 'completed', preview: row.text || labels.completed })),
    ...errors.map((row) => ({ ...row, preview: getNotificationText(row) })),
  ];
}

export function mergeCompactTaskLists({ sessions, unread, reminderItems, previews }) {
  const byId = indexSessions(sessions);
  const finished = unread.filter((row) => activeUnreadCompletion(row, byId.get(row.sessionId)))
    .map((row) => ({ ...row, status: 'idle', liveCompleted: true, previewText: row.text }));
  const finishedIds = new Set(finished.map((row) => row.sessionId));
  return {
    recent: [...finished, ...reminderItems.filter((item) => !finishedIds.has(item.sessionId))
      .map((item) => ({ ...item, previewText: previews[item.sessionId] || '' }))],
    allSessions: [...finished, ...sessions.filter((row) => !finishedIds.has(row.sessionId))],
  };
}

const errorText = (detail) => typeof detail?.error === 'string' ? detail.error
  : typeof detail?.error?.message === 'string' ? detail.error.message : '';

export function buildTaskPreviewState({ task, completion, sessions, availability, selectedSessionId, appDetail, detailLoading, detailError, observedProgress }) {
  const id = task.sessionId;
  if (availability === 'not_permitted') {
    return { availability: 'not_permitted', selectedSessionId: id, session: null, detail: null, detailLoading: false, detailError: null,
      steps: undefined, canOpenHost: false, reminderCompleted: false, readable: false };
  }
  const native = sessions.find((row) => row.sessionId === id);
  const saved = activeUnreadCompletion(completion ?? task.completion, native);
  const targetTurnId = saved ? saved.turnId : native?.observedTurnId;
  const progress = targetTurnId && observedProgress?.turnId !== targetTurnId ? null : observedProgress ?? null;
  const session = saved ? { ...saved, status: 'idle', liveCompleted: true } : native || task.row;
  const hostDetail = appDetail?.sessionId === id ? appDetail : task.detail;
  // The Host detail is persisted with or after the observed turn, so it is current unless the
  // session has since moved on; it also carries the reply the 6000-character cache truncated.
  const hostCurrent = Boolean(hostDetail) && (!native || hostDetail.updatedAtMs >= native.updatedAtMs);
  const fullReply = hostDetail?.sessionId === id && hostDetail.status !== 'running' && Boolean(hostDetail.lastAssistantText)
    && (!saved || hostCurrent);
  const loading = Boolean(task.waiting || selectedSessionId === id && detailLoading);
  const failure = task.error || (selectedSessionId === id ? detailError : null) || null;
  const hasReply = Boolean(saved?.text || hostDetail || progress?.text);
  const hostError = errorText(hostDetail);
  const status = !saved && (hostDetail?.status === 'error' || session?.status === 'error') ? 'error' : session?.status;
  const detail = hasReply || saved && !loading && !failure ? { ...session, sessionId: id, status,
    ...(!saved && hostError ? { error: hostError } : {}),
    lastAssistantText: fullReply ? hostDetail.lastAssistantText : saved?.text || progress?.text || hostDetail?.lastAssistantText || '' } : null;
  return { availability: availability === 'ready' || saved || progress ? 'ready' : availability, selectedSessionId: id, session, detail,
    detailLoading: loading, detailError: saved?.text ? null : failure,
    steps: progress?.steps, canOpenHost: availability === 'ready' && !id.startsWith('pet:'),
    reminderCompleted: Boolean(native?.liveCompleted && (!saved || !native.observedTurnId || native.observedTurnId === saved.turnId)),
    readable: Boolean(detail && (saved?.text || hostCurrent)) };
}

/** Columns for the expanded bell: fill the height first, never narrower than `minColumnWidth`. */
export function expandedNoticeColumns({ count, availableHeight, availableWidth = 248, rowHeight = 41, minColumnWidth = 180 }) {
  return Math.min(Math.max(1, Math.floor(availableWidth / minColumnWidth)), Math.ceil(count / Math.max(1, Math.floor(availableHeight / rowHeight))));
}
