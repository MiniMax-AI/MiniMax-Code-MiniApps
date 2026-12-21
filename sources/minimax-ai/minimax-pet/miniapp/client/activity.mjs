// Public Page Agent adapter. No Host activity projection, private IPC or inferred asks/unread state.
import { t } from './i18n.mjs';
import {
  acceptLifecycleEvent,
  createSessionRecord,
  evaluateDetailResponse,
  evaluateRpcResult,
} from './session-reducer.mjs';

export const STATUS_ANIM = Object.freeze({ idle: 'idle', running: 'running', error: 'failed', aborted: 'idle', completed: 'review' });
const RAW_STATUSES = new Set(['idle', 'running', 'error', 'aborted']);
const PRIORITY = ['error', 'completed', 'running', 'aborted', 'idle'];
const codeOf = (error) => {
  const raw = error?.code || error?.message;
  return typeof raw === 'string' && raw ? raw.toLowerCase() : 'runtime_unavailable';
};
// Host 3.1.20+ rejects revoked reads with PERMISSION_DENIED; older Hosts use not_permitted.
const PERMISSION_CODES = new Set(['not_permitted', 'permission_denied']);
export const isPermissionError = (error) => PERMISSION_CODES.has(codeOf(error));
const invalid = () => Object.assign(new Error('invalid_request'), { code: 'invalid_request' });
const displayStatus = (row) => row.liveCompleted ? 'completed' : row.status;
const emptyCounts = () => ({ total: 0, idle: 0, running: 0, error: 0, aborted: 0, completed: 0 });
const idOf = (value) => typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : null;

/**
 * Public session API (`window.miniapp.session`) with the 3.1.6 `window.mcode.miniapp.agent`
 * fallback. Both expose the same sessions/session/observe/cancel shape to the activity source.
 * Defaults to the page's Host bridges; tests inject their own.
 */
export function createSessionAgentAdapter({ miniapp = globalThis.miniapp, legacyMiniapp = globalThis.mcode?.miniapp } = {}) {
  if (typeof miniapp?.session?.list !== 'function') return legacyMiniapp?.agent ?? null;
  return {
    sessions: () => miniapp.session.list(),
    session: (id) => id === undefined ? miniapp.session.get() : miniapp.session.get(id),
    observe: (target, opts) => miniapp.session.observe(target, opts),
    cancel: (requestId) => (miniapp.agent ?? legacyMiniapp?.agent)?.cancel?.(requestId),
  };
}

export function normalizeSession(raw, { detail = false } = {}) {
  if (!raw || typeof raw !== 'object' || !idOf(raw.sessionId) || !RAW_STATUSES.has(raw.status) || !Number.isSafeInteger(raw.updatedAtMs) || raw.updatedAtMs < 0 || (raw.title !== undefined && typeof raw.title !== 'string')) throw invalid();
  const session = { sessionId: raw.sessionId, title: (raw.title || t('desk.untitled')).slice(0, 1000), status: raw.status, updatedAtMs: raw.updatedAtMs };
  if (detail) {
    if (typeof raw.error?.message === 'string') session.error = raw.error.message;
    if (typeof raw.lastAssistantText === 'string') session.lastAssistantText = raw.lastAssistantText;
  } else if (typeof raw.workspaceDir === 'string') {
    session.projectPath = raw.isDefaultWorkspace ? '' : raw.workspaceDir;
  }
  return session;
}

