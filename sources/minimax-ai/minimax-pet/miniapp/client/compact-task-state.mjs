// Pure merge rules for the compact pet: project grouping from session summaries, and which of a
// cached unread completion or the live session facts (turn, status, permission, full reply) wins.
import { isPermissionError } from './activity.mjs';

const basename = (path) => path.replace(/[\\/]+$/u, '').split(/[\\/]/u).pop() || path;

/**
 * Groups `session.list()` summaries by workspace, keeping the first-seen (most recent) order.
 * With `fallbackDefault`, an empty history still offers the default workspace.
 */
export function deriveSessionProjects(sessions, { fallbackDefault = false } = {}) {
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
  if (!projects.length && fallbackDefault) projects.push({ id: 'default', path: '', name: '' });
  return { projects, bySession, firstSession };
}

const replyMatchesSaved = (saved, reply) => typeof reply === 'string'
  && (saved.truncated ? reply.startsWith(saved.text) : reply === saved.text);

/**
 * When no live turn was observed in this epoch (after a restart or reconnect) and an idle Host
 * read is strictly newer than `completion.updatedAtMs` while carrying a different reply than an
 * `exactPrefix` cache, a newer turn finished while the pet was offline: the old cached turn is obsolete.
 */
export function hostSupersedesCompletion(completion, authoritative, hostDetail) {
  if (!completion || authoritative?.observedTurnId || authoritative?.provisional || !hostDetail ||
      hostDetail.provisional || hostDetail.sessionId !== completion.sessionId) return false;
  if ((hostDetail.hostStatus ?? hostDetail.status) !== 'idle') return false;
  const hostTs = hostDetail.hostUpdatedAtMs ?? hostDetail.updatedAtMs;
  if (!Number.isFinite(hostTs) || hostTs <= completion.updatedAtMs) return false;
  return Boolean(completion.exactPrefix && completion.text && typeof hostDetail.lastAssistantText === 'string'
    && !replyMatchesSaved(completion, hostDetail.lastAssistantText));
}

/** A cached completion only stands for its session while that session is idle on the same turn. */
export function activeUnreadCompletion(completion, native, hostDetail = null) {
  if (!completion) return null;
  // An off-list session has no list row; a direct Host read of it is just as authoritative.
  const authoritative = native || (hostDetail?.sessionId === completion.sessionId ? hostDetail : null);
  if (!authoritative) return completion;
  if (authoritative.provisional || (authoritative.polledTurnGeneration ?? 0) > 0) return null;
  if (hostSupersedesCompletion(completion, authoritative, hostDetail)) return null;
  const status = authoritative.hostStatus ?? authoritative.status;
  return status === 'idle' && (!authoritative.observedTurnId || authoritative.observedTurnId === completion.turnId) ? completion : null;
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
  const reminders = reminderItems.filter((item) => !finishedIds.has(item.sessionId))
    .map((item) => ({ ...item, previewText: previews[item.sessionId] || '' }));
  // A live question outranks unread completions, so it is never pushed out of the top three.
  return {
    recent: [...reminders.filter((item) => item.needsAnswer === true), ...finished, ...reminders.filter((item) => item.needsAnswer !== true)],
    allSessions: [...finished, ...sessions.filter((row) => !finishedIds.has(row.sessionId))],
  };
}

/**
 * Whether a Host read is the reply of a completed turn: idle, newer than the Host time seen before
 * the turn started, and, when the cached text is exactly the reply's start, holding that text.
 */
export function hostConfirmsCompletion(saved, hostDetail) {
  if (!saved || !hostDetail || hostDetail.provisional || (hostDetail.hostStatus ?? hostDetail.status) !== 'idle') return false;
  const hostTs = hostDetail.hostUpdatedAtMs ?? hostDetail.updatedAtMs;
  const afterTs = Number.isSafeInteger(saved.afterHostUpdatedAtMs) ? saved.afterHostUpdatedAtMs : null;
  if (!Number.isFinite(hostTs) || afterTs !== null && hostTs <= afterTs) return false;
  if (!saved.exactPrefix || !saved.text) return true;
  return replyMatchesSaved(saved, hostDetail.lastAssistantText);
}

const errorText = (detail) => typeof detail?.error === 'string' ? detail.error
  : typeof detail?.error?.message === 'string' ? detail.error.message : '';