export function createActivitySource({ agent, onChange, onSettled, onSessionMissing, extraSessionIds, openSessionId, refreshCatalog, allowSession = () => true, pollIntervalMs = 5000, pollingEnabled = true, now = Date.now, makeRequestId = () => `pet-observe-${globalThis.crypto.randomUUID()}` }) {
  let generation = 0;
  let sequence = 0;
  let detailSequence = 0;
  let inFlight = null;
  let catalogRefresh = null;
  let observer = null;
  let started = false;
  let disposed = false;
  let timer = null;
  let desiredId = null;
  let rows = new Map();
  const records = new Map();
  // Only the last completed snapshot contributes evidence. A detail read, including
  // one requested by the same snapshot, must never count as a second poll.
  let terminalPolls = new Map();
  // Cross-reconnect causal memory: Host timestamps and turn clocks outlive observer reconnects
  // so a pre-reconnect turn completion can still tell a newer Host record from a stale one.
  const knownHostUpdatedAtMs = new Map();
  const preTurnHostBySession = new Map();
  const settledClockBySession = new Map();
  const activityClockBySession = new Map();
  const retiredTurnsBySession = new Map();
  let causalClock = 0;
  let rpcSequence = 0;
  let currentListBatch = 0;
  let pendingRevalidate = false;
  let snapshotIds = new Set();
  let verifiedOutside = new Map();
  let cardOwnerGen = 0;
  let cardTicket = 0;
  let cardState = { sessionId: null, ownerGen: 0, detail: null, fallback: null, loading: false, reading: false, rejected: false, error: null };

  const noteHostUpdatedAtMs = (id, updatedAtMs) => {
    if (Number.isFinite(updatedAtMs)) knownHostUpdatedAtMs.set(id, Math.max(knownHostUpdatedAtMs.get(id) ?? 0, updatedAtMs));
  };
  const resetCard = () => {
    cardOwnerGen++;
    cardTicket++;
    cardState = { sessionId: null, ownerGen: cardOwnerGen, detail: null, fallback: null, loading: false, reading: false, rejected: false, error: null };
  };
  let state = { availability: 'connecting', sessions: [], originSession: null, selectedSessionId: null, detail: null, detailLoading: false, detailRejected: false, detailError: null, detailErrorSessionId: null, error: null };
  const releaseWaiters = new Set();
  const current = (epoch) => !disposed && generation === epoch;
  const eventSequence = (id) => records.get(id)?.eventSeq ?? 0;
  const order = (a, b) => b.updatedAtMs - a.updatedAtMs || eventSequence(b.sessionId) - eventSequence(a.sessionId) || a.sessionId.localeCompare(b.sessionId);

  function recordOf(id) {
    if (!records.has(id)) {
      const knownTs = knownHostUpdatedAtMs.get(id) ?? null;
      const base = createSessionRecord(id, {
        minHostUpdatedAtMs: knownTs ?? 0,
        hostTs: knownTs,
        retiredTurns: retiredTurnsBySession.get(id) ?? null,
        settledClock: settledClockBySession.get(id) ?? 0,
        activityClock: activityClockBySession.get(id) ?? 0,
      });
      records.set(id, base);
    }
    return records.get(id);
  }
  function saveRecord(id, rec) {
    records.set(id, rec);
    if (rec.activityClock > 0) activityClockBySession.set(id, rec.activityClock);
    if (rec.settledClock > 0) settledClockBySession.set(id, rec.settledClock);
    if (rec.retiredTurns.length > 0) {
      retiredTurnsBySession.delete(id);
      retiredTurnsBySession.set(id, rec.retiredTurns);
      if (retiredTurnsBySession.size > 256) {
        retiredTurnsBySession.delete(retiredTurnsBySession.keys().next().value);
      }
    }
    return rec;
  }
  function provisionalStatus(rec) {
    const poll = terminalPolls.get(rec.sessionId);
    return poll?.repeated && poll.eventSeq === rec.eventSeq &&
      rec.observed?.guard === 'pending' && rec.observed.outcome === 'running' ? poll : null;
  }
  function displayRow(row) {
    const poll = provisionalStatus(recordOf(row.sessionId));
    // This is a display override only: the reducer still owns the running turn.
    // Neither idle nor a later running snapshot can retire it based on this hint.
    // Sort and expire reminders from the Host status time, not the turn's start.
    return poll ? { ...row, status: poll.status, updatedAtMs: poll.ts, hostUpdatedAtMs: poll.ts, provisional: true, liveCompleted: false } : row;
  }
  function withIdentity(row) {
    const rec = recordOf(row.sessionId);
    row = displayRow(row);
    return {
      ...row,
      observedTurnId: rec.turnId,
      polledTurnGeneration: rec.polledTurnGeneration,
      activityRevision: rec.revision,
      minHostUpdatedAtMs: rec.minHostUpdatedAtMs,
      animationKey: JSON.stringify([generation, row.sessionId, rec.turnId, rec.revision, displayStatus(row)]),
    };
  }
  function aggregate(sessions) {
    const counts = emptyCounts();
    for (const row of sessions) { counts.total++; counts[displayStatus(row)]++; }
    const status = state.availability === 'ready' ? PRIORITY.find((name) => counts[name] > 0) ?? 'idle' : null;
    const primarySession = status ? sessions.find((row) => displayStatus(row) === status) ?? null : null;
    return { status, primarySession, counts, animationKey: primarySession?.animationKey ?? JSON.stringify([generation, status]) };
  }
  function emit(patch) {
    if (disposed) return;
    state = { ...state, ...patch, sessions: [...rows.values()].map(withIdentity).sort(order) };
    const combined = aggregate(state.sessions);
    onChange({ ...state, sessions: state.sessions.map((s) => ({ ...s })), originSession: state.originSession ? { ...state.originSession } : null, detail: state.detail ? { ...state.detail } : null, aggregate: { ...combined, counts: { ...combined.counts }, primarySession: combined.primarySession ? { ...combined.primarySession } : null } });
  }
  function advanceGeneration() {
    generation++;
    for (const stop of [...releaseWaiters]) stop();
    return generation;
  }
  function cancelObserver() {
    const previous = observer;
    if (previous && (!previous.cancelled || previous.cancelFailed)) {
      previous.cancelled = true;
      previous.cancelFailed = false;
      try { Promise.resolve(agent.cancel(previous.requestId)).catch(() => { previous.cancelFailed = true; }); }
      catch { previous.cancelFailed = true; /* Keep its slot occupied until observe settles. */ }
    }
    return previous;
  }
  function waitForObserver(previous, epoch) {
    return new Promise((resolve) => {
      const finish = (released) => { releaseWaiters.delete(stop); resolve(released && current(epoch)); };
      const stop = () => finish(false);
      releaseWaiters.add(stop);
      previous.done.then(() => finish(true));
    });
  }
  function clear(availability, error = null) {
    terminalPolls.clear();
    rows.clear(); records.clear(); retiredTurnsBySession.clear(); currentListBatch = 0; pendingRevalidate = false; snapshotIds.clear(); verifiedOutside.clear(); detailSequence++; resetCard();
    emit({ availability, originSession: null, selectedSessionId: null, detail: null, detailLoading: false, detailRejected: false, detailError: null, detailErrorSessionId: null, error });
  }
  function fail(error, epoch) {
    if (!current(epoch)) return;
    advanceGeneration();
    cancelObserver();
    if (isPermissionError(error)) { knownHostUpdatedAtMs.clear(); preTurnHostBySession.clear(); settledClockBySession.clear(); activityClockBySession.clear(); }
    clear(isPermissionError(error) ? 'not_permitted' : 'unavailable', codeOf(error));
  }
  const OFF_LIST_VERIFY_TTL_MS = 15_000;
  const OFF_LIST_VERIFY_SKIPS = 2;
  const isFreshVerified = (id) => {
    const entry = verifiedOutside.get(id);
    return Boolean(entry && entry.remainingSkips > 0 && (now() - entry.verifiedAtMs) < OFF_LIST_VERIFY_TTL_MS);
  };
  function applyAliveRow(row, { callSeq = 0, batch = currentListBatch, startEventSeq = eventSequence(row.sessionId), startCausalSeq = sequence } = {}) {
    const previousRow = rows.get(row.sessionId) ?? verifiedOutside.get(row.sessionId)?.row ?? null;
    const rec = recordOf(row.sessionId);
    const out = evaluateRpcResult(rec, {
      kind: 'alive',
      callSeq,
      batch,
      startEventSeq,
      startCausalSeq,
      row,
      previousRow,
      nextSequence: () => ++sequence,
      nextClock: () => ++causalClock,
    });
    saveRecord(row.sessionId, out.record);
    if (out.decision === 'apply_alive') {
      noteHostUpdatedAtMs(row.sessionId, row.updatedAtMs);
      if (row.status === 'running' && previousRow?.status !== 'running' && cardState.sessionId === row.sessionId) {
        cardState = { ...cardState, fallback: null };
      }
    }
    return out;
  }
  function applyMissingRow(id, { callSeq = 0, startEventSeq = eventSequence(id), startCausalSeq = sequence } = {}) {
    const rec = recordOf(id);
    const out = evaluateRpcResult(rec, {
      kind: 'missing',
      callSeq,
      startEventSeq,
      startCausalSeq,
      nextSequence: () => ++sequence,
      nextClock: () => ++causalClock,
    });
    saveRecord(id, out.record);
    return out;
  }
  function applyErrorRow(id, { callSeq = 0, startEventSeq = eventSequence(id), startCausalSeq = sequence } = {}) {
    const rec = recordOf(id);
    const out = evaluateRpcResult(rec, {
      kind: 'error',
      callSeq,
      startEventSeq,
      startCausalSeq,
      nextSequence: () => ++sequence,
      nextClock: () => ++causalClock,
    });
    saveRecord(id, out.record);
    return out;
  }
  function attachDetailMeta(id, detail, row) {
    const rec = recordOf(id);
    return {
      ...detail,
      hostStatus: detail.status,
      hostUpdatedAtMs: detail.updatedAtMs,
      minHostUpdatedAtMs: rec.minHostUpdatedAtMs,
      observedTurnId: rec.turnId,
      polledTurnGeneration: rec.polledTurnGeneration,
      activityRevision: rec.revision,
      detailEventSeq: rec.eventSeq,
      ...(row ? { title: row.title, status: row.status, updatedAtMs: row.updatedAtMs } : {}),
    };
  }
  function isCurrentDetail(id, detail) {
    const row = rows.get(id) ?? verifiedOutside.get(id)?.row ?? null;
    if (!detail || !row || detail.sessionId !== id) return false;
    const rec = recordOf(id);
    if (detail.provisional) {
      const poll = provisionalStatus(rec);
      return Boolean(poll && detail.detailEventSeq === rec.eventSeq &&
        detail.hostStatus === poll.status && detail.hostUpdatedAtMs >= poll.ts);
    }
    return detail.detailEventSeq === rec.eventSeq
      && detail.activityRevision === rec.revision
      && detail.observedTurnId === rec.turnId
      && detail.polledTurnGeneration === rec.polledTurnGeneration
      && detail.hostStatus === row.status
      && detail.hostUpdatedAtMs >= Math.max(rec.minHostUpdatedAtMs, rec.hostTs ?? 0, row.hostUpdatedAtMs ?? 0);
  }
  async function readCard(id, { showLoading = true } = {}, epoch = generation, ownerGen = cardState.ownerGen) {
    if (disposed || !current(epoch) || state.availability !== 'ready' || !idOf(id) || id.startsWith('pet:') || !allowSession(id)) return;
    if (cardState.sessionId !== id || cardState.ownerGen !== ownerGen) return;
    const ticket = ++cardTicket;
    let startClock = causalClock;
    let startEventSeq = eventSequence(id);
    let startCausalSeq = sequence;
    let startBatch = currentListBatch;
    let callSeq = ++rpcSequence;
    const previous = isCurrentDetail(id, cardState.detail) ? cardState.detail : null;
    cardState = { ...cardState, detail: previous, loading: Boolean(showLoading && !previous), reading: true, error: null };
    emit({});
    try {
      let raw = await agent.session(id);
      if (!current(epoch) || ticket !== cardTicket || cardState.sessionId !== id || cardState.ownerGen !== ownerGen) return;
      if (startClock < (settledClockBySession.get(id) ?? 0)) {
        startClock = causalClock;
        startEventSeq = eventSequence(id);
        startCausalSeq = sequence;
        startBatch = currentListBatch;
        callSeq = ++rpcSequence;
        raw = await agent.session(id);
        if (!current(epoch) || ticket !== cardTicket || cardState.sessionId !== id || cardState.ownerGen !== ownerGen) return;
      }
      if (!raw) {
        const miss = applyMissingRow(id, { callSeq, startEventSeq, startCausalSeq });
        if (miss.decision === 'confirm_deleted') {
          cardTicket++;
          verifiedOutside.delete(id);
          rows.delete(id);
          cardState = { ...cardState, detail: null, fallback: null, loading: false, reading: false, rejected: false, error: 'session_not_found' };
          onSessionMissing?.(id);
        } else {
          const retained = isCurrentDetail(id, cardState.detail) ? cardState.detail : null;
          cardState = { ...cardState, detail: retained, loading: false, reading: false, rejected: true };
        }
        emit({});
        return;
      }
      const row = normalizeSession(raw);
      const detail = normalizeSession(raw, { detail: true });
      if (row.sessionId !== id) throw invalid();
      const applied = applyAliveRow(row, { callSeq, batch: startBatch, startEventSeq, startCausalSeq });
      if (applied.decision !== 'apply_alive') {
        const retained = isCurrentDetail(id, cardState.detail) ? cardState.detail : null;
        cardState = { ...cardState, detail: retained, loading: false, reading: false, rejected: true };
        emit({});
        return;
      }
      if (!rows.has(id) && !snapshotIds.has(id)) {
        verifiedOutside.set(id, { row: withIdentity(applied.mergedRow), verifiedAtMs: now(), remainingSkips: OFF_LIST_VERIFY_SKIPS });
      }
      cardState = { ...cardState, detail: attachDetailMeta(id, detail), loading: false, reading: false, rejected: false, error: null };
      emit({});
    } catch (error) {
      if (!current(epoch) || ticket !== cardTicket || cardState.sessionId !== id || cardState.ownerGen !== ownerGen) return;
      const code = codeOf(error);
      if (isPermissionError(error) || code === 'runtime_unavailable') { fail(error, epoch); return; }
      if (code === 'session_not_found') {
        const miss = applyMissingRow(id, { callSeq, startEventSeq, startCausalSeq });
        if (miss.decision === 'confirm_deleted') {
          cardTicket++;
          verifiedOutside.delete(id);
          rows.delete(id);
          cardState = { ...cardState, detail: null, fallback: null, loading: false, reading: false, rejected: false, error: code };
          onSessionMissing?.(id);
        } else {
          const retained = isCurrentDetail(id, cardState.detail) ? cardState.detail : null;
          cardState = { ...cardState, detail: retained, loading: false, reading: false, rejected: true };
        }
      } else {
        cardState = { ...cardState, detail: null, loading: false, reading: false, rejected: false, error: code };
      }
      emit({});
    }
  }
  async function readDetail(epoch = generation) {
    const id = state.selectedSessionId;
    const ticket = ++detailSequence;
    if (!id || !current(epoch) || !allowSession(id)) return;
    // A background refresh of the same visible task must not replace its long
    // reply with a short loading placeholder, which collapses native scrollTop.
    // Only an immutable payload accepted for the SAME current lifecycle state may be retained.
    const previous = isCurrentDetail(id, state.detail) ? state.detail : null;
    emit({ detail: previous, detailLoading: true, detailError: null, detailErrorSessionId: null });
    const startRec = recordOf(id);
    const { revision: startRevision, eventSeq: startEventSeq } = startRec;
    const startCausalSeq = sequence;
    const startClock = causalClock;
    const startBatch = currentListBatch;
    const callSeq = ++rpcSequence;
    try {
      const raw = await agent.session(id);
      if (!current(epoch) || ticket !== detailSequence || state.selectedSessionId !== id) return;
      if (!raw) throw Object.assign(new Error('session_not_found'), { code: 'session_not_found' });
      const rawRow = normalizeSession(raw);
      const detail = normalizeSession(raw, { detail: true });
      if (detail.sessionId !== id) throw invalid();
      let row = rows.get(id);
      if (!row) return;
      const check = evaluateDetailResponse(recordOf(id), {
        callSeq,
        batch: startBatch,
        startEventSeq,
        startCausalSeq,
        startRevision,
        startClock,
        detailUpdatedAtMs: detail.updatedAtMs,
        rawRow,
        currentRow: row,
        nextClock: () => ++causalClock,
      });
      if (check.decision === 'ignore_tombstoned') { emit({ detailLoading: false, detailRejected: true }); return; }
      if (check.stale) { void readDetail(epoch); return; }
      saveRecord(id, check.record);
      if (check.decision !== 'apply_alive') {
        const poll = provisionalStatus(check.record);
        if (check.decision === 'hold_observed' && poll && detail.updatedAtMs >= poll.ts && detail.status !== poll.status) {
          terminalPolls.delete(id);
        }
        const retained = isCurrentDetail(id, state.detail) ? state.detail : null;
        if (check.decision === 'hold_observed' && poll && detail.status === poll.status &&
            detail.updatedAtMs >= Math.max(poll.ts, retained?.hostUpdatedAtMs ?? 0)) {
          // get() describes a session, not a turn. Only show its latest reply for
          // idle; an error or abort can still carry a previous successful reply.
          const latest = { ...attachDetailMeta(id, detail), observedTurnId: null, provisional: true,
            lastAssistantText: detail.status === 'idle' ? detail.lastAssistantText : '' };
          noteHostUpdatedAtMs(id, detail.updatedAtMs);
          emit({ detail: latest, detailLoading: false, detailRejected: false, detailError: null, detailErrorSessionId: null });
          return;
        }
        emit({ detail: retained, detailLoading: false, detailRejected: true, detailError: null, detailErrorSessionId: null });
        return;
      }
      noteHostUpdatedAtMs(id, detail.updatedAtMs);
      row = check.mergedRow;
      rows.set(id, row);
      if (row.status === 'running' && cardState.sessionId === id) cardState = { ...cardState, fallback: null };
      emit({
        detail: attachDetailMeta(id, detail, row),
        detailLoading: false,
        detailRejected: false,
        detailError: null,
        detailErrorSessionId: null,
      });
    } catch (error) {
      if (!current(epoch) || ticket !== detailSequence) return;
      if (codeOf(error) === 'session_not_found') {
        const miss = applyMissingRow(id, { callSeq, startEventSeq, startCausalSeq });
        if (miss.decision !== 'confirm_deleted') { emit({ detailLoading: false, detailRejected: true }); return; }
        if (cardState.sessionId === id) cardState = { ...cardState, detail: null, fallback: null, loading: false, reading: false, rejected: false, error: 'session_not_found' };
        onSessionMissing?.(id);
        rows.delete(id);
        verifiedOutside.delete(id);
        if (desiredId === id) desiredId = null;
        emit({ selectedSessionId: null, detail: null, detailLoading: false, detailRejected: false, detailError: 'session_not_found', detailErrorSessionId: id, ...(state.originSession?.sessionId === id ? { originSession: null } : {}) });
      } else if (isPermissionError(error) || codeOf(error) === 'runtime_unavailable') fail(error, epoch);
      else emit({ detail: null, detailLoading: false, detailRejected: false, detailError: codeOf(error), detailErrorSessionId: id });
    }
  }
  function onEvent(event, epoch) {
    if (!current(epoch) || !event || !idOf(event.sessionId)) return;
    const id = event.sessionId;
    const previous = rows.get(id);
    const prior = recordOf(id);
    // Even an unconfirmed reply predates the *next* observed start. Do not
    // advance the current turn's confirmation floor while awaiting its finish.
    const lastSeen = knownHostUpdatedAtMs.get(id);
    const before = event.type === 'turn.started' && lastSeen > (prior.hostTs ?? 0)
      ? { ...prior, hostTs: lastSeen } : prior;
    const out = acceptLifecycleEvent(before, event, {
      batch: currentListBatch,
      previousHostUpdatedAtMs: previous?.hostUpdatedAtMs ?? 0,
      knownHostUpdatedAtMs: knownHostUpdatedAtMs.get(id) ?? null,
      nextSequence: () => ++sequence,
      nextClock: () => ++causalClock,
    });
    if (!out.accepted) return;
    const rec = saveRecord(id, out.record);
    if (event.type === 'turn.started') preTurnHostBySession.set(id, rec.preTurnHostUpdatedAtMs);
    rows.set(id, {
      ...previous,
      sessionId: id,
      title: typeof event.title === 'string' && event.title ? event.title.slice(0, 1000) : previous?.title || t('desk.untitled'),
      status: out.status,
      updatedAtMs: now(),
      liveCompleted: out.liveCompleted,
    });
    if (event.type === 'turn.finished') {
      onSettled?.(event);
      preTurnHostBySession.delete(id);
    }
    let promotedCard = false;
    let promotedRejected = false;
    const turnId = rec.turnId;
    if (cardState.sessionId === id) {
      cardTicket++;
      promotedRejected = Boolean(cardState.rejected);
      const nextFallback = event.type === 'turn.started' || (turnId && cardState.fallback?.turnId && cardState.fallback.turnId !== turnId)
        ? null : cardState.fallback;
      cardState = { ...cardState, detail: null, fallback: nextFallback, loading: false, reading: false, rejected: false, error: null };
      if (state.selectedSessionId !== id) {
        desiredId = id;
        promotedCard = true;
      }
    }
    const affectsSelected = promotedCard || state.selectedSessionId === id;
    if (affectsSelected && allowSession(id)) {
      state = {
        ...state,
        ...(promotedCard ? { selectedSessionId: id, detailRejected: promotedRejected, detailError: null, detailErrorSessionId: null } : {}),
        detail: null,
      };
      void readDetail(epoch);
    } else {
      emit({
        ...(promotedCard ? { selectedSessionId: id, detail: null, detailLoading: false, detailRejected: promotedRejected, detailError: null, detailErrorSessionId: null } : {}),
        ...(state.selectedSessionId === id ? { detail: null } : {}),
      });
    }
    if (event.type === 'turn.started' && !allowSession(id) && refreshCatalog && !catalogRefresh) {
      catalogRefresh = Promise.resolve().then(refreshCatalog);
      void catalogRefresh.then(() => {
        catalogRefresh = null;
        if (current(epoch)) emit({});
      }, () => { catalogRefresh = null; });
    }
  }
  function startObserver(epoch) {
    const next = { requestId: makeRequestId(), cancelled: false, done: null };
    observer = next;
    let subscription;
    try { subscription = agent.observe({ all: true, requestId: next.requestId }, { onEvent: (event) => onEvent(event, epoch) }); }
    catch (error) { if (observer === next) observer = null; fail(error, epoch); return false; }
    const ended = (error) => {
      if (observer === next) observer = null;
      if (!next.cancelled) fail(error, epoch);
    };
    next.done = Promise.resolve(subscription).then(
      () => ended({ code: 'runtime_unavailable' }),
      (error) => ended(error),
    );
    return true;
  }
  // The SDK list is only the latest 50. Revalidate previously observed off-list roots with
  // session(id), which checks current visibility/deletion. Never retain its reply text here.
  async function readOutsideList(ids, epoch, softIds = new Set(), openId = null, batch = currentListBatch) {
    const results = new Map();
    let cursor = 0;
    async function worker() {
      while (current(epoch) && cursor < ids.length) {
        const id = ids[cursor++];
        const startEventSeq = eventSequence(id);
        const startCausalSeq = sequence;
        const callSeq = ++rpcSequence;
        try {
          const raw = await agent.session(id);
          if (!current(epoch)) return;
          if (!raw) { results.set(id, { row: null, detail: null, missing: true, error: null, batch, startEventSeq, startCausalSeq, callSeq }); continue; }
          const row = normalizeSession(raw);
          if (row.sessionId !== id) throw invalid();
          const detail = id === openId ? normalizeSession(raw, { detail: true }) : null;
          results.set(id, { row, detail, missing: false, error: null, batch, startEventSeq, startCausalSeq, callSeq });
        } catch (error) {
          if (!current(epoch)) return;
          if (codeOf(error) === 'session_not_found') results.set(id, { row: null, detail: null, missing: true, error: null, batch, startEventSeq, startCausalSeq, callSeq });
          else if (softIds.has(id) && !isPermissionError(error) && codeOf(error) !== 'runtime_unavailable') {
            results.set(id, { row: null, detail: null, missing: false, error: codeOf(error), batch, startEventSeq, startCausalSeq, callSeq });
          } else throw error;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker));
    return results;
  }
  async function readSnapshot(epoch) {
    const before = sequence;
    const listCallSeq = ++rpcSequence;
    currentListBatch = listCallSeq;
    try {
      const [result, originRaw] = await Promise.all([agent.sessions(), agent.session().catch((error) => {
        if (codeOf(error) === 'session_not_found') return null;
        throw error;
      }), refreshCatalog?.()]);
      if (!current(epoch)) return;
      if (!result || !Array.isArray(result.sessions)) throw invalid();
      const incoming = result.sessions.map((raw) => normalizeSession(raw));
      if (new Set(incoming.map((s) => s.sessionId)).size !== incoming.length) throw invalid();
      const origin = originRaw ? normalizeSession(originRaw) : null;
      if (origin && !incoming.some((s) => s.sessionId === origin.sessionId)) incoming.push(origin);
      const incomingIds = new Set(incoming.map((row) => row.sessionId));
      const retainedIds = [...rows.keys()].filter((id) => !incomingIds.has(id) && allowSession(id) && recordOf(id).retainOutsideList);
      const retainedSet = new Set(retainedIds);
      const openId = idOf(openSessionId?.());
      if (cardState.sessionId && cardState.sessionId !== openId) resetCard();
      if (openId && !openId.startsWith('pet:') && !cardState.sessionId && allowSession(openId)) {
        cardOwnerGen++;
        cardTicket++;
        cardState = { sessionId: openId, ownerGen: cardOwnerGen, detail: null, fallback: null, loading: false, reading: false, rejected: false, error: null };
      }
      const dispatchedCardOwner = cardState.sessionId === openId ? cardState.ownerGen : -1;
      const dispatchedCardTicket = cardTicket;
      const freshAtDispatch = new Set([...verifiedOutside.keys()].filter(isFreshVerified));
      const monitorOpen = openId && !openId.startsWith('pet:') && !incomingIds.has(openId) && !retainedSet.has(openId) && allowSession(openId) ? [openId] : [];
      const unverifiedExtra = (extraSessionIds?.() ?? []).filter((id) => idOf(id) && !id.startsWith('pet:') && !incomingIds.has(id) && !retainedSet.has(id) && !freshAtDispatch.has(id) && allowSession(id));
      const softIds = new Set([...monitorOpen, ...unverifiedExtra]);
      const outsideIds = [...retainedIds, ...softIds];
      const outside = await readOutsideList(outsideIds, epoch, softIds, monitorOpen[0] ?? null, listCallSeq);
      if (!current(epoch)) return;
      const latestOpenId = idOf(openSessionId?.());
      if (cardState.sessionId && cardState.sessionId !== latestOpenId) resetCard();
      const cardUnchanged = (id) => id === latestOpenId && cardState.sessionId === id
        && cardState.ownerGen === dispatchedCardOwner && cardTicket === dispatchedCardTicket;
      const next = new Map();
      const nextVerifiedOutside = new Map();
      const nextPolls = new Map();
      // A short turn can finish between polls with its finish event lost. Two
      // independent post-start snapshots may agree even at an unchanged timestamp.
      // Keep that observation out of openTurn, retirement and completion handling.
      function applyPoll(row, request) {
        const out = applyAliveRow(row, request);
        const { record } = out;
        if (out.decision === 'hold_observed' && record.observed?.outcome === 'running' &&
            record.observed.guard === 'pending' && record.eventSeq <= before &&
            row.updatedAtMs > (record.openTurn?.beforeHostTs ?? 0)) {
          const previous = terminalPolls.get(row.sessionId);
          const repeated = previous?.eventSeq === record.eventSeq &&
            previous.status === row.status && previous.ts <= row.updatedAtMs;
          if (repeated) noteHostUpdatedAtMs(row.sessionId, row.updatedAtMs);
          nextPolls.set(row.sessionId, { eventSeq: record.eventSeq, status: row.status, ts: row.updatedAtMs, repeated });
        }
        return out;
      }
      const isTombstonedSince = (id, startSeq) => {
        const deletedAt = records.get(id)?.deletedAtCausalSeq ?? 0;
        return deletedAt > 0 && startSeq < deletedAt;
      };
      for (const [id, entry] of verifiedOutside) {
        if (isTombstonedSince(id, before)) continue;
        if (!incomingIds.has(id) && !outside.has(id) && freshAtDispatch.has(id)) {
          nextVerifiedOutside.set(id, { ...entry, remainingSkips: Math.max(0, entry.remainingSkips - 1) });
        }
      }
      for (const row of incoming) {
        if (isTombstonedSince(row.sessionId, before)) continue;
        const previous = rows.get(row.sessionId) ?? verifiedOutside.get(row.sessionId)?.row;
        const carryPrevious = () => previous
          ? { ...row, ...previous, ...(row.projectPath !== undefined ? { projectPath: row.projectPath } : {}) }
          : null;
        if (eventSequence(row.sessionId) > before && previous) {
          next.set(row.sessionId, carryPrevious());
          continue;
        }
        const applied = applyPoll(row, { callSeq: listCallSeq, batch: listCallSeq, startEventSeq: eventSequence(row.sessionId), startCausalSeq: before });
        if (applied.decision === 'apply_alive') next.set(row.sessionId, applied.mergedRow);
        else if (previous) next.set(row.sessionId, carryPrevious());
      }
      for (const [id, checked] of outside) {
        if (isTombstonedSince(id, Math.min(before, checked.startCausalSeq))) continue;
        if (checked.row) {
          const applied = applyPoll(checked.row, {
            callSeq: checked.callSeq,
            batch: checked.batch,
            startEventSeq: checked.startEventSeq,
            startCausalSeq: checked.startCausalSeq,
          });
          if (applied.decision !== 'apply_alive') {
            if (rows.has(id)) next.set(id, rows.get(id));
            if (verifiedOutside.has(id)) nextVerifiedOutside.set(id, verifiedOutside.get(id));
            if (monitorOpen[0] === id && cardUnchanged(id)) {
              const retained = isCurrentDetail(id, cardState.detail) ? cardState.detail : null;
              cardState = { ...cardState, detail: retained, loading: false, reading: false, rejected: true };
            }
            continue;
          }
          if (monitorOpen[0] === id && !cardUnchanged(id)) {
            if (rows.has(id)) next.set(id, rows.get(id));
            nextVerifiedOutside.set(id, { row: withIdentity(applied.mergedRow), verifiedAtMs: now(), remainingSkips: OFF_LIST_VERIFY_SKIPS });
            continue;
          }
          // Only lightweight summary metadata is retained in verifiedOutside; full reply text lives solely
          // on cardState while `id` remains the active open card.
          nextVerifiedOutside.set(id, { row: withIdentity(applied.mergedRow), verifiedAtMs: now(), remainingSkips: OFF_LIST_VERIFY_SKIPS });
          if (rows.has(id) && recordOf(id).retainOutsideList) next.set(id, applied.mergedRow);
          if (checked.detail && cardUnchanged(id)) {
            cardTicket++;
            cardState = { ...cardState, detail: attachDetailMeta(id, checked.detail), loading: false, reading: false, rejected: false, error: null };
          }
        } else if (checked.missing && (rows.has(id) || softIds.has(id))) {
          if (monitorOpen[0] === id && !cardUnchanged(id) && (eventSequence(id) > checked.startEventSeq || checked.callSeq < recordOf(id).lastAliveRpcSeq)) {
            if (rows.has(id)) next.set(id, rows.get(id));
            if (verifiedOutside.has(id)) nextVerifiedOutside.set(id, verifiedOutside.get(id));
            continue;
          }
          if (monitorOpen[0] === id && !cardUnchanged(id) && cardState.sessionId === id) {
            if (rows.has(id)) next.set(id, rows.get(id));
            if (verifiedOutside.has(id)) nextVerifiedOutside.set(id, verifiedOutside.get(id));
            continue;
          }
          const miss = applyMissingRow(id, {
            callSeq: checked.callSeq,
            startEventSeq: checked.startEventSeq,
            startCausalSeq: checked.startCausalSeq,
          });
          if (miss.decision !== 'confirm_deleted') {
            if (rows.has(id)) next.set(id, rows.get(id));
            if (verifiedOutside.has(id)) nextVerifiedOutside.set(id, verifiedOutside.get(id));
            if (monitorOpen[0] === id && cardUnchanged(id)) {
              const retained = isCurrentDetail(id, cardState.detail) ? cardState.detail : null;
              cardState = { ...cardState, detail: retained, loading: false, reading: false, rejected: true };
            }
            continue;
          }
          if (id === latestOpenId && cardState.sessionId === id) {
            cardTicket++;
            cardState = { ...cardState, detail: null, fallback: null, loading: false, reading: false, rejected: false, error: 'session_not_found' };
          }
          onSessionMissing?.(id);
        } else if (checked.error) {
          const errOut = applyErrorRow(id, {
            callSeq: checked.callSeq,
            startEventSeq: checked.startEventSeq,
            startCausalSeq: checked.startCausalSeq,
          });
          if (errOut.decision !== 'apply_error') {
            if (rows.has(id)) next.set(id, rows.get(id));
            if (verifiedOutside.has(id)) nextVerifiedOutside.set(id, verifiedOutside.get(id));
            if (monitorOpen[0] === id && cardUnchanged(id)) {
              const retained = isCurrentDetail(id, cardState.detail) ? cardState.detail : null;
              cardState = { ...cardState, detail: retained, loading: false, reading: false, rejected: true };
            }
            continue;
          }
          if (rows.has(id) && recordOf(id).retainOutsideList) next.set(id, rows.get(id));
          if (monitorOpen[0] === id && cardUnchanged(id)) {
            cardTicket++;
            cardState = { ...cardState, detail: null, loading: false, reading: false, rejected: false, error: checked.error };
          }
        }
      }
      // Events that arrived after the list was requested may introduce entirely new roots.
      for (const [id, row] of rows) if (eventSequence(id) > before && !incomingIds.has(id) && !outside.has(id)) next.set(id, row);
      rows = next;
      terminalPolls = nextPolls;
      snapshotIds = incomingIds;
      verifiedOutside = nextVerifiedOutside;
      for (const [id, rec] of records) {
        if (!rows.has(id) && !verifiedOutside.has(id) && (rec.deletedAtCausalSeq === 0 || rec.deletedAtCausalSeq <= before)) {
          records.delete(id);
        }
      }
      if (desiredId && !rows.has(desiredId)) desiredId = null;
      let promotedSessionId = null;
      let promotedRejected = false;
      if (cardState.sessionId && rows.has(cardState.sessionId)) {
        promotedSessionId = cardState.sessionId;
        promotedRejected = Boolean(cardState.rejected);
        cardTicket++;
        cardState = { ...cardState, detail: null, loading: false, reading: false, rejected: false, error: null };
        desiredId = promotedSessionId;
      }
      const selected = desiredId ?? (origin && rows.has(origin.sessionId) ? origin.sessionId : null);
      const matchingDetail = Boolean(selected && state.selectedSessionId === selected && isCurrentDetail(selected, state.detail));
      const nextOrigin = origin && rows.has(origin.sessionId) ? displayRow(rows.get(origin.sessionId)) : null;
      const nextDetailRejected = selected
        ? (promotedSessionId === selected
            ? Boolean(promotedRejected || (state.selectedSessionId === selected && state.detailRejected))
            : state.selectedSessionId === selected ? state.detailRejected : false)
        : false;
      if (selected && allowSession(selected)) {
        state = {
          ...state,
          availability: 'ready',
          originSession: nextOrigin,
          selectedSessionId: selected,
          error: null,
          detailRejected: nextDetailRejected,
          ...(!matchingDetail ? { detail: null, detailError: null, detailErrorSessionId: null } : {}),
        };
        void readDetail(epoch);
      } else {
        detailSequence++;
        emit({
          availability: 'ready',
          originSession: nextOrigin,
          selectedSessionId: selected,
          error: null,
          detail: null,
          detailLoading: false,
          detailRejected: false,
          detailError: null,
          detailErrorSessionId: null,
        });
      }
    } catch (error) { fail(error, epoch); }
  }
  function refresh() {
    if (disposed) return Promise.resolve();
    if (!agent || ['sessions', 'session', 'observe', 'cancel'].some((name) => typeof agent[name] !== 'function')) {
      advanceGeneration(); cancelObserver(); clear('unavailable', 'unsupported'); return Promise.resolve();
    }
    if (inFlight?.epoch === generation) {
      if (observer?.cancelled && observer.cancelFailed) cancelObserver();
      return inFlight.promise;
    }
    const reconnect = state.availability !== 'ready';
    let previous = null;
    if (reconnect) {
      advanceGeneration();
      previous = cancelObserver();
      clear('connecting');
    }
    const epoch = generation;
    const operation = { epoch, promise: null };
    operation.promise = (async () => {
      if (previous && !await waitForObserver(previous, epoch)) return;
      if (!current(epoch) || (reconnect && !startObserver(epoch))) return;
      if (!observer) return;
      await readSnapshot(epoch);
    })().finally(() => {
      if (inFlight === operation) inFlight = null;
      if (pendingRevalidate && !disposed && state.availability === 'ready' && !inFlight) {
        pendingRevalidate = false;
        void refresh();
      }
    });
    inFlight = operation;
    return operation.promise;
  }
  function syncTimer() {
    clearInterval(timer);
    timer = started && !disposed && pollingEnabled && pollIntervalMs > 0
      ? setInterval(() => { void refresh(); }, pollIntervalMs) : null;
  }

  return {
    start() { if (started || disposed) return inFlight?.promise ?? Promise.resolve(); started = true; emit({}); syncTimer(); return refresh(); },
    setPollingEnabled(enabled) {
      if (disposed || pollingEnabled === enabled) return;
      pollingEnabled = enabled;
      syncTimer();
      if (started && enabled) void refresh();
    },
    refresh,
    preTurnHostUpdatedAtMs: (id) => preTurnHostBySession.get(id) ?? null,
    clock: () => causalClock,
    sequence: () => sequence,
    settledClock: (id) => settledClockBySession.get(id) ?? 0,
    activityClock: (id) => activityClockBySession.get(id) ?? 0,
    verifiedSession: (id) => rows.has(id) ? withIdentity(rows.get(id)) : verifiedOutside.get(id)?.row ?? null,
    isVerifiedSession: (id) => rows.has(id) || verifiedOutside.has(id),
    revalidateOffList() {
      if (disposed) return;
      for (const [id, entry] of verifiedOutside) verifiedOutside.set(id, { ...entry, remainingSkips: 0 });
      if (state.availability !== 'ready') return;
      if (inFlight?.epoch === generation) { pendingRevalidate = true; return; }
      void refresh();
    },
    card: (id) => cardState.sessionId === id ? cardState : null,
    openCard(id, { showLoading = true, fallback = null } = {}) {
      if (disposed) return Promise.resolve();
      const prevCardRejected = cardState.sessionId === id && cardState.rejected;
      cardOwnerGen++;
      cardTicket++;
      cardState = { sessionId: id, ownerGen: cardOwnerGen, detail: null, fallback: fallback ?? null, loading: false, reading: false, rejected: false, error: null };
      if (!idOf(id) || id.startsWith('pet:') || state.availability !== 'ready') { emit({}); return Promise.resolve(); }
      if (rows.has(id)) {
        desiredId = id;
        const retained = state.selectedSessionId === id && isCurrentDetail(id, state.detail) ? state.detail : null;
        const detailRejected = Boolean(prevCardRejected || (state.selectedSessionId === id && state.detailRejected));
        if (allowSession(id)) {
          state = { ...state, selectedSessionId: id, detail: retained, detailRejected, detailError: null, detailErrorSessionId: null };
          return readDetail();
        }
        emit({ selectedSessionId: id, detail: retained, detailLoading: false, detailRejected, detailError: null, detailErrorSessionId: null });
        return Promise.resolve();
      }
      return readCard(id, { showLoading }, generation, cardOwnerGen);
    },
    noteCardFallback(id, completion) {
      if (disposed || !completion || cardState.sessionId !== id) return;
      if (!cardState.fallback || cardState.fallback.turnId !== completion.turnId || completion.text.length > cardState.fallback.text.length) {
        cardState = { ...cardState, fallback: completion };
      }
    },
    clearCardFallback(id) {
      if (!disposed && cardState.sessionId === id && cardState.fallback) cardState = { ...cardState, fallback: null };
    },
    readCard: (id, options) => readCard(id, options),
    closeCard() { if (!disposed && cardState.sessionId) { resetCard(); emit({}); } },
    /** A read the page made directly was refused: drop everything now, before any refresh answers. */
    revoke(error = { code: 'permission_denied' }) { if (!disposed) fail(error, generation); },
    selectSession(id) {
      if (state.availability !== 'ready' || !rows.has(id)) throw Object.assign(new Error('session_not_found'), { code: 'session_not_found' });
      desiredId = id;
      const retained = state.selectedSessionId === id && isCurrentDetail(id, state.detail) ? state.detail : null;
      const detailRejected = state.selectedSessionId === id ? state.detailRejected : false;
      if (allowSession(id)) {
        state = { ...state, selectedSessionId: id, detail: retained, detailRejected, detailError: null, detailErrorSessionId: null };
        return readDetail();
      }
      emit({ selectedSessionId: id, detail: retained, detailLoading: false, detailRejected, detailError: null, detailErrorSessionId: null });
      return Promise.resolve();
    },
    clearCompleted() {
      if (disposed) return;
      const selected = state.selectedSessionId;
      const reread = Boolean(selected && rows.get(selected)?.liveCompleted);
      for (const [id, row] of rows) {
        if (!row.liveCompleted) continue;
        const rec = recordOf(id);
        saveRecord(id, Object.freeze({ ...rec, revision: rec.revision + 1, retainOutsideList: false }));
        if (snapshotIds.has(id)) rows.set(id, { ...row, liveCompleted: false });
        else { rows.delete(id); records.delete(id); }
      }
      if (state.selectedSessionId && !rows.has(state.selectedSessionId)) {
        desiredId = null;
        detailSequence++;
        emit({ selectedSessionId: null, detail: null, detailLoading: false, detailRejected: false, detailError: null, detailErrorSessionId: null });
      } else if (reread && allowSession(selected)) {
        void readDetail();
      } else {
        emit({});
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      pendingRevalidate = false;
      advanceGeneration();
      detailSequence++;
      resetCard();
      clearInterval(timer);
      cancelObserver();
      rows.clear();
      terminalPolls.clear();
      records.clear();
      snapshotIds.clear();
      verifiedOutside.clear();
      knownHostUpdatedAtMs.clear();
      preTurnHostBySession.clear();
      settledClockBySession.clear();
      activityClockBySession.clear();
      retiredTurnsBySession.clear();
    },
  };
}