export function buildTaskPreviewState({ task, completion, sessions, availability, sessionsError = null, selectedSessionId, appDetail,
  detailLoading, detailRejected = false, detailError, detailErrorSessionId = null, observedProgress }) {
  const id = task.sessionId;
  // A failed read keeps naming its task after the source drops the selection (a deleted session).
  const failure = task.error || (selectedSessionId === id || detailErrorSessionId === id ? detailError : null) || null;
  const hidden = { selectedSessionId: id, session: null, detail: null, detailLoading: false, steps: undefined,
    canOpenHost: false, reminderCompleted: false, readable: false };
  if (availability === 'not_permitted' || isPermissionError({ code: failure })) return { availability: 'not_permitted', ...hidden, detailError: null };
  // Cached replies are shown only while the Host still grants the read: a resolved observer,
  // a reconnect or a runtime failure hides them until a snapshot is ready again.
  if (availability !== 'ready') return { availability, ...hidden, detailError: sessionsError || failure };
  const native = sessions.find((row) => row.sessionId === id);
  const hostDetail = appDetail?.sessionId === id ? appDetail : task.detail?.sessionId === id ? task.detail : null;
  const hostTs = hostDetail?.hostUpdatedAtMs ?? hostDetail?.updatedAtMs;
  const minHostTs = Math.max(native?.minHostUpdatedAtMs ?? 0, native?.hostUpdatedAtMs ?? 0, hostDetail?.minHostUpdatedAtMs ?? 0);
  const earlierRead = typeof native?.activityRevision === 'number' && typeof hostDetail?.activityRevision === 'number'
    && hostDetail.activityRevision < native.activityRevision;
  const readTurn = hostDetail?.observedTurnId;
  const nativeTurnMatches = !native?.observedTurnId || !readTurn || readTurn === native.observedTurnId;
  const candidateFresh = Boolean(hostDetail) && !earlierRead && nativeTurnMatches && Number.isFinite(hostTs) && hostTs >= minHostTs;
  const freshHostDetail = candidateFresh ? hostDetail : null;
  // A deleted or missing session has no cached reply left to show (3.1.20+ Hosts use upper case).
  const missing = typeof failure === 'string' && failure.toLowerCase() === 'session_not_found';
  const rawCompletion = missing ? null : (completion ?? task.completion ?? null);
  const superseded = hostSupersedesCompletion(rawCompletion, native, freshHostDetail);
  const saved = missing || superseded ? null : activeUnreadCompletion(rawCompletion, native, freshHostDetail);
  const targetTurnId = saved ? saved.turnId : native?.observedTurnId;
  const progress = native?.provisional || (targetTurnId && observedProgress?.turnId !== targetTurnId) ? null : observedProgress ?? null;
  const session = saved ? { ...saved, status: 'idle', liveCompleted: true } : native || freshHostDetail || task.row;
  const hostStatus = hostDetail?.hostStatus ?? hostDetail?.status;
  // A Host read speaks for the turn on screen only when it is at least as new as every Host record
  // seen before that turn began, belongs to that turn, and is not overtaken by later activity.
  // While a turn runs, session.get still returns the previous committed reply, so live progress wins.
  const running = session?.status === 'running';
  const turnMatches = nativeTurnMatches && (!saved?.turnId || !readTurn || readTurn === saved.turnId);
  // A completion records the Host time seen before its turn started, which survives reconnects:
  // only a newer idle read holding its reply is that turn's (hostConfirmsCompletion).
  const afterTs = Number.isSafeInteger(saved?.afterHostUpdatedAtMs) ? saved.afterHostUpdatedAtMs : null;
  const hostFresh = candidateFresh && turnMatches;
  const hostCompatible = !running && hostStatus !== 'running' && (!session?.status || hostStatus === session.status);
  const host = !hostFresh ? null : saved ? (hostConfirmsCompletion(saved, hostDetail) ? hostDetail : null)
    : hostCompatible ? hostDetail : null;
  const hostCurrent = Boolean(host) && hostStatus === 'idle';
  const fullReply = Boolean(host?.lastAssistantText) && (session?.status ?? 'idle') === 'idle' && hostCurrent;
  // Once a fresh idle Host read confirms the turn, its full reply always replaces any 6000-char cache preview.
  const reply = fullReply ? host.lastAssistantText : saved?.text || progress?.text || host?.lastAssistantText || '';
  const loading = Boolean(task.waiting || selectedSessionId === id && detailLoading);
  const rejected = Boolean(task.rejected || selectedSessionId === id && detailRejected);
  const hostError = errorText(host);
  const status = !saved && (host?.status === 'error' || session?.status === 'error') ? 'error' : session?.status;
  // Only real text, or a Host read / held terminal outcome that confirms an empty, stopped, or failed state,
  // becomes a detail. A pet task has no Host read, so its known session is all there is to show.
  const synthetic = id.startsWith('pet:') && !loading && !failure && Boolean(session);
  const heldTerminal = !loading && !failure && Boolean(session) && (status === 'error' || status === 'aborted');
  const detail = saved?.text || host || progress?.text || synthetic || heldTerminal ? { ...session, sessionId: id, status,
    ...(!saved && hostError ? { error: hostError } : {}),
    lastAssistantText: reply } : null;
  const reminderCompleted = Boolean(native?.liveCompleted && status === 'idle' && (!saved || !native.observedTurnId || native.observedTurnId === saved.turnId));
  // Reading acknowledges a completed turn the Host has confirmed (a list row or a read of it);
  // a running, failed or aborted turn, or an unverified off-list cache, is never read. A pending
  // read, or one rejected as stale, may still contradict the cache, so it waits for the next read.
  const completedView = Boolean(saved || superseded || reminderCompleted) && session?.status === 'idle' && Boolean(native || host);
  // A failed or rejected read never confirms; with a known prior Host time, nothing short of a Host read of this turn does.
  const awaitingConfirm = loading || Boolean(task.reading) || rejected || Boolean(failure) || Boolean(hostDetail) && !host || afterTs !== null && !id.startsWith('pet:') && !host;
  return { availability, selectedSessionId: id, session, detail,
    detailLoading: loading, detailError: saved?.text && !saved.confirmedEmptyHost ? null : failure,
    steps: progress?.steps, canOpenHost: !id.startsWith('pet:'),
    reminderCompleted, readable: Boolean(completedView && !awaitingConfirm && detail && (saved?.text || hostCurrent)) };
}

/** Columns for the expanded bell: fill the height first, never narrower than `minColumnWidth`. */
export function expandedNoticeColumns({ count, availableHeight, availableWidth = 248, rowHeight = 41, minColumnWidth = 180 }) {
  return Math.min(Math.max(1, Math.floor(availableWidth / minColumnWidth)), Math.ceil(count / Math.max(1, Math.floor(availableHeight / rowHeight))));
}

const textStr = (value) => typeof value === 'string' ? value : '';
const rowPhase = (row) => row?.needsAnswer === true ? 'needs_answer'
  : row?.status === 'idle' && row.liveCompleted === true ? 'completed'
    : textStr(row?.status) || textStr(row?.displayStatus);
const normalizeErrorCode = (error) => {
  if (!error) return null;
  return textStr(error?.code) || textStr(error?.message) || textStr(error) || 'result_unknown';
};

/**
 * Single canonical view projection consumed by Compact Task Detail and Compact Chat.
 * Guarantees cross-surface parity for unavailable, needs_answer, running, error, aborted, readError, and idle states.
 */
export function projectSessionView(input = {}) {
  const availability = input.availability ?? (input.available === false ? 'unavailable' : 'ready');
  const available = input.available !== undefined ? Boolean(input.available) : availability === 'ready';
  const id = textStr(input.id ?? input.selectedSessionId);
  const session = id && input.session?.sessionId === id ? input.session : (id ? null : input.session ?? null);
  const detail = id && input.detail?.sessionId === id ? input.detail : null;
  const loading = Boolean(input.loading ?? input.detailLoading);
  const readError = available ? normalizeErrorCode(input.error ?? input.detailError) : null;
  const steps = available && Array.isArray(input.steps) ? input.steps : [];
  const canOpenHost = Boolean(available && id && !id.startsWith('pet:') && input.canOpenHost !== false);
  const readable = Boolean(available && input.readable);
  const reminderCompleted = Boolean(available && input.reminderCompleted);

  if (!available) {
    return {
      available: false, availability, id, phase: 'unavailable',
      replyText: '', turnError: '', readError: null,
      showLoading: false, isEmptyIdle: false, isAborted: false,
      steps: [], canOpenHost: false, readable: false, reminderCompleted: false,
    };
  }

  const rawPhase = rowPhase(session) || rowPhase(detail) || '';
  const phase = rawPhase || (detail?.status === 'error' ? 'error' : '');
  const isError = phase === 'error' || detail?.status === 'error';
  const isAborted = !isError && phase === 'aborted';
  const effectivePhase = isError ? 'error' : phase;
  const turnError = isError ? errorText(detail) : '';

  // Never display an earlier turn's assistant reply when the current view is asking a question,
  // failing with a turn error, or failing with an RPC read error.
  const hideHistoricalReply = effectivePhase === 'needs_answer' || isError || Boolean(readError);
  const replyText = hideHistoricalReply ? '' : textStr(detail?.lastAssistantText);
  const showLoading = effectivePhase !== 'needs_answer' && !readError && Boolean(loading && !detail || (!detail && id && !isError && !isAborted));
  const isEmptyIdle = !readError && !showLoading && !isError && !isAborted && effectivePhase !== 'needs_answer' && effectivePhase !== 'running'
    && Boolean(id && detail && !replyText);

  return {
    available: true,
    availability,
    id,
    phase: effectivePhase,
    replyText,
    turnError,
    readError,
    showLoading,
    isEmptyIdle,
    isAborted,
    steps,
    canOpenHost,
    readable,
    reminderCompleted,
  };
}
